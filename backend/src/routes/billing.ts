import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { isSystemAdmin, requireAuth, requireRole, requireScopedPermission, SCOPED_STAFF_ROLES } from "../middleware/auth";
import { createPaymentLinkToken, publicAppUrl } from "../lib/paymentLink";
import { readingRequiresBill } from "../lib/readingBilling";
import {
  aggregateBillingGroupStatus,
  allocatedBillingPeriodGroupLabel,
  billingCompletionStatus,
  billingCycleLabel,
  billingCycleType,
  billingPeriodGroupLabel,
  ensureBillingPeriodGroup,
  hasPostingEvidence,
  isEligibleApprovedBill,
  postedBillStatuses,
  summarizeBillStatuses,
} from "../lib/billingPeriodGroup";

export const billingRouter = Router();
billingRouter.use(requireAuth);
billingRouter.use((req, res, next) => {
  const isScoped = req.user?.roles.some((role) => SCOPED_STAFF_ROLES.includes(role));
  const statementSupport = req.method === "GET" && (req.path.startsWith("/statements/") || req.path === "/bills");
  if (!isScoped || statementSupport) return next();
  return res.status(403).json({ error: "Insufficient permissions" });
});

const id = z.coerce.bigint().positive();
const optionalId = z.preprocess(
  (value) => value === "" || value === null || value === undefined ? undefined : value,
  id.optional(),
);
const dayText = z.string().min(1);
const money = z.coerce.number().positive().max(999_999_999);

function uid(req: any) {
  return req.user?.userId ? BigInt(req.user.userId) : null;
}
function day(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}
function parse<T>(schema: z.ZodType<T>, value: unknown, res: any): T | undefined {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return undefined;
  }
  return parsed.data;
}
function customerName(customer: any) {
  return customer?.organizationName || [customer?.firstName, customer?.middleName, customer?.lastName].filter(Boolean).join(" ");
}
function round(value: number, places = 2) {
  const factor = 10 ** places;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}
function batchesOf<T>(values: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let offset = 0; offset < values.length; offset += size) {
    batches.push(values.slice(offset, offset + size));
  }
  return batches;
}
function httpErrorBody(error: any) {
  return {
    error: error.message,
    ...(error.code ? { code: error.code } : {}),
    ...(error.details ? { details: error.details } : {}),
  };
}
async function ensureEarlierReadingsAreBilled(billingCycleId: bigint, accountIds: bigint[]) {
  // A cancelled bill is an intentional terminal outcome. It must not be
  // regenerated or sent back through approval, and it satisfies the older-
  // period sequencing guard just like a posted bill.
  const resolvedOlderBillStatuses = [...postedBillStatuses, "CANCELLED"];
  const currentPeriod = await prisma.billingCycle.findUnique({
    where: { billingCycleId },
    include: { readingCycles: { orderBy: { endDate: "desc" }, take: 1 } },
  });
  const currentReadingCycle = currentPeriod?.readingCycles[0];
  if (!currentPeriod || !currentReadingCycle || !accountIds.length) return;

  const earlierReadings = await prisma.meterReading.findMany({
    where: {
      accountId: { in: accountIds },
      approvalStatus: "APPROVED",
      cycle: { status: "CLOSED", endDate: { lt: currentReadingCycle.endDate } },
    },
    select: {
      readingId: true,
      accountId: true,
      syncId: true,
      cycle: {
        select: {
          readingCycleId: true,
          billingPeriodGroupId: true,
          cycleCode: true,
          endDate: true,
          billingCycleId: true,
          billingCycle: { select: { status: true } },
        },
      },
      account: { select: { accountNumber: true } },
      bills: { select: { billId: true, status: true } },
    },
  });
  const linkedBillingCycleIds = Array.from(new Set(earlierReadings
    .map((reading) => reading.cycle?.billingCycleId)
    .filter((value): value is bigint => value != null)));
  const resolvedBills = linkedBillingCycleIds.length ? await prisma.bill.findMany({
    where: {
      accountId: { in: accountIds },
      billingCycleId: { in: linkedBillingCycleIds },
      status: { in: resolvedOlderBillStatuses },
    },
    select: { accountId: true, billingCycleId: true },
  }) : [];
  const resolvedKeys = new Set(resolvedBills.map((bill) => `${bill.accountId}:${bill.billingCycleId}`));
  const blockers = earlierReadings.filter((reading) =>
    readingRequiresBill(reading) &&
    !reading.bills.some((bill) => resolvedOlderBillStatuses.includes(bill.status as any)) &&
    (!reading.cycle?.billingCycleId || !resolvedKeys.has(`${reading.accountId}:${reading.cycle.billingCycleId}`)),
  );
  if (!blockers.length) return;

  blockers.sort((left, right) =>
    (left.cycle?.endDate?.getTime() ?? 0) - (right.cycle?.endDate?.getTime() ?? 0),
  );
  const earliestCycleId = blockers[0].cycle?.readingCycleId;
  const earliestCycleBlockers = blockers.filter(
    (reading) => reading.cycle?.readingCycleId === earliestCycleId,
  );
  const targetCycle = earliestCycleBlockers[0].cycle;
  const missingBillCount = earliestCycleBlockers.filter((reading) => !reading.bills.length).length;

  const examples = Array.from(new Set(blockers.map((reading) =>
    `${reading.account?.accountNumber ?? `account ${reading.accountId}`} (${reading.cycle?.cycleCode ?? "older cycle"})`,
  ))).slice(0, 5);
  throw Object.assign(new Error(
    `Posting blocked: older billable approved readings are still unbilled for ${examples.join(", ")}${blockers.length > examples.length ? " and others" : ""}. Post the older bills first.`,
  ), {
    status: 409,
    code: "OLDER_UNBILLED_READINGS",
    details: {
      billingCycleId: targetCycle?.billingCycleId?.toString() ?? null,
      billingPeriodGroupId: targetCycle?.billingPeriodGroupId?.toString() ?? null,
      readingCycleId: targetCycle?.readingCycleId?.toString() ?? null,
      cycleCode: targetCycle?.cycleCode ?? null,
      billingCycleStatus: targetCycle?.billingCycle?.status ?? null,
      resolution: missingBillCount ? "GENERATE" : "APPROVE_OR_POST",
      blockerCount: blockers.length,
      affectedPeriodCount: new Set(blockers.map((reading) => reading.cycle?.readingCycleId.toString())).size,
    },
  });
}
function smsDate(value: Date) {
  // Keep customer messages unambiguous across servers and SMS providers.
  // Billing dates are stored as UTC calendar dates and must be DD/MM/YYYY.
  const day = String(value.getUTCDate()).padStart(2, "0");
  const month = String(value.getUTCMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${value.getUTCFullYear()}`;
}
function smsNumber(value: number, places = 2) {
  return value.toLocaleString("en-KE", {
    minimumFractionDigits: places,
    maximumFractionDigits: places,
  });
}
function smsReading(value: number | null) {
  if (value === null) return "N/A";
  return value.toLocaleString("en-KE", {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 3,
    maximumFractionDigits: 3,
  });
}

function customerFacingAccountNumber(value: string) {
  return value.trim().replace(/^ACC-/i, "");
}

const billInclude = {
  account: {
    include: {
      customer: true,
      category: true,
      property: { include: { zone: true, route: true } },
      route: true,
    },
  },
  billingCycle: true,
  tariff: { include: { bands: { orderBy: { bandSequence: "asc" as const } } } },
  reading: { include: { meter: true } },
  items: { orderBy: { billItemId: "asc" as const } },
  generator: true,
  approver: true,
  poster: true,
  adjustments: { include: { requester: true, approver: true }, orderBy: { createdAt: "desc" as const } },
  notifications: { include: { sender: true }, orderBy: { sentAt: "desc" as const } },
  generalNotifications: {
    where: { notificationType: "BILL_ISSUED", channel: "SMS" },
    select: { deliveryStatus: true, sentAt: true, deliveredAt: true, createdAt: true },
    orderBy: { createdAt: "desc" as const },
  },
  events: { include: { performer: true }, orderBy: { createdAt: "desc" as const } },
} as const;

// Notification selection only needs the bill, account/customer and period.
// Avoid loading tariffs, bill items, audit events and notification histories
// for thousands of rows on the Send Bills screen.
const notificationBillInclude = {
  account: { include: { customer: true } },
  billingCycle: true,
} as const;

type ChargeItem = {
  chargeType: string;
  description: string;
  quantity: number;
  unitRate: number;
  amount: number;
  tariffBandId?: bigint;
};

function calculateTariff(tariff: any, consumption: number) {
  const items: ChargeItem[] = [];
  let consumptionCharge = 0;
  if (tariff.billingMethod === "FLAT") {
    consumptionCharge = Number(tariff.flatAmount);
    items.push({ chargeType: "FLAT_CHARGE", description: "Flat water charge", quantity: 1, unitRate: consumptionCharge, amount: consumptionCharge });
  } else if (tariff.billingMethod === "TIERED") {
    for (const band of tariff.bands) {
      const lower = Number(band.lowerLimit);
      const upper = band.upperLimit == null ? consumption : Number(band.upperLimit);
      const units = Math.max(0, Math.min(consumption, upper) - lower);
      if (units <= 0) continue;
      const rate = Number(band.ratePerUnit);
      const amount = round(units * rate);
      consumptionCharge += amount;
      items.push({ chargeType: "CONSUMPTION_BAND", description: `Band ${band.bandSequence}: ${lower}–${band.upperLimit ?? "above"} units`, quantity: units, unitRate: rate, amount, tariffBandId: band.tariffBandId });
    }
  } else {
    const rate = Number(tariff.ratePerUnit);
    consumptionCharge = round(consumption * rate);
    items.push({ chargeType: "CONSUMPTION", description: "Water consumption", quantity: consumption, unitRate: rate, amount: consumptionCharge });
  }
  consumptionCharge = round(consumptionCharge);
  const minimumChargeAdjustment = round(Math.max(0, Number(tariff.minimumCharge) - consumptionCharge));
  const standingCharge = round(Number(tariff.standingCharge));
  const meterRent = round(Number(tariff.meterRent));
  if (minimumChargeAdjustment) items.push({ chargeType: "MINIMUM_ADJUSTMENT", description: "Minimum charge adjustment", quantity: 1, unitRate: minimumChargeAdjustment, amount: minimumChargeAdjustment });
  if (standingCharge) items.push({ chargeType: "STANDING_CHARGE", description: "Standing charge", quantity: 1, unitRate: standingCharge, amount: standingCharge });
  if (meterRent) items.push({ chargeType: "METER_RENT", description: "Meter rent", quantity: 1, unitRate: meterRent, amount: meterRent });
  const fixedCharges = round(minimumChargeAdjustment + standingCharge + meterRent);
  return { consumptionCharge, minimumChargeAdjustment, standingCharge, meterRent, fixedCharges, totalCurrentCharges: round(consumptionCharge + fixedCharges), items };
}

function hasValidBillAmounts(calculation: ReturnType<typeof calculateTariff>) {
  return [
    calculation.consumptionCharge,
    calculation.minimumChargeAdjustment,
    calculation.standingCharge,
    calculation.meterRent,
    calculation.fixedCharges,
    calculation.totalCurrentCharges,
    ...calculation.items.flatMap((item) => [item.quantity, item.unitRate, item.amount]),
  ].every((value) => Number.isFinite(value) && value >= 0);
}

const correctableBillStatuses = ["APPROVED", "POSTED", "PARTIALLY_PAID", "PAID"];

function correctedBillImpact(bill: any, consumptionUnits: number) {
  if (!Number.isFinite(consumptionUnits) || consumptionUnits < 0) {
    throw Object.assign(new Error("The correction would produce negative billed consumption"), { status: 409 });
  }
  const calculation = calculateTariff(bill.tariff, consumptionUnits);
  const totalCurrentCharges = round(calculation.totalCurrentCharges + Number(bill.adjustmentAmount ?? 0));
  const adjustmentAmount = round(totalCurrentCharges - Number(bill.totalCurrentCharges));
  const totalAmountDue = round(Math.max(0, Number(bill.totalAmountDue) + adjustmentAmount));
  const paidAmount = Number(bill.paidAmount ?? 0);
  const status = bill.status === "APPROVED"
    ? "APPROVED"
    : paidAmount >= totalAmountDue
      ? "PAID"
      : paidAmount > 0
        ? "PARTIALLY_PAID"
        : "POSTED";
  return { bill, consumptionUnits: round(consumptionUnits, 3), calculation, totalCurrentCharges, totalAmountDue, adjustmentAmount, status };
}

async function prepareReadingCorrection(client: any, billId: bigint, correctedPreviousReading: number, correctedCurrentReading: number) {
  const bill = await client.bill.findUnique({ where: { billId }, include: billInclude });
  if (!bill) throw Object.assign(new Error("Bill not found"), { status: 404 });
  if (!bill.reading) throw Object.assign(new Error("This bill has no meter reading to correct"), { status: 409 });
  if (!correctableBillStatuses.includes(bill.status)) throw Object.assign(new Error("Only approved or posted bills can be corrected"), { status: 409 });
  const previousReading = Number(bill.reading.previousReading);
  const originalCurrentReading = Number(bill.reading.currentReading);
  if (correctedCurrentReading < correctedPreviousReading) {
    throw Object.assign(new Error("Corrected current reading cannot be below the corrected previous reading"), { status: 400 });
  }
  if (correctedPreviousReading === previousReading && correctedCurrentReading === originalCurrentReading) {
    throw Object.assign(new Error("Change the previous reading, current reading, or both"), { status: 400 });
  }
  const originalReadingConsumption = round(originalCurrentReading - previousReading, 3);
  const correctedReadingConsumption = round(correctedCurrentReading - correctedPreviousReading, 3);
  const readingDelta = round(correctedReadingConsumption - originalReadingConsumption, 3);
  const currentReadingDelta = round(correctedCurrentReading - originalCurrentReading, 3);
  const targetImpact = correctedBillImpact(bill, Number(bill.consumptionUnits) + readingDelta);
  const nextReading = currentReadingDelta === 0 ? null : await client.meterReading.findFirst({
    where: {
      meterId: bill.reading.meterId,
      accountId: bill.accountId,
      approvalStatus: "APPROVED",
      previousReading: bill.reading.currentReading,
      OR: [
        { readingDate: { gt: bill.reading.readingDate } },
        { readingDate: bill.reading.readingDate, readingId: { gt: bill.reading.readingId } },
      ],
    },
    include: {
      bills: {
        where: { status: { in: correctableBillStatuses } },
        include: { tariff: { include: { bands: { orderBy: { bandSequence: "asc" } } } }, items: true },
      },
    },
    orderBy: [{ readingDate: "asc" }, { readingId: "asc" }],
  });
  const nextBill = nextReading?.bills?.[0];
  const nextImpact = nextBill ? correctedBillImpact(nextBill, Number(nextBill.consumptionUnits) - currentReadingDelta) : null;
  const impacts = [targetImpact, ...(nextImpact ? [nextImpact] : [])];
  return {
    bill,
    nextReading,
    impacts,
    readingDelta,
    currentReadingDelta,
    originalPreviousReading: previousReading,
    correctedPreviousReading,
    originalCurrentReading,
    correctedCurrentReading,
    adjustmentAmount: round(impacts.reduce((sum, impact) => sum + impact.adjustmentAmount, 0)),
  };
}

async function prepareDisconnectionReadingCorrection(
  client: any,
  postingId: bigint,
  correctedPreviousReading: number,
  correctedCurrentReading: number,
) {
  const postings = await client.$queryRaw(Prisma.sql`
    SELECT dp.*, wo.work_order_number
    FROM aquaflow.disconnection_postings dp
    JOIN aquaflow.work_orders wo ON wo.work_order_id=dp.work_order_id
    WHERE dp.disconnection_posting_id=${postingId}
    LIMIT 1`);
  const posting = postings[0];
  if (!posting) throw Object.assign(new Error("Disconnection reading was not found"), { status: 404 });
  const reading = await client.meterReading.findUnique({
    where: { readingId: posting.reading_id },
    include: { meter: true },
  });
  if (!reading) throw Object.assign(new Error("The disconnection meter reading was not found"), { status: 404 });
  const originalPreviousReading = Number(reading.previousReading);
  const originalCurrentReading = Number(reading.currentReading);
  if (correctedCurrentReading < correctedPreviousReading) {
    throw Object.assign(new Error("Corrected current reading cannot be below the corrected previous reading"), { status: 400 });
  }
  if (correctedPreviousReading === originalPreviousReading && correctedCurrentReading === originalCurrentReading) {
    throw Object.assign(new Error("Change the previous reading, current reading, or both"), { status: 400 });
  }
  const account = await client.customerAccount.findUnique({
    where: { accountId: posting.account_id },
    include: { customer: true, category: true },
  });
  if (!account) throw Object.assign(new Error("Customer account was not found"), { status: 404 });
  const tariff = await client.tariff.findFirst({
    where: {
      categoryId: account.categoryId,
      status: "ACTIVE",
      effectiveFrom: { lte: posting.posted_at },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: posting.posted_at } }],
    },
    include: { bands: { where: { status: "ACTIVE" }, orderBy: { bandSequence: "asc" } } },
    orderBy: { effectiveFrom: "desc" },
  });
  if (!tariff) throw Object.assign(new Error("No active tariff covers the disconnection date"), { status: 409 });
  const correctedConsumption = round(correctedCurrentReading - correctedPreviousReading, 3);
  const calculation = calculateTariff(tariff, correctedConsumption);
  if (!hasValidBillAmounts(calculation)) throw Object.assign(new Error("The corrected reading produced invalid charges"), { status: 409 });
  const correctedFee = posting.fee_overridden ? Number(posting.disconnection_fee) : calculation.totalCurrentCharges;
  const feeAdjustment = round(correctedFee - Number(posting.disconnection_fee));
  const currentReadingDelta = round(correctedCurrentReading - originalCurrentReading, 3);
  const nextReading = currentReadingDelta === 0 ? null : await client.meterReading.findFirst({
    where: {
      meterId: reading.meterId,
      accountId: reading.accountId,
      approvalStatus: "APPROVED",
      previousReading: reading.currentReading,
      OR: [
        { readingDate: { gt: reading.readingDate } },
        { readingDate: reading.readingDate, readingId: { gt: reading.readingId } },
      ],
    },
    include: {
      bills: {
        where: { status: { in: correctableBillStatuses } },
        include: { tariff: { include: { bands: { orderBy: { bandSequence: "asc" } } } }, items: true },
      },
    },
    orderBy: [{ readingDate: "asc" }, { readingId: "asc" }],
  });
  const nextBill = nextReading?.bills?.[0];
  const nextImpact = nextBill ? correctedBillImpact(nextBill, Number(nextBill.consumptionUnits) - currentReadingDelta) : null;
  const adjustmentAmount = round(feeAdjustment + (nextImpact?.adjustmentAmount ?? 0));
  return {
    posting, reading, account, calculation, correctedFee, feeAdjustment,
    nextReading, impacts: nextImpact ? [nextImpact] : [], adjustmentAmount,
    originalPreviousReading, correctedPreviousReading, originalCurrentReading, correctedCurrentReading,
  };
}

async function prepareReplacementReadingCorrection(
  client: any,
  replacementId: bigint,
  correctedPreviousReading: number,
  correctedCurrentReading: number,
) {
  const replacement = await client.meterReplacement.findUnique({
    where: { replacementId },
    include: { account: { include: { customer: true } }, oldMeter: true, newMeter: true },
  });
  if (!replacement || replacement.requestStatus !== "APPROVED") {
    throw Object.assign(new Error("Approved meter replacement was not found"), { status: 404 });
  }
  const reading = await client.meterReading.findUnique({
    where: { syncId: `METER_REPLACEMENT:${replacementId}` },
    include: {
      meter: true,
      cycle: true,
      bills: {
        where: { status: { in: correctableBillStatuses } },
        include: { tariff: { include: { bands: { orderBy: { bandSequence: "asc" } } } }, items: true },
      },
    },
  });
  if (!reading) throw Object.assign(new Error("The replacement final reading was not found"), { status: 404 });
  const originalPreviousReading = Number(reading.previousReading);
  const originalCurrentReading = Number(reading.currentReading);
  if (correctedCurrentReading < correctedPreviousReading) {
    throw Object.assign(new Error("Corrected final reading cannot be below the corrected previous reading"), { status: 400 });
  }
  if (correctedPreviousReading === originalPreviousReading && correctedCurrentReading === originalCurrentReading) {
    throw Object.assign(new Error("Change the previous reading, final reading, or both"), { status: 400 });
  }
  let bill = reading.bills[0] ?? null;
  if (!bill && reading.cycle?.billingCycleId) {
    bill = await client.bill.findFirst({
      where: {
        accountId: replacement.accountId,
        billingCycleId: reading.cycle.billingCycleId,
        status: { in: correctableBillStatuses },
      },
      include: { tariff: { include: { bands: { orderBy: { bandSequence: "asc" } } } }, items: true },
      orderBy: { billId: "asc" },
    });
  }
  const originalConsumption = round(originalCurrentReading - originalPreviousReading, 3);
  const correctedConsumption = round(correctedCurrentReading - correctedPreviousReading, 3);
  const readingDelta = round(correctedConsumption - originalConsumption, 3);
  const impact = bill ? correctedBillImpact(bill, Number(bill.consumptionUnits) + readingDelta) : null;
  return {
    replacement, reading, impacts: impact ? [impact] : [],
    adjustmentAmount: impact?.adjustmentAmount ?? 0,
    originalPreviousReading, correctedPreviousReading, originalCurrentReading, correctedCurrentReading,
  };
}

function isSkippableBillRowError(error: any) {
  const text = `${error?.message ?? ""} ${error?.meta?.message ?? ""}`;
  return error?.code === "P2002" || text.includes("23514") || text.includes("ck_bill_amounts");
}

async function cycleCandidates(cycleId: bigint, filters: any = {}) {
  const cycle = await prisma.billingCycle.findUnique({
    where: { billingCycleId: cycleId },
    include: { billingPeriodGroup: true, readingCycles: true },
  });
  if (!cycle) throw Object.assign(new Error("Billing period not found"), { status: 404 });
  if (!cycle.billingPeriodGroup) {
    throw Object.assign(new Error("Link this billing period to a billing period group before generating bills"), { status: 409 });
  }
  if (
    cycle.periodStart < cycle.billingPeriodGroup.periodStart ||
    cycle.periodEnd > cycle.billingPeriodGroup.periodEnd
  ) {
    throw Object.assign(
      new Error("The billing period dates must fall within its billing period group date range"),
      { status: 409 },
    );
  }
  const readingCycle = cycle.readingCycles[0];
  if (!readingCycle) throw Object.assign(new Error("Link a reading cycle to this billing period before generating bills"), { status: 409 });
  if (readingCycle.status !== "CLOSED") throw Object.assign(new Error("The linked reading cycle must be closed before bill generation"), { status: 409 });

  const accounts = await prisma.customerAccount.findMany({
    where: {
      ...(filters.accountIds?.length ? { accountId: { in: filters.accountIds.map((value: bigint | string) => BigInt(value)) } } : {}),
      ...(filters.zoneId ? { property: { zoneId: BigInt(filters.zoneId) } } : {}),
      ...(filters.routeId ? { OR: [{ routeId: BigInt(filters.routeId) }, { property: { routeId: BigInt(filters.routeId) } }] } : {}),
      ...(filters.categoryId ? { categoryId: BigInt(filters.categoryId) } : {}),
      // Billing follows the approved cycle reading, even if the account or
      // assignment status changed after that reading was captured.
      meterReadings: { some: { readingCycleId: readingCycle.readingCycleId, approvalStatus: "APPROVED", bills: { none: {} } } },
    },
    include: {
      customer: true,
      category: true,
      property: { include: { zone: true, route: true } },
      route: true,
      meterAssignments: {
        where: { assignmentStatus: "ACTIVE", removalDate: null },
        take: 1,
        include: { meter: { include: { readings: { where: { readingCycleId: readingCycle.readingCycleId, approvalStatus: "APPROVED", bills: { none: {} } }, take: 1 } } } },
      },
      meterReadings: {
        where: { readingCycleId: readingCycle.readingCycleId, approvalStatus: "APPROVED", bills: { none: {} } },
        include: { meter: true },
        orderBy: [{ readingDate: "asc" }, { readingId: "asc" }],
      },
      bills: { where: { billingCycleId: cycleId }, take: 1 },
    },
    orderBy: { accountNumber: "asc" },
  });
  const tariffs = await prisma.tariff.findMany({
    where: {
      status: "ACTIVE",
      effectiveFrom: { lte: cycle.periodEnd },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: cycle.periodStart } }],
    },
    include: { bands: { where: { status: "ACTIVE" }, orderBy: { bandSequence: "asc" } } },
  });

  const rows = accounts.map((account: any) => {
    const assignment = account.meterAssignments[0];
    // A replacement can legitimately produce two approved readings in one
    // cycle: the old meter's final reading and the new meter's cycle reading.
    // Bill their combined consumption once against the customer account.
    const cycleReadings = account.meterReadings ?? [];
    const reading = cycleReadings[cycleReadings.length - 1] ?? assignment?.meter?.readings?.[0];
    const tariff = tariffs.find((value: any) => value.categoryId === account.categoryId);
    let issue = "NONE";
    if (account.bills.length) issue = "DUPLICATE_BILL";
    else if (!tariff) issue = "MISSING_TARIFF";
    else if (!reading) issue = "MISSING_READING";
    else {
      const exception = cycleReadings.find((value: any) => value.exceptionType && value.exceptionType !== "NONE")?.exceptionType;
      if (exception) issue = exception === "HIGH" ? "HIGH_USAGE" : exception;
    }
    const consumption = cycleReadings.length
      ? cycleReadings.reduce((sum: number, value: any) => sum + Number(value.consumption), 0)
      : Number(reading?.consumption ?? 0);
    const calculation = tariff ? calculateTariff(tariff, consumption) : null;
    if (!["DUPLICATE_BILL", "MISSING_TARIFF", "MISSING_READING"].includes(issue)) {
      if (!Number.isFinite(consumption)) issue = "INVALID_READING";
      else if (consumption < 0) issue = "NEGATIVE";
      else if (calculation && !hasValidBillAmounts(calculation)) issue = "INVALID_CALCULATION";
    }
    const previousBalance = filters.includePreviousBalance === false ? 0 : Number(account.currentBalance);
    const penalties = 0;
    // A negative account balance is customer credit. It can offset the new
    // charges, but a bill itself must never carry a negative amount due; any
    // unused credit remains on the customer account for future postings.
    const totalAmountDue = calculation
      ? round(Math.max(0, previousBalance + calculation.totalCurrentCharges + penalties))
      : 0;
    return {
      account,
      assignment,
      reading,
      tariff,
      consumption,
      calculation,
      previousBalance,
      penalties,
      issue,
      eligible: !["DUPLICATE_BILL", "MISSING_TARIFF", "MISSING_READING", "NEGATIVE", "INVALID_READING", "INVALID_CALCULATION"].includes(issue),
      totalAmountDue,
    };
  });
  return { cycle, readingCycle, rows };
}

async function event(data: Prisma.BillingEventUncheckedCreateInput) {
  return prisma.billingEvent.create({ data });
}

billingRouter.get("/cycles", async (req, res, next) => {
  try {
    const status = String(req.query.status ?? "");
    const rows = await prisma.billingCycle.findMany({
      include: { readingCycles: true, creator: true, poster: true, _count: { select: { bills: true } }, bills: { select: { status: true, totalCurrentCharges: true, notificationStatus: true } } },
      orderBy: [{ periodStart: "desc" }, { billingCycleId: "desc" }],
    });
    const results = rows.map((row: any) => ({
      ...row,
      operationalStatus: row.status,
      completionStatus: billingCompletionStatus(row.bills),
      totals: {
        amount: round(row.bills.reduce((sum: number, bill: any) => sum + Number(bill.totalCurrentCharges), 0)),
        approvedAwaitingPosting: row.bills.filter((bill: any) => bill.status === "APPROVED").length,
        posted: row.bills.filter((bill: any) => postedBillStatuses.includes(bill.status)).length,
        notified: row.bills.filter((bill: any) => bill.notificationStatus === "SENT").length,
      },
    }));
    res.json(status ? results.filter((row) => row.completionStatus === status || row.operationalStatus === status) : results);
  } catch (error) { next(error); }
});

billingRouter.get("/period-groups", async (_req, res, next) => {
  try {
    const groups = await prisma.billingPeriodGroup.findMany({
      include: {
        _count: { select: { readingCycles: true, billingCycles: true } },
        billingCycles: {
          include: { bills: { select: { status: true, totalCurrentCharges: true, notificationStatus: true } } },
          orderBy: [{ cycleType: "asc" }, { billingCycleId: "asc" }],
        },
      },
      orderBy: [{ periodStart: "desc" }, { billingPeriodGroupId: "desc" }],
    });
    res.json(groups.map((group) => {
      const bills = group.billingCycles.flatMap((cycle) => cycle.bills);
      const { billingCycles, ...groupDetails } = group;
      const cyclesWithCompletion = billingCycles.map(({ bills: cycleBills, ...cycle }) => ({
        ...cycle,
        operationalStatus: cycle.status,
        completionStatus: billingCompletionStatus(cycleBills),
        billCount: cycleBills.length,
      }));
      return {
        ...groupDetails,
        billingCycles: cyclesWithCompletion,
        status: aggregateBillingGroupStatus(cyclesWithCompletion.map((cycle) => cycle.completionStatus)),
        memberCount: billingCycles.length,
        readingCycleCount: group._count.readingCycles,
        replacementCount: billingCycles.filter((cycle) => cycle.cycleType === "METER_REPLACEMENT").length,
        totals: {
          bills: bills.length,
          amount: round(bills.reduce((sum, bill) => sum + Number(bill.totalCurrentCharges), 0)),
        },
      };
    }));
  } catch (error) { next(error); }
});

billingRouter.post("/period-groups", requireRole("SYSTEM_ADMIN", "BILLING_OFFICER", "BILLING_SUPERVISOR"), async (req, res, next) => {
  const data = parse(z.object({
    groupCode: z.string().trim().min(2).max(40),
    groupName: z.string().trim().min(3).max(150),
    periodStart: dayText,
    periodEnd: dayText,
  }).superRefine((value, ctx) => {
    if (value.periodEnd < value.periodStart) ctx.addIssue({ code: "custom", path: ["periodEnd"], message: "Group end date must be on or after its start date" });
  }), req.body, res);
  if (!data) return;
  try {
    const periodStart = day(data.periodStart);
    const periodEnd = day(data.periodEnd);
    const overlapping = await prisma.billingPeriodGroup.findFirst({
      where: {
        periodStart: { lte: periodEnd },
        periodEnd: { gte: periodStart },
      },
    });
    if (overlapping) {
      return res.status(409).json({ error: `The selected dates overlap ${overlapping.groupName} (${overlapping.groupCode})` });
    }
    const group = await prisma.billingPeriodGroup.create({ data: {
      groupCode: data.groupCode,
      groupName: data.groupName,
      periodStart,
      periodEnd,
    } });
    res.status(201).json(group);
  } catch (error: any) {
    if (error.code === "P2002") return res.status(409).json({ error: "Billing period group code already exists" });
    next(error);
  }
});

billingRouter.patch("/period-groups/:id", requireRole("SYSTEM_ADMIN", "BILLING_OFFICER", "BILLING_SUPERVISOR"), async (req, res, next) => {
  const groupId = parse(id, req.params.id, res);
  const data = parse(z.object({
    groupCode: z.string().trim().min(2).max(40),
    groupName: z.string().trim().min(3).max(150),
    periodStart: dayText,
    periodEnd: dayText,
  }).superRefine((value, ctx) => {
    if (value.periodEnd < value.periodStart) ctx.addIssue({ code: "custom", path: ["periodEnd"], message: "Group end date must be on or after its start date" });
  }), req.body, res);
  if (!groupId || !data) return;
  try {
    const periodStart = day(data.periodStart);
    const periodEnd = day(data.periodEnd);
    const existing = await prisma.billingPeriodGroup.findUnique({ where: { billingPeriodGroupId: groupId } });
    if (!existing) return res.status(404).json({ error: "Billing period group not found" });
    const overlapping = await prisma.billingPeriodGroup.findFirst({
      where: {
        billingPeriodGroupId: { not: groupId },
        periodStart: { lte: periodEnd },
        periodEnd: { gte: periodStart },
      },
    });
    if (overlapping) {
      return res.status(409).json({ error: `The selected dates overlap ${overlapping.groupName} (${overlapping.groupCode})` });
    }
    const [outsideBillingCycle, outsideReadingCycle] = await Promise.all([
      prisma.billingCycle.findFirst({
        where: {
          billingPeriodGroupId: groupId,
          OR: [{ periodStart: { lt: periodStart } }, { periodEnd: { gt: periodEnd } }],
        },
      }),
      prisma.readingCycle.findFirst({
        where: {
          billingPeriodGroupId: groupId,
          OR: [{ startDate: { lt: periodStart } }, { endDate: { gt: periodEnd } }],
        },
      }),
    ]);
    if (outsideBillingCycle || outsideReadingCycle) {
      return res.status(409).json({ error: "The new date range must still contain every reading and billing cycle already linked to this group" });
    }
    const updated = await prisma.billingPeriodGroup.update({
      where: { billingPeriodGroupId: groupId },
      data: { ...data, periodStart, periodEnd, updatedAt: new Date() },
    });
    res.json(updated);
  } catch (error: any) {
    if (error.code === "P2002") return res.status(409).json({ error: "Billing period group code already exists" });
    next(error);
  }
});

billingRouter.post("/cycles", requireRole("SYSTEM_ADMIN", "BILLING_OFFICER", "BILLING_SUPERVISOR"), async (req, res, next) => {
  const data = parse(z.object({
    billingPeriodGroupId: optionalId,
    cycleCode: z.string().trim().min(2).max(30),
    cycleName: z.string().trim().min(3).max(150),
    readingCycleId: id,
    periodStart: dayText,
    periodEnd: dayText,
    dueDate: dayText,
    penaltyDate: z.string().optional(),
    frequency: z.enum(["WEEKLY", "MONTHLY", "CUSTOM"]),
    status: z.enum(["DRAFT", "OPEN"]).default("DRAFT"),
    defaultNotification: z.enum(["SMS_APP", "SMS", "APP", "EMAIL"]).default("SMS_APP"),
    remarks: z.string().trim().max(2000).optional(),
  }).superRefine((value, ctx) => {
    if (value.periodEnd < value.periodStart) ctx.addIssue({ code: "custom", path: ["periodEnd"], message: "Period end must be on or after period start" });
    if (value.dueDate < value.periodEnd) ctx.addIssue({ code: "custom", path: ["dueDate"], message: "Due date must be on or after period end" });
    if (value.penaltyDate && value.penaltyDate < value.dueDate) ctx.addIssue({ code: "custom", path: ["penaltyDate"], message: "Penalty date must be on or after due date" });
  }), req.body, res);
  if (!data) return;
  try {
    const readingCycle = await prisma.readingCycle.findUnique({ where: { readingCycleId: data.readingCycleId } });
    if (!readingCycle) return res.status(404).json({ error: "Reading cycle not found" });
    if (readingCycle.billingCycleId) return res.status(409).json({ error: "This reading cycle is already linked to a billing period" });
    const created = await prisma.$transaction(async (tx) => {
      const periodStart = day(data.periodStart);
      const periodEnd = day(data.periodEnd);
      const dueDate = day(data.dueDate);
      const group = data.billingPeriodGroupId
        ? await tx.billingPeriodGroup.findUnique({ where: { billingPeriodGroupId: BigInt(String(data.billingPeriodGroupId)) } })
        : await ensureBillingPeriodGroup(tx, periodStart);
      if (!group) throw Object.assign(new Error("Selected billing period group was not found"), { status: 404 });
      if (readingCycle.billingPeriodGroupId && readingCycle.billingPeriodGroupId !== group.billingPeriodGroupId) {
        throw Object.assign(new Error("The reading cycle belongs to a different period group"), { status: 409 });
      }
      if (periodStart < group.periodStart || periodEnd > group.periodEnd) {
        throw Object.assign(new Error("The billing period dates must fall within the selected billing period group"), { status: 400 });
      }
      const cycle = await tx.billingCycle.create({ data: {
        billingPeriodGroupId: group.billingPeriodGroupId, cycleType: billingCycleType(data.cycleCode),
        cycleCode: data.cycleCode, cycleName: data.cycleName, periodStart, periodEnd, dueDate,
        penaltyDate: data.penaltyDate ? day(data.penaltyDate) : null, frequency: data.frequency, status: data.status,
        defaultNotification: data.defaultNotification, remarks: data.remarks, createdBy: uid(req),
      } });
      await tx.readingCycle.update({
        where: { readingCycleId: data.readingCycleId },
        data: {
          billingCycleId: cycle.billingCycleId,
          billingPeriodGroupId: group.billingPeriodGroupId,
          updatedAt: new Date(),
        },
      });
      await tx.billingEvent.create({ data: { billingCycleId: cycle.billingCycleId, eventType: "PERIOD_CREATED", newStatus: cycle.status, details: data.remarks, performedBy: uid(req) } });
      return cycle;
    });
    res.status(201).json(created);
  } catch (error: any) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    if (error.code === "P2002") return res.status(409).json({ error: "Billing period code already exists" });
    next(error);
  }
});

billingRouter.patch("/cycles/:id/status", requireRole("SYSTEM_ADMIN", "BILLING_SUPERVISOR", "FINANCE_MANAGER"), async (req, res, next) => {
  const cycleId = parse(id, req.params.id, res);
  const data = parse(z.object({ status: z.enum(["OPEN", "CLOSED", "CANCELLED"]), reason: z.string().trim().min(3).max(1000) }), req.body, res);
  if (!cycleId || !data) return;
  try {
    const cycle = await prisma.billingCycle.findUnique({ where: { billingCycleId: cycleId }, include: { bills: true } });
    if (!cycle) return res.status(404).json({ error: "Billing period not found" });
    if (data.status === "CLOSED" && cycle.bills.some((bill: any) => !["POSTED", "PAID", "PARTIALLY_PAID", "CANCELLED"].includes(bill.status))) return res.status(409).json({ error: "All bills must be posted or cancelled before closing the period" });
    if (data.status === "CANCELLED" && cycle.bills.length) return res.status(409).json({ error: "A billing period with generated bills cannot be cancelled" });
    const updated = await prisma.billingCycle.update({ where: { billingCycleId: cycleId }, data: { status: data.status, updatedAt: new Date() } });
    await event({ billingCycleId: cycleId, eventType: `PERIOD_${data.status}`, previousStatus: cycle.status, newStatus: data.status, details: data.reason, performedBy: uid(req) });
    res.json(updated);
  } catch (error) { next(error); }
});

billingRouter.get("/preview", async (req, res, next) => {
  const cycleId = parse(id, req.query.billingCycleId, res);
  if (!cycleId) return;
  try {
    const rawAccountIds = String(req.query.accountIds ?? "").split(",").map((value) => value.trim()).filter(Boolean);
    if (rawAccountIds.some((value) => !/^\d+$/.test(value))) return res.status(400).json({ error: "accountIds must contain valid account IDs" });
    const result = await cycleCandidates(cycleId, {
      zoneId: req.query.zoneId, routeId: req.query.routeId, categoryId: req.query.categoryId,
      accountIds: Array.from(new Set(rawAccountIds)).map((value) => BigInt(value)),
      includePreviousBalance: String(req.query.includePreviousBalance ?? "true") === "true",
    });
    res.json({
      cycle: result.cycle,
      readingCycle: result.readingCycle,
      summary: {
        accounts: result.rows.length,
        eligible: result.rows.filter((row) => row.eligible).length,
        approvedReadings: result.rows.filter((row) => row.reading).length,
        missingReadings: result.rows.filter((row) => row.issue === "MISSING_READING").length,
        missingTariffs: result.rows.filter((row) => row.issue === "MISSING_TARIFF").length,

        duplicates: result.rows.filter((row) => row.issue === "DUPLICATE_BILL").length,
        exceptions: result.rows.filter((row) => row.eligible && row.issue !== "NONE").length,
        totalAmount: round(result.rows.filter((row) => row.eligible).reduce((sum, row) => sum + row.totalAmountDue, 0)),
      },
      rows: result.rows.map((row) => ({
        accountId: row.account.accountId,
        accountNumber: row.account.accountNumber,
        customerName: customerName(row.account.customer),
        category: row.account.category.categoryName,
        zone: row.account.property.zone.zoneName,
        route: row.account.route?.routeName ?? row.account.property.route?.routeName,
        meterNumber: row.assignment?.meter?.meterNumber ?? row.reading?.meter?.meterNumber,
        readingId: row.reading?.readingId,
        consumption: row.consumption,
        tariffName: row.tariff?.tariffName,
        billingMethod: row.tariff?.billingMethod,
        calculation: row.calculation,
        previousBalance: row.previousBalance,
        totalAmountDue: row.totalAmountDue,
        issue: row.issue,
        eligible: row.eligible,
      })),
    });


  } catch (error: any) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

billingRouter.post("/generate", requireRole("SYSTEM_ADMIN", "BILLING_OFFICER"), async (req, res, next) => {
  const data = parse(z.object({ billingCycleId: id, includePreviousBalance: z.boolean().default(true), includePenalties: z.boolean().default(true), sendForApproval: z.boolean().default(true), zoneId: optionalId, routeId: optionalId, categoryId: optionalId, accountIds: z.array(id).min(1).max(500).optional() }), req.body, res);
  if (!data) return;
  try {
    const result = await cycleCandidates(data.billingCycleId, data);
    const isPostedBackfill = result.cycle.status === "POSTED";
    const acceptsTargetedGeneration = data.accountIds?.length && result.cycle.status === "PENDING_APPROVAL";
    if (!["DRAFT", "OPEN", "PROCESSING", "RETURNED"].includes(result.cycle.status) && !acceptsTargetedGeneration && !isPostedBackfill) return res.status(409).json({ error: "This billing period no longer accepts bill generation" });
    if (isPostedBackfill && !data.sendForApproval) return res.status(409).json({ error: "Bills backfilled into a posted period must be sent for approval" });
    const eligible = result.rows.filter((row) => row.eligible);
    if (!eligible.length) return res.status(409).json({ error: "No eligible accounts. Review missing tariffs, readings, account status and duplicate bills in the preview." });
    const generated: any[] = [];
    const generationSkipped: Array<{ accountNumber: string; issue: string }> = [];
    for (const row of eligible) {
      try {
        const tariff = row.tariff!;
        const calculation = row.calculation!;
        const bill = await prisma.$transaction(async (tx) => {
          const billNumber = `BILL-${result.cycle.cycleCode.replace(/[^A-Z0-9]/gi, "")}-${String(row.account.accountId).padStart(6, "0")}`.slice(0, 40);
          const created = await tx.bill.create({ data: {
            billNumber, accountId: row.account.accountId, billingCycleId: result.cycle.billingCycleId, tariffId: tariff.tariffId, readingId: row.reading?.readingId,
            previousBalance: row.previousBalance, consumptionUnits: row.consumption, consumptionCharge: calculation.consumptionCharge,
            minimumChargeAdjustment: calculation.minimumChargeAdjustment, standingCharge: calculation.standingCharge, meterRent: calculation.meterRent,
            fixedCharges: calculation.fixedCharges, penalties: row.penalties, totalCurrentCharges: calculation.totalCurrentCharges,
            totalAmountDue: row.totalAmountDue, issueDate: result.cycle.periodEnd, dueDate: result.cycle.dueDate,
            status: data.sendForApproval ? "PENDING_APPROVAL" : "DRAFT", generatedBy: uid(req), exceptionType: row.issue,
            items: { create: calculation.items },
          } });
          await tx.billingEvent.create({ data: { billingCycleId: result.cycle.billingCycleId, billId: created.billId, eventType: "BILL_GENERATED", newStatus: created.status, details: `Generated from ${row.reading ? "approved reading" : "flat billing"}`, performedBy: uid(req), metadata: { consumption: row.consumption, tariffId: tariff.tariffId.toString() } } });
          return created;
        });
        generated.push(bill);
      } catch (error: any) {
        if (!isSkippableBillRowError(error)) throw error;
        const issue = error.code === "P2002" ? "DUPLICATE_BILL" : "INVALID_BILL_AMOUNTS";
        generationSkipped.push({ accountNumber: row.account.accountNumber, issue });
        console.warn(`Skipped bill generation for ${row.account.accountNumber}: ${issue}`);
      }
    }
    // A posted period may receive a controlled missing-bill backfill. Keep the
    // period posted while the new bills follow their own approval/posting flow.
    const nextStatus = isPostedBackfill ? "POSTED" : data.sendForApproval ? "PENDING_APPROVAL" : "PROCESSING";
    await prisma.billingCycle.update({ where: { billingCycleId: data.billingCycleId }, data: { status: nextStatus, updatedAt: new Date() } });
    await event({ billingCycleId: data.billingCycleId, eventType: "BATCH_GENERATED", previousStatus: result.cycle.status, newStatus: nextStatus, details: `${generated.length} bill(s) generated${isPostedBackfill ? " as a posted-period backfill" : ""}`, performedBy: uid(req) });
    const validationIssues = result.rows.filter((row) => !row.eligible).length;
    res.status(201).json({
      generated: generated.length,
      skipped: validationIssues + generationSkipped.length,
      issues: validationIssues,
      generationSkipped,
    });
  } catch (error: any) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

billingRouter.get("/bills", async (req, res, next) => {
  try {
    const cycleId = req.query.billingCycleId ? BigInt(String(req.query.billingCycleId)) : undefined;
    const groupId = req.query.billingPeriodGroupId ? BigInt(String(req.query.billingPeriodGroupId)) : undefined;
    const accountId = req.query.accountId ? BigInt(String(req.query.accountId)) : undefined;
    const status = String(req.query.status ?? "");
    const notificationStatus = String(req.query.notificationStatus ?? "");
    const notificationEligible = String(req.query.notificationEligible ?? "").toLowerCase() === "true";
    const requestedBillingCategory = String(req.query.billingCategory ?? "").toUpperCase();
    const billingCategory = ["MR", "OTHER"].includes(requestedBillingCategory) ? requestedBillingCategory : "";
    const search = String(req.query.search ?? "");
    const take = Math.min(10_000, Math.max(1, Number(req.query.limit) || 2_000));
    const rows = await prisma.bill.findMany({
      where: {
        ...(cycleId
          ? { billingCycleId: cycleId }
          : groupId || billingCategory
            ? { billingCycle: {
                ...(groupId ? { billingPeriodGroupId: groupId } : {}),
                ...(billingCategory === "MR"
                  ? { cycleType: "METER_REPLACEMENT" }
                  : billingCategory === "OTHER"
                    ? { cycleType: { not: "METER_REPLACEMENT" } }
                    : {}),
              } }
            : {}),
        ...(accountId ? { accountId } : {}),
        ...(status ? { status: status === "POSTED_GROUP" ? { in: [...postedBillStatuses] } : status } : {}),
        ...(notificationEligible ? { AND: [{ status: { in: [...postedBillStatuses] } }] } : {}),
        ...(notificationEligible ? { readingId: { not: null } } : {}),
        ...(notificationStatus === "NOT_NOTIFIED"
          ? { notificationStatus: { notIn: ["QUEUED", "SENT", "NOT_REQUIRED"] } }
          : notificationStatus
            ? { notificationStatus }
            : {}),
        ...(search ? { OR: [{ billNumber: { contains: search, mode: "insensitive" } }, { account: { accountNumber: { contains: search, mode: "insensitive" } } }, { account: { customer: { customerNumber: { contains: search, mode: "insensitive" } } } }, { account: { customer: { firstName: { contains: search, mode: "insensitive" } } } }, { account: { customer: { middleName: { contains: search, mode: "insensitive" } } } }, { account: { customer: { lastName: { contains: search, mode: "insensitive" } } } }, { account: { customer: { organizationName: { contains: search, mode: "insensitive" } } } }] } : {}),
      },
      include: notificationEligible ? notificationBillInclude : billInclude,
      orderBy: { createdAt: "desc" }, take,
    });
    res.json(rows.map((row: any) => ({ ...row, customerName: customerName(row.account.customer) })));
  } catch (error) { next(error); }
});

// The approval screen is intentionally backed by a narrow, paginated query.
// The general bill endpoint includes the complete invoice/audit graph and is
// appropriate for invoice detail, but loading that graph for an entire billing
// group can turn a few thousand bills into a very large response.
billingRouter.get("/bills/approval-queue", async (req, res, next) => {
  try {
    const cycleId = req.query.billingCycleId ? BigInt(String(req.query.billingCycleId)) : undefined;
    const groupId = req.query.billingPeriodGroupId ? BigInt(String(req.query.billingPeriodGroupId)) : undefined;
    if (!cycleId && !groupId) return res.status(400).json({ error: "Select a billing period or billing period group" });

    const search = String(req.query.search ?? "").trim();
    const pendingPage = Math.max(1, Number(req.query.pendingPage) || 1);
    const processedPage = Math.max(1, Number(req.query.processedPage) || 1);
    const pageSize = Math.min(1000, Math.max(10, Number(req.query.pageSize) || 1000));
    const scope: Prisma.BillWhereInput = cycleId
      ? { billingCycleId: cycleId }
      : { billingCycle: { billingPeriodGroupId: groupId } };
    const searchFilter: Prisma.BillWhereInput = search ? {
      OR: [
        { billNumber: { contains: search, mode: "insensitive" } },
        { account: { accountNumber: { contains: search, mode: "insensitive" } } },
        { account: { customer: { customerNumber: { contains: search, mode: "insensitive" } } } },
        { account: { customer: { firstName: { contains: search, mode: "insensitive" } } } },
        { account: { customer: { middleName: { contains: search, mode: "insensitive" } } } },
        { account: { customer: { lastName: { contains: search, mode: "insensitive" } } } },
        { account: { customer: { organizationName: { contains: search, mode: "insensitive" } } } },
      ],
    } : {};
    const pendingWhere: Prisma.BillWhereInput = { AND: [scope, searchFilter], status: "PENDING_APPROVAL" };
    const processedWhere: Prisma.BillWhereInput = {
      AND: [scope, searchFilter],
      status: { notIn: ["PENDING_APPROVAL", ...postedBillStatuses] },
    };
    const customerSelect = {
      customerType: true,
      organizationName: true,
      firstName: true,
      middleName: true,
      lastName: true,
    } as const;
    const userSelect = { username: true, firstName: true, lastName: true } as const;
    const approvedEvidenceWhere: Prisma.BillWhereInput = {
      AND: [scope],
      status: "APPROVED",
      OR: [
        { postedAt: { not: null } },
        { postedBy: { not: null } },
        { events: { some: { eventType: "BILL_POSTED" } } },
      ],
    };
    const approvedEligibleWhere: Prisma.BillWhereInput = {
      AND: [scope],
      status: "APPROVED",
      postedAt: null,
      postedBy: null,
      events: { none: { eventType: "BILL_POSTED" } },
    };
    const [statusCounts, approvedEligible, postingInconsistencies, pendingTotal, pendingRows, processedTotal, processedRows] = await Promise.all([
      prisma.bill.groupBy({ by: ["status"], where: scope, _count: { _all: true } }),
      prisma.bill.count({ where: approvedEligibleWhere }),
      prisma.bill.count({ where: approvedEvidenceWhere }),
      prisma.bill.count({ where: pendingWhere }),
      prisma.bill.findMany({
        where: pendingWhere,
        select: {
          billId: true,
          billNumber: true,
          billingCycleId: true,
          consumptionUnits: true,
          totalCurrentCharges: true,
          totalAmountDue: true,
          exceptionType: true,
          status: true,
          account: { select: { accountNumber: true, customer: { select: customerSelect } } },
          tariff: { select: { tariffName: true } },
          items: { select: { billItemId: true, description: true, amount: true }, orderBy: { billItemId: "asc" } },
        },
        orderBy: { billId: "desc" },
        skip: (pendingPage - 1) * pageSize,
        take: pageSize,
      }),
      prisma.bill.count({ where: processedWhere }),
      prisma.bill.findMany({
        where: processedWhere,
        select: {
          billId: true,
          billNumber: true,
          totalAmountDue: true,
          status: true,
          account: { select: { accountNumber: true, customer: { select: customerSelect } } },
          approver: { select: userSelect },
          poster: { select: userSelect },
        },
        orderBy: { billId: "desc" },
        skip: (processedPage - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    const serialize = (row: any) => ({ ...row, customerName: customerName(row.account.customer) });
    res.json({
      pending: {
        items: pendingRows.map(serialize),
        total: pendingTotal,
        page: pendingPage,
        pages: Math.max(1, Math.ceil(pendingTotal / pageSize)),
      },
      processed: {
        items: processedRows.map(serialize),
        total: processedTotal,
        page: processedPage,
        pages: Math.max(1, Math.ceil(processedTotal / pageSize)),
      },
      statusCounts: {
        ...Object.fromEntries(statusCounts.map((row) => [row.status, row._count._all])),
        approvedEligible,
        postingInconsistencies,
      },
      pageSize,
    });
  } catch (error) { next(error); }
});

billingRouter.get("/bills/posting-candidates", async (req, res, next) => {
  try {
    const cycleId = req.query.billingCycleId ? BigInt(String(req.query.billingCycleId)) : undefined;
    const groupId = req.query.billingPeriodGroupId ? BigInt(String(req.query.billingPeriodGroupId)) : undefined;
    if (!cycleId && !groupId) return res.status(400).json({ error: "Select a billing period or billing period group" });
    const rows = await prisma.bill.findMany({
      where: {
        status: "APPROVED",
        postedAt: null,
        postedBy: null,
        events: { none: { eventType: "BILL_POSTED" } },
        ...(cycleId ? { billingCycleId: cycleId } : { billingCycle: { billingPeriodGroupId: groupId } }),
      },
      select: { billId: true, billingCycleId: true },
      orderBy: { billId: "asc" },
    });
    const postingInconsistencies = await prisma.bill.count({
      where: {
        status: "APPROVED",
        OR: [
          { postedAt: { not: null } },
          { postedBy: { not: null } },
          { events: { some: { eventType: "BILL_POSTED" } } },
        ],
        ...(cycleId ? { billingCycleId: cycleId } : { billingCycle: { billingPeriodGroupId: groupId } }),
      },
    });
    res.json({ items: rows, postingInconsistencies });
  } catch (error) { next(error); }
});

billingRouter.get("/period-records", async (req, res, next) => {
  try {
    const cycleId = req.query.billingCycleId ? BigInt(String(req.query.billingCycleId)) : undefined;
    const groupId = req.query.billingPeriodGroupId ? BigInt(String(req.query.billingPeriodGroupId)) : undefined;
    const status = String(req.query.status ?? "");
    const search = String(req.query.search ?? "").trim();
    const requestedBillingCategory = String(req.query.billingCategory ?? "").toUpperCase();
    const billingCategory = ["MR", "OTHER"].includes(requestedBillingCategory) ? requestedBillingCategory : "";
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(10, Number(req.query.pageSize) || 50));
    const where: Prisma.BillWhereInput = {
      ...(cycleId
        ? { billingCycleId: cycleId }
        : groupId || billingCategory
          ? { billingCycle: {
              ...(groupId ? { billingPeriodGroupId: groupId } : {}),
              ...(billingCategory === "MR"
                ? { cycleType: "METER_REPLACEMENT" }
                : billingCategory === "OTHER"
                  ? { cycleType: { not: "METER_REPLACEMENT" } }
                  : {}),
            } }
          : {}),
      ...(status ? { status: status === "POSTED_GROUP" ? { in: [...postedBillStatuses] } : status } : {}),
      ...(search ? { OR: [
        { billNumber: { contains: search, mode: "insensitive" } },
        { account: { accountNumber: { contains: search, mode: "insensitive" } } },
        { account: { customer: { customerNumber: { contains: search, mode: "insensitive" } } } },
        { account: { customer: { firstName: { contains: search, mode: "insensitive" } } } },
        { account: { customer: { middleName: { contains: search, mode: "insensitive" } } } },
        { account: { customer: { lastName: { contains: search, mode: "insensitive" } } } },
        { account: { customer: { organizationName: { contains: search, mode: "insensitive" } } } },
      ] } : {}),
    };
    const [total, totals, rows] = await Promise.all([
      prisma.bill.count({ where }),
      prisma.bill.aggregate({
        where,
        _sum: { totalCurrentCharges: true, totalAmountDue: true },
      }),
      prisma.bill.findMany({
        where,
        select: {
          billId: true,
          billNumber: true,
          issueDate: true,
          consumptionUnits: true,
          totalCurrentCharges: true,
          totalAmountDue: true,
          status: true,
          account: {
            select: {
              accountNumber: true,
              customer: {
                select: {
                  customerType: true,
                  organizationName: true,
                  firstName: true,
                  middleName: true,
                  lastName: true,
                },
              },
            },
          },
          billingCycle: { select: { cycleName: true, cycleCode: true, cycleType: true } },
        },
        orderBy: { billId: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    res.json({
      items: rows.map((row) => ({ ...row, customerName: customerName(row.account.customer) })),
      total,
      page,
      pageSize,
      pages: Math.max(1, Math.ceil(total / pageSize)),
      totals: {
        currentCharges: Number(totals._sum.totalCurrentCharges ?? 0),
        amountDue: Number(totals._sum.totalAmountDue ?? 0),
      },
    });
  } catch (error) { next(error); }
});

billingRouter.get("/bills/:id", async (req, res, next) => {
  const billId = parse(id, req.params.id, res); if (!billId) return;
  try {
    const bill = await prisma.bill.findUnique({ where: { billId }, include: billInclude });
    if (!bill) return res.status(404).json({ error: "Bill not found" });
    res.json({ ...bill, customerName: customerName((bill as any).account.customer) });
  } catch (error) { next(error); }
});

billingRouter.get("/reading-corrections/replacements/:id", requireRole("SYSTEM_ADMIN"), async (req, res, next) => {
  const replacementId = parse(id, req.params.id, res); if (!replacementId) return;
  try {
    const replacement = await prisma.meterReplacement.findUnique({
      where: { replacementId },
      include: { account: { include: { customer: true } }, oldMeter: true },
    });
    if (!replacement || replacement.requestStatus !== "APPROVED") return res.status(404).json({ error: "Approved meter replacement was not found" });
    const reading = await prisma.meterReading.findUnique({ where: { syncId: `METER_REPLACEMENT:${replacementId}` } });
    if (!reading) return res.status(404).json({ error: "The replacement final reading was not found" });
    res.json({
      correctionKind: "METER_REPLACEMENT",
      sourceId: replacement.replacementId,
      billNumber: `REP-${replacement.replacementId}`,
      status: "POSTED",
      issueDate: replacement.replacementDate,
      totalCurrentCharges: 0,
      customerName: customerName(replacement.account.customer),
      account: { accountId: replacement.accountId, accountNumber: replacement.account.accountNumber },
      reading: {
        readingId: reading.readingId,
        previousReading: Number(reading.previousReading),
        currentReading: Number(reading.currentReading),
        meter: { meterNumber: replacement.oldMeter.meterNumber },
      },
    });
  } catch (error) { next(error); }
});

billingRouter.post("/reading-corrections/replacements/preview", requireRole("SYSTEM_ADMIN"), async (req, res, next) => {
  const data = parse(z.object({ sourceId: id, correctedPreviousReading: z.coerce.number().min(0), correctedCurrentReading: z.coerce.number().min(0) }), req.body, res);
  if (!data) return;
  try {
    const preview = await prepareReplacementReadingCorrection(prisma, data.sourceId, data.correctedPreviousReading, data.correctedCurrentReading);
    res.json({
      correctedPreviousReading: preview.correctedPreviousReading,
      correctedCurrentReading: preview.correctedCurrentReading,
      adjustmentAmount: preview.adjustmentAmount,
      affectsNextReading: false,
      impactedBills: preview.impacts.map((impact: any) => ({
        billId: impact.bill.billId, billNumber: impact.bill.billNumber, billingCycleId: impact.bill.billingCycleId,
        previousConsumptionUnits: Number(impact.bill.consumptionUnits), correctedConsumptionUnits: impact.consumptionUnits,
        previousCurrentCharges: Number(impact.bill.totalCurrentCharges), correctedCurrentCharges: impact.totalCurrentCharges,
      })),
    });
  } catch (error: any) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

billingRouter.post("/reading-corrections/replacements", requireRole("SYSTEM_ADMIN"), async (req, res, next) => {
  const data = parse(z.object({
    sourceId: id, correctedPreviousReading: z.coerce.number().min(0), correctedCurrentReading: z.coerce.number().min(0),
    reason: z.string().trim().min(3).max(2000),
  }), req.body, res);
  if (!data) return;
  try {
    const result = await prisma.$transaction(async (tx) => {
      const correction = await prepareReplacementReadingCorrection(tx, data.sourceId, data.correctedPreviousReading, data.correctedCurrentReading);
      const correctedAt = new Date();
      const beforeSnapshot = {
        sourceType: "METER_REPLACEMENT", sourceId: data.sourceId.toString(),
        reading: { readingId: correction.reading.readingId.toString(), previousReading: correction.originalPreviousReading, currentReading: correction.originalCurrentReading },
        bills: correction.impacts.map((impact: any) => ({ billId: impact.bill.billId.toString(), consumptionUnits: Number(impact.bill.consumptionUnits), totalCurrentCharges: Number(impact.bill.totalCurrentCharges) })),
      };
      await tx.meterReading.update({ where: { readingId: correction.reading.readingId }, data: {
        previousReading: data.correctedPreviousReading, currentReading: data.correctedCurrentReading, updatedAt: correctedAt,
      } });
      await tx.meterReplacement.update({ where: { replacementId: data.sourceId }, data: { oldFinalReading: data.correctedCurrentReading } });
      await tx.meterEvent.updateMany({ where: { replacementId: data.sourceId, reading: correction.originalCurrentReading }, data: { reading: data.correctedCurrentReading } });
      for (const impact of correction.impacts) {
        await tx.billItem.deleteMany({ where: { billId: impact.bill.billId } });
        await tx.bill.update({ where: { billId: impact.bill.billId }, data: {
          consumptionUnits: impact.consumptionUnits, consumptionCharge: impact.calculation.consumptionCharge,
          minimumChargeAdjustment: impact.calculation.minimumChargeAdjustment, standingCharge: impact.calculation.standingCharge,
          meterRent: impact.calculation.meterRent, fixedCharges: impact.calculation.fixedCharges,
          totalCurrentCharges: impact.totalCurrentCharges, totalAmountDue: impact.totalAmountDue, status: impact.status,
          notificationStatus: "NOT_SENT", revisionNumber: { increment: 1 }, correctedAt, updatedAt: correctedAt,
          items: { create: impact.calculation.items },
        } });
        await tx.billingEvent.create({ data: {
          billingCycleId: impact.bill.billingCycleId, billId: impact.bill.billId, eventType: "READING_CORRECTED",
          previousStatus: impact.bill.status, newStatus: impact.status, details: data.reason, performedBy: uid(req), createdAt: correctedAt,
          metadata: { sourceType: "METER_REPLACEMENT", sourceId: data.sourceId.toString(), adjustmentAmount: impact.adjustmentAmount },
        } });
      }
      const postedAdjustment = correction.impacts
        .filter((impact: any) => ["POSTED", "PARTIALLY_PAID", "PAID"].includes(impact.bill.status))
        .reduce((sum: number, impact: any) => sum + impact.adjustmentAmount, 0);
      if (postedAdjustment) await tx.customerAccount.update({ where: { accountId: correction.replacement.accountId }, data: {
        currentBalance: { increment: round(postedAdjustment) }, updatedAt: correctedAt,
      } });
      await tx.meterReadingEvent.create({ data: {
        readingId: correction.reading.readingId, eventType: "READING_CORRECTED", remarks: data.reason, performedBy: uid(req),
        metadata: { sourceType: "METER_REPLACEMENT", sourceId: data.sourceId.toString(), adjustmentAmount: correction.adjustmentAmount },
      } });
      const afterSnapshot = {
        sourceType: "METER_REPLACEMENT", sourceId: data.sourceId.toString(),
        reading: { readingId: correction.reading.readingId.toString(), previousReading: data.correctedPreviousReading, currentReading: data.correctedCurrentReading },
        bills: correction.impacts.map((impact: any) => ({ billId: impact.bill.billId.toString(), consumptionUnits: impact.consumptionUnits, totalCurrentCharges: impact.totalCurrentCharges })),
      };
      const linkedBill = correction.impacts[0]?.bill ?? null;
      const audit = await tx.readingCorrection.create({ data: {
        readingId: correction.reading.readingId, billId: linkedBill?.billId ?? null,
        sourceType: "METER_REPLACEMENT", sourceId: data.sourceId,
        originalPreviousReading: correction.originalPreviousReading, correctedPreviousReading: data.correctedPreviousReading,
        originalCurrentReading: correction.originalCurrentReading, correctedCurrentReading: data.correctedCurrentReading,
        adjustmentAmount: correction.adjustmentAmount, reason: data.reason, beforeSnapshot, afterSnapshot,
        correctedBy: uid(req)!, correctedAt,
      } });
      return { audit, adjustmentAmount: correction.adjustmentAmount, impactedBills: correction.impacts.map((impact: any) => ({
        billId: impact.bill.billId, billingCycleId: impact.bill.billingCycleId, billNumber: impact.bill.billNumber,
      })) };
    }, { maxWait: 10_000, timeout: 30_000 });
    res.status(201).json(result);
  } catch (error: any) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

billingRouter.get("/reading-corrections/disconnections/:id", requireRole("SYSTEM_ADMIN"), async (req, res, next) => {
  const postingId = parse(id, req.params.id, res); if (!postingId) return;
  try {
    const rows = await prisma.$queryRaw<any[]>`
      SELECT dp.disconnection_posting_id AS "sourceId",dp.disconnection_fee AS "totalCurrentCharges",
        dp.posted_at AS "issueDate",wo.work_order_number AS "billNumber",mr.reading_id AS "readingId",
        mr.previous_reading AS "previousReading",mr.current_reading AS "currentReading",
        m.meter_number AS "meterNumber",ca.account_id AS "accountId",ca.account_number AS "accountNumber",
        COALESCE(NULLIF(TRIM(CONCAT_WS(' ',c.first_name,c.middle_name,c.last_name)),''),c.organization_name,c.customer_number) AS "customerName"
      FROM aquaflow.disconnection_postings dp
      JOIN aquaflow.work_orders wo ON wo.work_order_id=dp.work_order_id
      JOIN aquaflow.meter_readings mr ON mr.reading_id=dp.reading_id
      JOIN aquaflow.meters m ON m.meter_id=dp.meter_id
      JOIN aquaflow.customer_accounts ca ON ca.account_id=dp.account_id
      JOIN aquaflow.customers c ON c.customer_id=ca.customer_id
      WHERE dp.disconnection_posting_id=${postingId}
      LIMIT 1`;
    if (!rows[0]) return res.status(404).json({ error: "Disconnection reading was not found" });
    const row = rows[0];
    res.json({
      correctionKind: "DISCONNECTION",
      sourceId: row.sourceId,
      billNumber: row.billNumber,
      status: "POSTED",
      issueDate: row.issueDate,
      totalCurrentCharges: Number(row.totalCurrentCharges),
      customerName: row.customerName,
      account: { accountId: row.accountId, accountNumber: row.accountNumber },
      reading: {
        readingId: row.readingId,
        previousReading: Number(row.previousReading),
        currentReading: Number(row.currentReading),
        meter: { meterNumber: row.meterNumber },
      },
    });
  } catch (error) { next(error); }
});

billingRouter.post("/reading-corrections/disconnections/preview", requireRole("SYSTEM_ADMIN"), async (req, res, next) => {
  const data = parse(z.object({
    sourceId: id,
    correctedPreviousReading: z.coerce.number().min(0),
    correctedCurrentReading: z.coerce.number().min(0),
  }), req.body, res);
  if (!data) return;
  try {
    const preview = await prepareDisconnectionReadingCorrection(
      prisma, data.sourceId, data.correctedPreviousReading, data.correctedCurrentReading,
    );
    res.json({
      correctedPreviousReading: preview.correctedPreviousReading,
      correctedCurrentReading: preview.correctedCurrentReading,
      previousCharge: Number(preview.posting.disconnection_fee),
      correctedCharge: preview.correctedFee,
      adjustmentAmount: preview.adjustmentAmount,
      affectsNextReading: Boolean(preview.nextReading),
      impactedBills: preview.impacts.map((impact: any) => ({
        billId: impact.bill.billId,
        billNumber: impact.bill.billNumber,
        billingCycleId: impact.bill.billingCycleId,
        previousConsumptionUnits: Number(impact.bill.consumptionUnits),
        correctedConsumptionUnits: impact.consumptionUnits,
        previousCurrentCharges: Number(impact.bill.totalCurrentCharges),
        correctedCurrentCharges: impact.totalCurrentCharges,
      })),
    });
  } catch (error: any) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

billingRouter.post("/reading-corrections/disconnections", requireRole("SYSTEM_ADMIN"), async (req, res, next) => {
  const data = parse(z.object({
    sourceId: id,
    correctedPreviousReading: z.coerce.number().min(0),
    correctedCurrentReading: z.coerce.number().min(0),
    reason: z.string().trim().min(3).max(2000),
  }), req.body, res);
  if (!data) return;
  try {
    const result = await prisma.$transaction(async (tx) => {
      const correction = await prepareDisconnectionReadingCorrection(
        tx, data.sourceId, data.correctedPreviousReading, data.correctedCurrentReading,
      );
      const correctedAt = new Date();
      const beforeSnapshot = {
        sourceType: "DISCONNECTION",
        sourceId: data.sourceId.toString(),
        reading: { readingId: correction.reading.readingId.toString(), previousReading: correction.originalPreviousReading, currentReading: correction.originalCurrentReading },
        disconnectionFee: Number(correction.posting.disconnection_fee),
        bills: correction.impacts.map((impact: any) => ({ billId: impact.bill.billId.toString(), consumptionUnits: Number(impact.bill.consumptionUnits), totalCurrentCharges: Number(impact.bill.totalCurrentCharges) })),
      };
      await tx.meterReading.update({
        where: { readingId: correction.reading.readingId },
        data: { previousReading: data.correctedPreviousReading, currentReading: data.correctedCurrentReading, updatedAt: correctedAt },
      });
      if (correction.nextReading) {
        await tx.meterReading.update({
          where: { readingId: correction.nextReading.readingId },
          data: { previousReading: data.correctedCurrentReading, updatedAt: correctedAt },
        });
      }
      await tx.$executeRaw`
        UPDATE aquaflow.disconnection_postings
        SET previous_reading=${data.correctedPreviousReading},current_reading=${data.correctedCurrentReading},
          default_disconnection_fee=${correction.calculation.totalCurrentCharges},
          disconnection_fee=${correction.correctedFee}
        WHERE disconnection_posting_id=${data.sourceId}`;
      for (const impact of correction.impacts) {
        await tx.billItem.deleteMany({ where: { billId: impact.bill.billId } });
        await tx.bill.update({
          where: { billId: impact.bill.billId },
          data: {
            consumptionUnits: impact.consumptionUnits,
            consumptionCharge: impact.calculation.consumptionCharge,
            minimumChargeAdjustment: impact.calculation.minimumChargeAdjustment,
            standingCharge: impact.calculation.standingCharge,
            meterRent: impact.calculation.meterRent,
            fixedCharges: impact.calculation.fixedCharges,
            totalCurrentCharges: impact.totalCurrentCharges,
            totalAmountDue: impact.totalAmountDue,
            status: impact.status,
            notificationStatus: "NOT_SENT",
            revisionNumber: { increment: 1 },
            correctedAt,
            updatedAt: correctedAt,
            items: { create: impact.calculation.items },
          },
        });
        await tx.billingEvent.create({ data: {
          billingCycleId: impact.bill.billingCycleId,
          billId: impact.bill.billId,
          eventType: "READING_CORRECTED",
          previousStatus: impact.bill.status,
          newStatus: impact.status,
          details: data.reason,
          performedBy: uid(req),
          createdAt: correctedAt,
          metadata: { sourceType: "DISCONNECTION", sourceId: data.sourceId.toString(), adjustmentAmount: impact.adjustmentAmount },
        } });
      }
      const postedAdjustment = round(correction.feeAdjustment + correction.impacts
        .filter((impact: any) => ["POSTED", "PARTIALLY_PAID", "PAID"].includes(impact.bill.status))
        .reduce((sum: number, impact: any) => sum + impact.adjustmentAmount, 0));
      if (postedAdjustment) {
        await tx.customerAccount.update({
          where: { accountId: correction.posting.account_id },
          data: { currentBalance: { increment: postedAdjustment }, updatedAt: correctedAt },
        });
      }
      await tx.meterReadingEvent.create({ data: {
        readingId: correction.reading.readingId,
        eventType: "READING_CORRECTED",
        remarks: data.reason,
        performedBy: uid(req),
        metadata: { sourceType: "DISCONNECTION", sourceId: data.sourceId.toString(), adjustmentAmount: correction.adjustmentAmount },
      } });
      const afterSnapshot = {
        sourceType: "DISCONNECTION",
        sourceId: data.sourceId.toString(),
        reading: { readingId: correction.reading.readingId.toString(), previousReading: data.correctedPreviousReading, currentReading: data.correctedCurrentReading },
        disconnectionFee: correction.correctedFee,
        bills: correction.impacts.map((impact: any) => ({ billId: impact.bill.billId.toString(), consumptionUnits: impact.consumptionUnits, totalCurrentCharges: impact.totalCurrentCharges })),
      };
      const linkedBill = correction.impacts[0]?.bill ?? null;
      const audit = await tx.readingCorrection.create({ data: {
        readingId: correction.reading.readingId,
        billId: linkedBill?.billId ?? null,
        sourceType: "DISCONNECTION",
        sourceId: data.sourceId,
        originalPreviousReading: correction.originalPreviousReading,
        correctedPreviousReading: data.correctedPreviousReading,
        originalCurrentReading: correction.originalCurrentReading,
        correctedCurrentReading: data.correctedCurrentReading,
        adjustmentAmount: correction.adjustmentAmount,
        reason: data.reason,
        beforeSnapshot,
        afterSnapshot,
        correctedBy: uid(req)!,
        correctedAt,
      } });
      return {
        audit,
        adjustmentAmount: correction.adjustmentAmount,
        impactedBills: correction.impacts.map((impact: any) => ({ billId: impact.bill.billId, billingCycleId: impact.bill.billingCycleId, billNumber: impact.bill.billNumber })),
      };
    }, { maxWait: 10_000, timeout: 30_000 });
    res.status(201).json(result);
  } catch (error: any) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

billingRouter.get("/reading-corrections/candidates", requireRole("SYSTEM_ADMIN"), async (req, res, next) => {
  try {
    const search = String(req.query.search ?? "").trim();
    const bills = await prisma.bill.findMany({
      where: {
        readingId: { not: null },
        status: { in: correctableBillStatuses },
        ...(search ? { OR: [
          { billNumber: { contains: search, mode: "insensitive" } },
          { account: { accountNumber: { contains: search, mode: "insensitive" } } },
          { account: { customer: { firstName: { contains: search, mode: "insensitive" } } } },
          { account: { customer: { lastName: { contains: search, mode: "insensitive" } } } },
          { reading: { meter: { meterNumber: { contains: search, mode: "insensitive" } } } },
        ] } : {}),
      },
      include: billInclude,
      orderBy: [{ issueDate: "desc" }, { billId: "desc" }],
      take: 100,
    });
    res.json(bills.map((bill: any) => ({ ...bill, customerName: customerName(bill.account.customer) })));
  } catch (error) { next(error); }
});

billingRouter.post("/reading-corrections/preview", requireRole("SYSTEM_ADMIN"), async (req, res, next) => {
  const data = parse(z.object({ billId: id, correctedPreviousReading: z.coerce.number().min(0), correctedCurrentReading: z.coerce.number().min(0) }), req.body, res);
  if (!data) return;
  try {
    const preview = await prepareReadingCorrection(prisma, data.billId, data.correctedPreviousReading, data.correctedCurrentReading);
    res.json({
      bill: preview.bill,
      originalPreviousReading: preview.originalPreviousReading,
      correctedPreviousReading: preview.correctedPreviousReading,
      originalCurrentReading: preview.originalCurrentReading,
      correctedCurrentReading: preview.correctedCurrentReading,
      readingDelta: preview.readingDelta,
      adjustmentAmount: preview.adjustmentAmount,
      affectsNextReading: Boolean(preview.nextReading),
      impactedBills: preview.impacts.map((impact) => ({
        billId: impact.bill.billId,
        billNumber: impact.bill.billNumber,
        billingCycleId: impact.bill.billingCycleId,
        previousConsumptionUnits: Number(impact.bill.consumptionUnits),
        correctedConsumptionUnits: impact.consumptionUnits,
        previousCurrentCharges: Number(impact.bill.totalCurrentCharges),
        correctedCurrentCharges: impact.totalCurrentCharges,
        adjustmentAmount: impact.adjustmentAmount,
      })),
    });
  } catch (error: any) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

billingRouter.post("/reading-corrections", requireRole("SYSTEM_ADMIN"), async (req, res, next) => {
  const data = parse(z.object({
    billId: id,
    correctedPreviousReading: z.coerce.number().min(0),
    correctedCurrentReading: z.coerce.number().min(0),
    reason: z.string().trim().min(3).max(2000),
  }), req.body, res);
  if (!data) return;
  try {
    const result = await prisma.$transaction(async (tx) => {
      const correction = await prepareReadingCorrection(tx, data.billId, data.correctedPreviousReading, data.correctedCurrentReading);
      const correctedAt = new Date();
      const beforeSnapshot = {
        readings: [
          { readingId: correction.bill.reading.readingId.toString(), previousReading: Number(correction.bill.reading.previousReading), currentReading: correction.originalCurrentReading },
          ...(correction.nextReading ? [{ readingId: correction.nextReading.readingId.toString(), previousReading: Number(correction.nextReading.previousReading), currentReading: Number(correction.nextReading.currentReading) }] : []),
        ],
        bills: correction.impacts.map((impact) => ({ billId: impact.bill.billId.toString(), billNumber: impact.bill.billNumber, consumptionUnits: Number(impact.bill.consumptionUnits), totalCurrentCharges: Number(impact.bill.totalCurrentCharges), totalAmountDue: Number(impact.bill.totalAmountDue), status: impact.bill.status })),
      };
      await tx.meterReading.update({
        where: { readingId: correction.bill.reading.readingId },
        data: { previousReading: data.correctedPreviousReading, currentReading: data.correctedCurrentReading, updatedAt: correctedAt },
      });
      if (correction.nextReading) {
        await tx.meterReading.update({
          where: { readingId: correction.nextReading.readingId },
          data: { previousReading: data.correctedCurrentReading, updatedAt: correctedAt },
        });
      }
      for (const impact of correction.impacts) {
        await tx.billItem.deleteMany({ where: { billId: impact.bill.billId } });
        await tx.bill.update({
          where: { billId: impact.bill.billId },
          data: {
            consumptionUnits: impact.consumptionUnits,
            consumptionCharge: impact.calculation.consumptionCharge,
            minimumChargeAdjustment: impact.calculation.minimumChargeAdjustment,
            standingCharge: impact.calculation.standingCharge,
            meterRent: impact.calculation.meterRent,
            fixedCharges: impact.calculation.fixedCharges,
            totalCurrentCharges: impact.totalCurrentCharges,
            totalAmountDue: impact.totalAmountDue,
            status: impact.status,
            notificationStatus: "NOT_SENT",
            revisionNumber: { increment: 1 },
            correctedAt,
            updatedAt: correctedAt,
            items: { create: impact.calculation.items },
          },
        });
        await tx.billingEvent.create({ data: {
          billingCycleId: impact.bill.billingCycleId,
          billId: impact.bill.billId,
          eventType: "READING_CORRECTED",
          previousStatus: impact.bill.status,
          newStatus: impact.status,
          details: data.reason,
          performedBy: uid(req),
          createdAt: correctedAt,
          metadata: { adjustmentAmount: impact.adjustmentAmount, correctedConsumptionUnits: impact.consumptionUnits },
        } });
      }
      const postedAdjustment = correction.impacts
        .filter((impact) => ["POSTED", "PARTIALLY_PAID", "PAID"].includes(impact.bill.status))
        .reduce((sum, impact) => sum + impact.adjustmentAmount, 0);
      if (postedAdjustment) {
        await tx.customerAccount.update({
          where: { accountId: correction.bill.accountId },
          data: { currentBalance: { increment: round(postedAdjustment) }, updatedAt: correctedAt },
        });
      }
      const afterSnapshot = {
        readings: [
          { readingId: correction.bill.reading.readingId.toString(), previousReading: data.correctedPreviousReading, currentReading: data.correctedCurrentReading },
          ...(correction.nextReading ? [{ readingId: correction.nextReading.readingId.toString(), previousReading: data.correctedCurrentReading, currentReading: Number(correction.nextReading.currentReading) }] : []),
        ],
        bills: correction.impacts.map((impact) => ({ billId: impact.bill.billId.toString(), billNumber: impact.bill.billNumber, consumptionUnits: impact.consumptionUnits, totalCurrentCharges: impact.totalCurrentCharges, totalAmountDue: impact.totalAmountDue, status: impact.status })),
      };
      const audit = await tx.readingCorrection.create({ data: {
        readingId: correction.bill.reading.readingId,
        billId: correction.bill.billId,
        sourceType: "BILL",
        sourceId: correction.bill.billId,
        originalPreviousReading: correction.originalPreviousReading,
        correctedPreviousReading: data.correctedPreviousReading,
        originalCurrentReading: correction.originalCurrentReading,
        correctedCurrentReading: data.correctedCurrentReading,
        adjustmentAmount: correction.adjustmentAmount,
        reason: data.reason,
        beforeSnapshot,
        afterSnapshot,
        correctedBy: uid(req)!,
        correctedAt,
      } });
      return {
        audit,
        adjustmentAmount: correction.adjustmentAmount,
        impactedBills: correction.impacts.map((impact) => ({ billId: impact.bill.billId, billingCycleId: impact.bill.billingCycleId, billNumber: impact.bill.billNumber })),
      };
    }, { maxWait: 10_000, timeout: 30_000 });
    res.status(201).json(result);
  } catch (error: any) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

billingRouter.get("/reading-corrections", requireRole("SYSTEM_ADMIN"), async (_req, res, next) => {
  try {
    res.json(await prisma.readingCorrection.findMany({
      include: { bill: { include: { account: { include: { customer: true } } } }, reading: { include: { meter: true } }, corrector: true },
      orderBy: { correctedAt: "desc" },
      take: 500,
    }));
  } catch (error) { next(error); }
});

billingRouter.patch("/bills/decision", requireRole("BILLING_SUPERVISOR", "FINANCE_MANAGER", "SYSTEM_ADMIN"), async (req, res, next) => {
  const data = parse(z.object({ billIds: z.array(id).min(1).max(10_000), decision: z.enum(["APPROVE", "REJECT", "RETURN"]), comments: z.string().trim().max(2000).optional().default("") }), req.body, res);
  if (!data) return;
  try {
    const bills = await prisma.bill.findMany({ where: { billId: { in: data.billIds } } });
    if (bills.length !== data.billIds.length) return res.status(404).json({ error: "One or more bills were not found" });
    if (bills.some((bill: any) => bill.status !== "PENDING_APPROVAL")) return res.status(409).json({ error: "Only pending bills can be decided" });
    if (!isSystemAdmin(req) && bills.some((bill: any) => bill.generatedBy === uid(req))) {
      await prisma.billingSecurityAlert.createMany({ data: bills.filter((value: any) => value.generatedBy === uid(req)).map((bill: any) => ({ billId: bill.billId, alertType: "SELF_APPROVAL", attemptedAction: data.decision, details: "Bill generator attempted to approve their own bill", attemptedBy: uid(req) })) });
      return res.status(403).json({ error: "Maker-checker control: a bill generator cannot approve their own bills" });
    }
    const status = data.decision === "APPROVE" ? "APPROVED" : data.decision === "RETURN" ? "RETURNED" : "REJECTED";
    const decidedAt = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.bill.updateMany({ where: { billId: { in: data.billIds }, status: "PENDING_APPROVAL" }, data: { status, approvedBy: uid(req), approvedAt: decidedAt, approvalComments: data.comments || null, updatedAt: decidedAt } });
      await tx.billingEvent.createMany({ data: bills.map((bill: any) => ({ billingCycleId: bill.billingCycleId, billId: bill.billId, eventType: `BILL_${status}`, previousStatus: bill.status, newStatus: status, details: data.comments || null, performedBy: uid(req), createdAt: decidedAt })) });
    });
    res.json({ updated: bills.length, status });
  } catch (error) { next(error); }
});

billingRouter.post("/cycles/:id/post", requireRole("FINANCE_MANAGER", "SYSTEM_ADMIN"), async (req, res, next) => {
  const cycleId = parse(id, req.params.id, res);
  const data = parse(z.object({ reason: z.string().trim().min(3).max(1000) }), req.body, res);
  if (!cycleId || !data) return;
  try {
    const cycle = await prisma.billingCycle.findUnique({
      where: { billingCycleId: cycleId },
      include: { bills: { select: { billId: true, accountId: true, status: true, postedAt: true, postedBy: true, events: { where: { eventType: "BILL_POSTED" }, select: { eventType: true }, take: 1 } } } },
    });
    if (!cycle) return res.status(404).json({ error: "Billing period not found" });
    const inconsistent = cycle.bills.filter((bill) => bill.status === "APPROVED" && hasPostingEvidence(bill));
    if (inconsistent.length) return res.status(409).json({ error: `${inconsistent.length} approved bill(s) already have posting evidence. Posting was blocked pending audit review.` });
    const approved = cycle.bills.filter(isEligibleApprovedBill);
    if (!approved.length) return res.status(409).json({ error: "No approved bills are ready for posting" });
    if (cycle.bills.some((bill) => ![...postedBillStatuses, "APPROVED", "CANCELLED"].includes(bill.status as any))) return res.status(409).json({ error: "Resolve all unapproved active bills before posting the period" });
    await ensureEarlierReadingsAreBilled(cycleId, Array.from(new Set(approved.map((bill: any) => bill.accountId))));
    const postedAt = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${cycleId})`;
      const lockedBills = await tx.bill.findMany({
        where: { billingCycleId: cycleId },
        select: { billId: true, accountId: true, status: true, postedAt: true, postedBy: true, events: { where: { eventType: "BILL_POSTED" }, select: { eventType: true }, take: 1 } },
      });
      const lockedInconsistent = lockedBills.filter((bill) => bill.status === "APPROVED" && hasPostingEvidence(bill));
      if (lockedInconsistent.length) throw Object.assign(new Error(`${lockedInconsistent.length} approved bill(s) already have posting evidence. Posting was blocked pending audit review.`), { status: 409 });
      const lockedApproved = lockedBills.filter(isEligibleApprovedBill);
      if (!lockedApproved.length) throw Object.assign(new Error("No approved bills are ready for posting"), { status: 409 });
      if (lockedBills.some((bill) => ![...postedBillStatuses, "APPROVED", "CANCELLED"].includes(bill.status as any))) {
        throw Object.assign(new Error("Resolve all unapproved active bills before posting the period"), { status: 409 });
      }
      await tx.$executeRaw`
        UPDATE aquaflow.customer_accounts AS account
        SET current_balance = account.current_balance + charges.total,
            updated_at = ${postedAt}
        FROM (
          SELECT account_id, SUM(total_current_charges) AS total
          FROM aquaflow.bills
          WHERE billing_cycle_id = ${cycleId}
            AND status = 'APPROVED'
            AND posted_at IS NULL
            AND posted_by IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM aquaflow.billing_events AS evidence
              WHERE evidence.bill_id = bills.bill_id AND evidence.event_type = 'BILL_POSTED'
            )
          GROUP BY account_id
        ) AS charges
        WHERE account.account_id = charges.account_id
      `;
      const updated = await tx.bill.updateMany({ where: { billingCycleId: cycleId, status: "APPROVED", postedAt: null, postedBy: null, events: { none: { eventType: "BILL_POSTED" } } }, data: { status: "POSTED", postedBy: uid(req), postedAt, updatedAt: postedAt } });
      if (updated.count !== lockedApproved.length) throw Object.assign(new Error("Some bills changed while posting. No balances were changed; refresh and try again."), { status: 409 });
      await tx.billingEvent.createMany({ data: lockedApproved.map((bill) => ({ billingCycleId: cycleId, billId: bill.billId, eventType: "BILL_POSTED", previousStatus: "APPROVED", newStatus: "POSTED", details: data.reason, performedBy: uid(req), createdAt: postedAt })) });
      await tx.billingCycle.update({ where: { billingCycleId: cycleId }, data: { status: "POSTED", postedBy: uid(req), postedAt, updatedAt: postedAt } });
      await tx.billingEvent.create({ data: { billingCycleId: cycleId, eventType: "PERIOD_POSTED", previousStatus: cycle.status, newStatus: "POSTED", details: `${lockedApproved.length} bill(s) posted. ${data.reason}`, performedBy: uid(req) } });
    }, { maxWait: 10_000, timeout: 120_000 });
    res.json({ posted: approved.length });
  } catch (error: any) {
    if (error.status) return res.status(error.status).json(httpErrorBody(error));
    next(error);
  }
});

billingRouter.post("/bills/post", requireRole("FINANCE_MANAGER", "SYSTEM_ADMIN"), async (req, res, next) => {
  const data = parse(z.object({
    billIds: z.array(id).min(1).max(500),
    reason: z.string().trim().min(3).max(1000),
  }), req.body, res);
  if (!data) return;
  try {
    const bills = await prisma.bill.findMany({
      where: { billId: { in: data.billIds } },
      select: { billId: true, accountId: true, billingCycleId: true, status: true, postedAt: true, postedBy: true, events: { where: { eventType: "BILL_POSTED" }, select: { eventType: true }, take: 1 } },
    });
    if (bills.length !== data.billIds.length) return res.status(404).json({ error: "One or more bills were not found" });
    if (bills.some((bill) => bill.status !== "APPROVED")) return res.status(409).json({ error: "Only approved bills can be posted" });
    if (bills.some(hasPostingEvidence)) return res.status(409).json({ error: "One or more approved bills already have posting evidence. Posting was blocked pending audit review." });
    const cycleIds = [...new Set(bills.map((bill) => bill.billingCycleId.toString()))];
    if (cycleIds.length !== 1) return res.status(409).json({ error: "Selected bills must belong to the same billing period" });
    const cycleId = bills[0].billingCycleId;
    const cycle = await prisma.billingCycle.findUnique({ where: { billingCycleId: cycleId }, select: { status: true } });
    if (!cycle) return res.status(404).json({ error: "Billing period not found" });
    await ensureEarlierReadingsAreBilled(cycleId, Array.from(new Set(bills.map((bill) => bill.accountId))));
    const postedAt = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${cycleId})`;
      const lockedBills = await tx.bill.findMany({
        where: { billId: { in: data.billIds } },
        select: { billId: true, accountId: true, billingCycleId: true, status: true, postedAt: true, postedBy: true, events: { where: { eventType: "BILL_POSTED" }, select: { eventType: true }, take: 1 } },
      });
      if (lockedBills.length !== data.billIds.length || lockedBills.some((bill) => bill.status !== "APPROVED")) {
        throw Object.assign(new Error("Some bills changed before posting. No balances were changed; refresh and try again."), { status: 409 });
      }
      if (lockedBills.some(hasPostingEvidence)) {
        throw Object.assign(new Error("One or more approved bills already have posting evidence. Posting was blocked pending audit review."), { status: 409 });
      }
      await tx.$executeRaw(Prisma.sql`
        UPDATE aquaflow.customer_accounts AS account
        SET current_balance = account.current_balance + charges.total,
            updated_at = ${postedAt}
        FROM (
          SELECT account_id, SUM(total_current_charges) AS total
          FROM aquaflow.bills
          WHERE bill_id IN (${Prisma.join(data.billIds)})
            AND status = 'APPROVED'
            AND posted_at IS NULL
            AND posted_by IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM aquaflow.billing_events AS evidence
              WHERE evidence.bill_id = bills.bill_id AND evidence.event_type = 'BILL_POSTED'
            )
          GROUP BY account_id
        ) AS charges
        WHERE account.account_id = charges.account_id
      `);
      const updated = await tx.bill.updateMany({
        where: { billId: { in: data.billIds }, status: "APPROVED", postedAt: null, postedBy: null, events: { none: { eventType: "BILL_POSTED" } } },
        data: { status: "POSTED", postedBy: uid(req), postedAt, updatedAt: postedAt },
      });
      if (updated.count !== data.billIds.length) throw Object.assign(new Error("Some bills changed before posting. Refresh and try again."), { status: 409 });
      await tx.billingEvent.createMany({
        data: lockedBills.map((bill) => ({ billingCycleId: bill.billingCycleId, billId: bill.billId, eventType: "BILL_POSTED", previousStatus: "APPROVED", newStatus: "POSTED", details: data.reason, performedBy: uid(req), createdAt: postedAt })),
      });
      const remaining = await tx.bill.findMany({ where: { billingCycleId: cycleId }, select: { status: true } });
      const completionStatus = billingCompletionStatus(remaining);
      await tx.billingCycle.update({
        where: { billingCycleId: cycleId },
        data: { status: completionStatus === "POSTED" ? "POSTED" : "PROCESSING", ...(completionStatus === "POSTED" ? { postedBy: uid(req), postedAt } : {}), updatedAt: postedAt },
      });
    }, { maxWait: 10_000, timeout: 30_000 });
    res.json({ posted: bills.length, billingCycleId: cycleId });
  } catch (error: any) {
    if (error.status) return res.status(error.status).json(httpErrorBody(error));
    next(error);
  }
});

billingRouter.post("/notifications", requireRole("SYSTEM_ADMIN", "BILLING_OFFICER", "BILLING_SUPERVISOR"), async (req, res, next) => {
  const data = parse(z.object({ billingCycleId: id, channels: z.array(z.enum(["SMS", "APP"])).min(1), billIds: z.array(id).optional(), resend: z.boolean().default(false) }), req.body, res);
  if (!data) return;
  try {
    const billingCycle = await prisma.billingCycle.findUnique({
      where: { billingCycleId: data.billingCycleId },
      include: { readingCycles: true },
    });
    if (!billingCycle) return res.status(404).json({ error: "Billing period was not found" });
    const readingCycle = billingCycle.readingCycles[0];
    if (!readingCycle) return res.status(409).json({ error: "This billing period has no linked reading cycle" });
    if (readingCycle.status !== "CLOSED") return res.status(409).json({ error: "Close the linked reading cycle before sending bill notifications" });

    // BILL_ISSUED is a final bill/payment-demand notification. Reading data is
    // included in the message, but approval alone does not make the charge part
    // of the customer ledger; only posted bills may be queued.
    const bills = await prisma.bill.findMany({ where: { billingCycleId: data.billingCycleId, status: { in: [...postedBillStatuses] }, readingId: { not: null }, ...(data.billIds ? { billId: { in: data.billIds } } : {}) }, include: { account: { include: { customer: true } }, billingCycle: { include: { billingPeriodGroup: true } }, reading: true } });
    if (data.billIds && bills.length !== new Set(data.billIds.map(String)).size) {
      return res.status(409).json({ error: "Final bill notifications can only be sent after every selected bill is posted" });
    }
    const settings = await prisma.systemSetting.findUnique({
      where: { settingId: 1n },
      select: { reconnectionFee: true },
    });
    const requestedBy = uid(req);
    const existingNotifications = bills.length ? await prisma.notification.findMany({
      where: {
        billId: { in: bills.map((bill) => bill.billId) },
        notificationType: "BILL_ISSUED",
        deliveryStatus: { in: ["QUEUED", "SENT", "DELIVERED"] },
      },
      select: { billId: true, channel: true },
    }) : [];
    const existingNotificationKeys = new Set(
      existingNotifications.map((notification) => `${notification.billId}:${notification.channel}`),
    );
    const notificationRows: Prisma.NotificationCreateManyInput[] = [];
    const billNotificationRows: Prisma.BillNotificationCreateManyInput[] = [];
    const billingEventRows: Prisma.BillingEventCreateManyInput[] = [];
    const queuedBillIds = new Set<bigint>();
    const updatedAt = new Date();

    for (const bill of bills) {
      const name = customerName(bill.account.customer);
      const accountNumber = customerFacingAccountNumber(bill.account.accountNumber);
      const previousReading = bill.reading ? Number(bill.reading.previousReading) : null;
      const currentReading = bill.reading ? Number(bill.reading.currentReading) : null;
      const amountPaid = Number(bill.paidAmount);
      // Preserve account credits in the customer-facing balance. The persisted
      // amount due is floored at zero for collection controls, but the bill SMS
      // must still show the true balance carried forward (for example, -300).
      const totalAmount = round(
        Number(bill.previousBalance) +
        Number(bill.totalCurrentCharges) +
        Number(bill.penalties) -
        amountPaid,
      );
      const expiresAt = new Date(Date.now() + 30 * 86_400_000);
      const paymentToken = createPaymentLinkToken({
        accountId: bill.accountId.toString(),
        expiresAt: expiresAt.toISOString(),
      });
      const paymentUrl = `${publicAppUrl()}/pay/${paymentToken}`;
      const billingGroupName = bill.billingCycle.billingPeriodGroup.groupName;
      const dueDate = bill.billingCycle?.dueDate ?? bill.dueDate;
      const message = `Dear ${name} A/C ${accountNumber} your bill for ${billingGroupName}. Prev Read ${smsReading(previousReading)} Curr Read ${smsReading(currentReading)} Consumption ${smsReading(Number(bill.consumptionUnits))} Arrears KSh ${smsNumber(Number(bill.previousBalance))} Amount Paid KSh ${smsNumber(amountPaid)} Current Bill KSh ${smsNumber(Number(bill.totalCurrentCharges))} Total Amount KSh ${smsNumber(totalAmount)}. Due date is ${smsDate(dueDate)}. Reconnection Fee is KSh ${smsNumber(Number(settings?.reconnectionFee ?? 1155), 0)}. Bills payable through PayBill No 823496 using ${accountNumber} as the account number. WE MAKE IT SAFE BECAUSE WATER IS LIFE. THANK YOU.\n\nPay now: ${paymentUrl}`;
      for (const channel of data.channels) {
        if (channel === "SMS" && bill.account.customer.smsOptOut) continue;
        const deliveryChannel = channel === "APP" ? "PUSH" : "SMS";
        if (!data.resend && existingNotificationKeys.has(`${bill.billId}:${deliveryChannel}`)) continue;
        const recipient = channel === "SMS" ? bill.account.customer.phoneNumber : bill.account.customer.customerNumber;
        if (!recipient) continue;
        notificationRows.push({
          customerId: bill.account.customerId,
          accountId: bill.accountId,
          billId: bill.billId,
          notificationType: "BILL_ISSUED",
          channel: deliveryChannel,
          recipient,
          subject: `Water bill - ${billingCycleLabel(bill.billingCycle)}`,
          messageBody: message,
          requestedBy,
          metadata: { source: "BILLING", billingCycleId: bill.billingCycleId.toString(), requestedChannel: channel, resend: data.resend },
        });
        billNotificationRows.push({ billId: bill.billId, channel, recipient, message, status: "QUEUED", sentBy: requestedBy });
        queuedBillIds.add(bill.billId);
      }
      if (queuedBillIds.has(bill.billId)) {
        billingEventRows.push({
          billingCycleId: bill.billingCycleId,
          billId: bill.billId,
          eventType: data.resend ? "NOTIFICATION_REQUEUED" : "NOTIFICATION_QUEUED",
          details: data.channels.join(", "),
          performedBy: requestedBy,
          createdAt: updatedAt,
        });
      }

      // console.log(billNotificationRows, notificationRows, billingEventRows);
    }

    const notificationIds: bigint[] = [];
    await prisma.$transaction(async (tx) => {
      for (const batch of batchesOf(notificationRows, 500)) {
        const created = await tx.notification.createManyAndReturn({
          data: batch,
          select: { notificationId: true },
        });
        notificationIds.push(...created.map((notification) => notification.notificationId));
      }
      for (const batch of batchesOf(billNotificationRows, 500)) {
        await tx.billNotification.createMany({ data: batch });
      }
      if (queuedBillIds.size) {
        await tx.bill.updateMany({
          where: { billId: { in: [...queuedBillIds] } },
          data: { notificationStatus: "QUEUED", updatedAt },
        });
      }
      for (const batch of batchesOf(billingEventRows, 500)) {
        await tx.billingEvent.createMany({ data: batch });
      }
    }, { maxWait: 10_000, timeout: 120_000 });
    res.json({ bills: queuedBillIds.size, notifications: notificationRows.length, notificationIds });
  } catch (error) { next(error); }
});

billingRouter.patch("/notifications/clear", requireRole("SYSTEM_ADMIN", "BILLING_OFFICER", "BILLING_SUPERVISOR"), async (req, res, next) => {
  const data = parse(z.object({
    billIds: z.array(id).min(1).max(2_000),
    reason: z.string().trim().min(3).max(500).default("Meter replacement bill notification marked as not required"),
  }), req.body, res);
  if (!data) return;
  try {
    const billIds = [...new Set(data.billIds.map(String))].map(BigInt);
    const bills = await prisma.bill.findMany({
      where: { billId: { in: billIds } },
      select: {
        billId: true,
        billingCycleId: true,
        notificationStatus: true,
        billingCycle: { select: { cycleType: true } },
      },
    });
    if (bills.length !== billIds.length) {
      return res.status(404).json({ error: "One or more selected bills were not found" });
    }
    if (bills.some((bill) => bill.billingCycle.cycleType !== "METER_REPLACEMENT")) {
      return res.status(409).json({ error: "Only meter replacement bill notifications can be cleared" });
    }
    const clearableBills = bills.filter((bill) => bill.notificationStatus !== "SENT");
    const skippedAlreadySent = bills.length - clearableBills.length;
    if (!clearableBills.length) {
      return res.status(409).json({ error: "A notification that has already been sent cannot be cleared" });
    }
    const clearableBillIds = clearableBills.map((bill) => bill.billId);
    const historicalDeliveriesPreserved = await prisma.notification.count({
      where: {
        billId: { in: clearableBillIds },
        notificationType: "BILL_ISSUED",
        deliveryStatus: { in: ["SENT", "DELIVERED"] },
      },
    });

    const clearedAt = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.notification.updateMany({
        where: {
          billId: { in: clearableBillIds },
          notificationType: "BILL_ISSUED",
          deliveryStatus: { in: ["QUEUED", "FAILED"] },
        },
        data: {
          deliveryStatus: "CANCELLED",
          failureReason: data.reason,
          updatedAt: clearedAt,
        },
      });
      await tx.billNotification.updateMany({
        where: { billId: { in: clearableBillIds }, status: { in: ["QUEUED", "FAILED"] } },
        data: { status: "CANCELLED" },
      });
      await tx.bill.updateMany({
        where: { billId: { in: clearableBillIds } },
        data: { notificationStatus: "NOT_REQUIRED", updatedAt: clearedAt },
      });
      await tx.billingEvent.createMany({
        data: clearableBills.map((bill) => ({
          billingCycleId: bill.billingCycleId,
          billId: bill.billId,
          eventType: "NOTIFICATION_NOT_REQUIRED",
          previousStatus: bill.notificationStatus,
          newStatus: "NOT_REQUIRED",
          details: data.reason,
          performedBy: uid(req),
          createdAt: clearedAt,
        })),
      });
    }, { maxWait: 10_000, timeout: 30_000 });
    res.json({
      cleared: clearableBills.length,
      clearedBillIds: clearableBillIds.map(String),
      skippedAlreadySent,
      historicalDeliveriesPreserved,
    });
  } catch (error) { next(error); }
});

billingRouter.get("/statements/:accountId", requireScopedPermission(SCOPED_STAFF_ROLES, ["CUSTOMER_STATEMENT_VIEW"]), async (req, res, next) => {
  const accountId = parse(id, req.params.accountId, res); if (!accountId) return;
  try {
    const account = await prisma.customerAccount.findUnique({
      where: { accountId },
      include: {
        customer: true,
        category: true,
        route: { include: { zone: true } },
        property: { include: { zone: true, route: true, serviceArea: true } },
        meterAssignments: {
          where: { assignmentStatus: "ACTIVE" },
          include: { meter: true },
          orderBy: { assignmentDate: "desc" },
          take: 1,
        },
      },
    });
    if (!account) return res.status(404).json({ error: "Account not found" });
    const fromText = String(req.query.from ?? "");
    const toText = String(req.query.to ?? "");
    const from = fromText ? day(fromText) : new Date("2000-01-01T00:00:00.000Z");
    // Blank date filters mean the complete account history. This also keeps a
    // newly posted, future-dated period visible immediately after posting.
    const to = toText ? new Date(`${toText}T23:59:59.999Z`) : new Date("9999-12-31T23:59:59.999Z");
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      return res.status(400).json({ error: "Statement dates must be valid dates." });
    }
    if (from > to) {
      return res.status(400).json({ error: "Statement start date cannot be after the end date." });
    }
    const [bills, payments, otherServicePayments, priorBills, priorPayments, latestBill, settings,
      disconnectionPostings, priorDisconnectionPostings, meterReplacements, accountAdjustments,
      priorAccountAdjustments, newConnectionApplications, manualInvoices, priorManualInvoices] = await Promise.all([
      prisma.bill.findMany({
        where: { accountId, status: { in: ["POSTED", "PARTIALLY_PAID", "PAID"] }, postedAt: { gte: from, lte: to } },
        include: { billingCycle: { include: { billingPeriodGroup: true } }, tariff: true, reading: true },
        orderBy: { postedAt: "asc" },
      }),
      prisma.payment.findMany({
        where: {
          accountId, paymentStatus: "POSTED",
          paymentType: { notIn: ["RECONNECTION_FEE", "NEW_CONNECTION_FEE"] },
          paymentDate: { gte: from, lte: to },
        },
        include: {
          channel: true,
          allocations: {
            where: { status: "ACTIVE" },
            include: {
              bill: {
                include: {
                  billingCycle: { include: { billingPeriodGroup: true } },
                },
              },
            },
          },
        },
        orderBy: { paymentDate: "asc" },
      }),
      prisma.payment.findMany({
        where: {
          accountId,
          paymentType: { in: ["RECONNECTION_FEE", "NEW_CONNECTION_FEE"] },
          paymentDate: { gte: from, lte: to },
        },
        include: { receipt: true },
        orderBy: { paymentDate: "asc" },
      }),
      prisma.bill.aggregate({ where: { accountId, status: { in: ["POSTED", "PARTIALLY_PAID", "PAID"] }, postedAt: { lt: from } }, _sum: { totalCurrentCharges: true } }),
      prisma.payment.aggregate({
        where: {
          accountId, paymentStatus: "POSTED",
          paymentType: { notIn: ["RECONNECTION_FEE", "NEW_CONNECTION_FEE"] },
          paymentDate: { lt: from },
        },
        _sum: { amount: true },
      }),
      prisma.bill.findFirst({
        where: { accountId, status: { in: ["POSTED", "PARTIALLY_PAID", "PAID"] }, postedAt: { not: null } },
        include: { tariff: true },
        orderBy: { postedAt: "desc" },
      }),
      prisma.systemSetting.findFirst(),
      prisma.$queryRaw<any[]>`
        SELECT dp.*,wo.work_order_number,m.meter_number
        FROM aquaflow.disconnection_postings dp
        JOIN aquaflow.work_orders wo ON wo.work_order_id=dp.work_order_id
        JOIN aquaflow.meters m ON m.meter_id=dp.meter_id
        WHERE dp.account_id=${accountId} AND dp.posted_at>=${from} AND dp.posted_at<=${to}
        ORDER BY dp.posted_at`,
      prisma.$queryRaw<any[]>`
        SELECT COALESCE(SUM(disconnection_fee + fine_amount),0) AS total
        FROM aquaflow.disconnection_postings
        WHERE account_id=${accountId} AND posted_at<${from}`,
      prisma.$queryRaw<any[]>`
        SELECT mr.replacement_id,mr.replacement_date,mr.old_final_reading,
          mr.new_opening_reading,mr.replacement_reason,
          old_meter.meter_number AS old_meter_number,
          new_meter.meter_number AS new_meter_number,
          final_reading.previous_reading,
          final_reading.reading_id,
          final_reading.consumption AS final_consumption,
          correction_bill.bill_id AS correction_bill_id,
          wo.work_order_number
        FROM aquaflow.meter_replacements mr
        JOIN aquaflow.meters old_meter ON old_meter.meter_id=mr.old_meter_id
        JOIN aquaflow.meters new_meter ON new_meter.meter_id=mr.new_meter_id
        LEFT JOIN aquaflow.meter_readings final_reading
          ON final_reading.sync_id='METER_REPLACEMENT:' || mr.replacement_id::text
        LEFT JOIN LATERAL (
          SELECT b.bill_id
          FROM aquaflow.bills b
          LEFT JOIN aquaflow.reading_cycles rc ON rc.billing_cycle_id=b.billing_cycle_id
          WHERE b.account_id=mr.account_id
            AND b.status IN ('APPROVED','POSTED','PARTIALLY_PAID','PAID')
            AND (b.reading_id=final_reading.reading_id OR rc.reading_cycle_id=final_reading.reading_cycle_id)
          ORDER BY CASE WHEN b.reading_id=final_reading.reading_id THEN 0 ELSE 1 END,b.bill_id
          LIMIT 1
        ) correction_bill ON TRUE
        LEFT JOIN aquaflow.work_orders wo ON wo.work_order_id=mr.work_order_id
        WHERE mr.account_id=${accountId} AND mr.request_status='APPROVED'
          AND mr.replacement_date>=${from} AND mr.replacement_date<=${to}
        ORDER BY mr.replacement_date,mr.replacement_id`,
      prisma.accountAdjustment.findMany({
        where: { accountId, status: "APPROVED", approvedAt: { gte: from, lte: to } },
        orderBy: { approvedAt: "asc" },
      }),
      prisma.accountAdjustment.findMany({
        where: { accountId, status: "APPROVED", approvedAt: { lt: from } },
        select: { adjustmentType: true, amount: true },
      }),
      prisma.newConnectionApplication.findMany({
        where: { accountId, createdAt: { gte: from, lte: to } },
        select: {
          connectionApplicationId: true,
          applicationNumber: true,
          connectionFee: true,
          quotationTotal: true,
          amountPaid: true,
          paymentReference: true,
          createdAt: true,
        },
        orderBy: { createdAt: "asc" },
      }),
      prisma.manualInvoice.findMany({
        where: { accountId, status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID"] }, issuedAt: { gte: from, lte: to } },
        orderBy: { issuedAt: "asc" },
      }),
      prisma.manualInvoice.aggregate({
        where: { accountId, status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID"] }, issuedAt: { lt: from } },
        _sum: { totalAmount: true },
      }),
    ]);
    const postedNewConnectionReferences = new Set(
      otherServicePayments
        .filter((payment: any) => payment.paymentType === "NEW_CONNECTION_FEE")
        .flatMap((payment: any) => [payment.customerReference, payment.transactionReference])
        .filter(Boolean)
        .map(String),
    );
    const entries = [
      ...bills.map((bill: any) => ({
        id: `B${bill.billId}`,
        sourceType: "BILL",
        sourceId: bill.billId,
        billId: bill.billId,
        hasReading: Boolean(bill.readingId),
        date: bill.postedAt!,
        particulars: "Water bill",
        reference: bill.billNumber,
        period: billingPeriodGroupLabel(bill.billingCycle),
        details: bill.reading
          ? `Prev: ${Number(bill.reading.previousReading)} - Curr: ${Number(bill.reading.currentReading)} - Units billed: ${Number(bill.consumptionUnits)}${Number(bill.consumptionUnits) !== Number(bill.reading.consumption) ? " (includes meter replacement final consumption)" : ""} (${String(bill.reading.readingType).replace(/_/g, " ")}) - Due: ${(bill.billingCycle?.dueDate ?? bill.dueDate).toISOString().slice(0, 10)}`
          : `Units: ${Number(bill.consumptionUnits)} - Due: ${(bill.billingCycle?.dueDate ?? bill.dueDate).toISOString().slice(0, 10)}`,
        description: `Water bill ${bill.billNumber}`,
        debit: Number(bill.totalCurrentCharges),
        credit: 0,
      })),
      ...payments.map((payment: any) => ({
        id: `P${payment.paymentId}`,
        date: payment.paymentDate,
        particulars: "Payment",
        reference: payment.transactionReference,
        period: allocatedBillingPeriodGroupLabel(payment.allocations),
        details: [payment.channel.channelName, payment.remarks].filter(Boolean).join(" - "),
        description: `Payment ${payment.transactionReference}`,
        debit: 0,
        credit: Number(payment.amount),
      })),
      ...otherServicePayments
        .filter((payment: any) => payment.paymentStatus === "POSTED")
        .flatMap((payment: any) => {
          const isReconnection = payment.paymentType === "RECONNECTION_FEE";
          const service = isReconnection ? "Reconnection fee" : "New connection fee";
          const receipt = payment.receipt?.receiptNumber ?? payment.transactionReference;
          const amount = Number(payment.amount);
          const common = {
            date: payment.paymentDate,
            period: "-",
          };
          return [{
            ...common,
            id: `S${payment.paymentId}-CHARGE`,
            particulars: service,
            reference: payment.customerReference || payment.transactionReference,
            details: `${service} settled under receipt ${receipt}`,
            description: `${service} charge`,
            debit: amount,
            credit: 0,
          }, {
            ...common,
            id: `S${payment.paymentId}-PAYMENT`,
            particulars: `${service} payment`,
            reference: receipt,
            details: `Transaction ${payment.transactionReference}`,
            description: `${service} payment ${receipt}`,
            debit: 0,
            credit: amount,
          }];
        }),
      ...newConnectionApplications
        .filter((application) => !postedNewConnectionReferences.has(application.applicationNumber))
        .flatMap((application) => {
          const charge = Number(application.quotationTotal) > 0
            ? Number(application.quotationTotal)
            : Number(application.connectionFee);
          const paid = Number(application.amountPaid);
          const common = {
            date: application.createdAt,
            period: "-",
            reference: application.applicationNumber,
          };
          const rows = [{
            ...common,
            id: `NC${application.connectionApplicationId}-CHARGE`,
            particulars: "New connection fee",
            details: `New connection charge for ${application.applicationNumber}`,
            description: `New connection fee ${application.applicationNumber}`,
            debit: charge,
            credit: 0,
          }];
          if (paid > 0) rows.push({
            ...common,
            id: `NC${application.connectionApplicationId}-PAYMENT`,
            particulars: "New connection payment",
            details: application.paymentReference
              ? `Payment reference ${application.paymentReference}`
              : `Payment recorded for ${application.applicationNumber}`,
            description: `New connection payment ${application.applicationNumber}`,
            debit: 0,
            credit: paid,
          });
          return rows;
        }),
      ...disconnectionPostings.flatMap((posting: any) => {
        const readingDetails = `Meter ${posting.meter_number} - Prev: ${Number(posting.previous_reading)} - Curr: ${Number(posting.current_reading)} - Units: ${Number(posting.current_reading) - Number(posting.previous_reading)}`;
        const rows: any[] = [{
          id: `D${posting.disconnection_posting_id}`,
          sourceType: "DISCONNECTION",
          sourceId: posting.disconnection_posting_id,
          readingId: posting.reading_id,
          hasReading: true,
          date: posting.posted_at,
          particulars: "Disconnection reading charge",
          reference: posting.work_order_number,
          period: "-",
          details: `${readingDetails}${posting.fee_overridden ? ` - Amount override: ${posting.fee_override_reason}` : ""}`,
          description: `Final disconnection reading charge ${posting.work_order_number}`,
          debit: Number(posting.disconnection_fee),
          credit: 0,
        }];
        if (Number(posting.fine_amount) > 0) rows.push({
          id: `F${posting.disconnection_posting_id}`,
          date: posting.posted_at,
          particulars: "Disconnection fine",
          reference: posting.work_order_number,
          period: "-",
          details: posting.fine_reason || "Fine applied during disconnection",
          description: `Disconnection fine ${posting.work_order_number}`,
          debit: Number(posting.fine_amount),
          credit: 0,
        });
        return rows;
      }),
      ...meterReplacements.map((replacement: any) => ({
        id: `MR${replacement.replacement_id}`,
        sourceType: "METER_REPLACEMENT",
        sourceId: replacement.replacement_id,
        readingId: replacement.reading_id,
        billId: replacement.correction_bill_id,
        hasReading: Boolean(replacement.reading_id),
        date: replacement.replacement_date,
        particulars: "Meter replacement",
        reference: replacement.work_order_number ?? `REP-${replacement.replacement_id}`,
        period: "-",
        details: `Old meter ${replacement.old_meter_number} - Prev: ${Number(replacement.previous_reading)} - Final: ${Number(replacement.old_final_reading)} → New meter ${replacement.new_meter_number} - Opening: ${Number(replacement.new_opening_reading)} - ${Number(replacement.final_consumption ?? 0)} units carried to the next bill`,
        description: `Meter replacement REP-${replacement.replacement_id}`,
        debit: 0,
        credit: 0,
      })),
      ...accountAdjustments.map((adjustment: any) => ({
        id: `A${adjustment.accountAdjustmentId}`,
        date: adjustment.approvedAt,
        particulars: adjustment.adjustmentType === "DEBIT" ? "Account debit adjustment" : "Account credit adjustment",
        reference: adjustment.adjustmentNumber,
        period: "-",
        details: adjustment.reason,
        description: `${adjustment.adjustmentType === "DEBIT" ? "Debit" : "Credit"} adjustment ${adjustment.adjustmentNumber}`,
        debit: adjustment.adjustmentType === "DEBIT" ? Number(adjustment.amount) : 0,
        credit: adjustment.adjustmentType === "CREDIT" ? Number(adjustment.amount) : 0,
      })),
      ...manualInvoices.map((invoice: any) => ({
        id: `I${invoice.invoiceId}`,
        sourceType: "MANUAL_INVOICE",
        sourceId: invoice.invoiceId,
        date: invoice.issuedAt,
        particulars: "Invoice",
        reference: invoice.invoiceNumber,
        period: "-",
        details: invoice.notes || `Customer invoice due ${invoice.dueDate.toISOString().slice(0, 10)}`,
        description: `Invoice ${invoice.invoiceNumber}`,
        debit: Number(invoice.totalAmount),
        credit: 0,
      })),
    ].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    const priorAccountAdjustmentTotal = priorAccountAdjustments.reduce(
      (total, adjustment) => total + (adjustment.adjustmentType === "DEBIT" ? Number(adjustment.amount) : -Number(adjustment.amount)),
      0,
    );
    const openingBalance = round(Number(account.openingBalance) + Number(priorBills._sum.totalCurrentCharges ?? 0)
      + Number(priorDisconnectionPostings[0]?.total ?? 0) + priorAccountAdjustmentTotal + Number(priorManualInvoices._sum.totalAmount ?? 0)
      - Number(priorPayments._sum.amount ?? 0));
    let balance = openingBalance;
    const statement = entries.map((entry) => { balance = round(balance + entry.debit - entry.credit); return { ...entry, balance }; });
    const totalDebits = round(entries.reduce((sum, entry) => sum + entry.debit, 0));
    const totalCredits = round(entries.reduce((sum, entry) => sum + entry.credit, 0));
    const servicePayments = otherServicePayments.map((payment: any) => ({
      type: payment.paymentType,
      label: payment.paymentType === "RECONNECTION_FEE" ? "Reconnection fee" : "New Connection payment",
      reference: payment.customerReference || payment.transactionReference,
      receiptNumber: payment.receipt?.receiptNumber ?? null,
      transactionReference: payment.transactionReference,
      date: payment.paymentDate,
      amount: Number(payment.amount),
      paymentStatus: payment.paymentStatus,
    }));
    res.json({
      utility: {
        name: settings?.utilityName ?? "Samdamte Water Utility Management",
        code: settings?.utilityCode ?? "SAMDAMTE",
        email: settings?.emailAddress ?? null,
        phone: settings?.phoneNumber ?? null,
        secondaryPhone: settings?.secondaryPhoneNumber ?? null,
        postalAddress: settings?.postalAddress ?? null,
        postalCode: settings?.postalCode ?? null,
        physicalAddress: settings?.physicalAddress ?? null,
        currencyCode: settings?.currencyCode ?? "KES",
      },
      account: {
        accountId: account.accountId,
        accountNumber: account.accountNumber,
        customerName: customerName(account.customer),
        phone: account.customer.phoneNumber,
        email: account.customer.emailAddress,
        status: account.accountStatus,
        category: account.category.categoryName,
        region: account.property?.serviceArea?.areaName ?? account.property?.zone?.zoneName ?? account.route?.zone.zoneName ?? null,
        zone: account.property?.zone?.zoneName ?? account.route?.zone.zoneName ?? null,
        route: account.route?.routeName ?? account.property?.route?.routeName ?? null,
        meterNumber: account.meterAssignments[0]?.meter.meterNumber ?? null,
        tariff: latestBill?.tariff.tariffName ?? account.category.categoryName,
        address: account.property?.physicalAddress ?? null,
      },
      period: { from: fromText || null, to: toText || null },
      openingBalance,
      totalDebits,
      totalCredits,
      netMovement: round(totalDebits - totalCredits),
      closingBalance: balance,
      currentBalance: Number(account.currentBalance),
      entries: statement,
      otherServicePayments: servicePayments,
      otherServicePaymentsSubtotal: round(servicePayments.reduce((sum: number, payment: any) => sum + payment.amount, 0)),
    });
  } catch (error) { next(error); }
});

const accountAdjustmentSelect = {
  accountAdjustmentId: true,
  adjustmentNumber: true,
  accountId: true,
  adjustmentType: true,
  amount: true,
  reason: true,
  status: true,
  requestedBy: true,
  approvedBy: true,
  adjustmentDate: true,
  supportingFileName: true,
  decisionComments: true,
  approvedAt: true,
  createdAt: true,
  updatedAt: true,
  account: { include: { customer: true, category: true } },
  requester: true,
  approver: true,
} satisfies Prisma.AccountAdjustmentSelect;

billingRouter.get("/account-adjustments", async (req, res, next) => {
  try {
    const status = String(req.query.status ?? "").trim().toUpperCase();
    const search = String(req.query.search ?? "").trim();
    const accountId = req.query.accountId ? BigInt(String(req.query.accountId)) : undefined;
    const adjustments = await prisma.accountAdjustment.findMany({
      where: {
        ...(status ? { status } : {}),
        ...(accountId ? { accountId } : {}),
        ...(search ? {
          OR: [
            { adjustmentNumber: { contains: search, mode: "insensitive" as const } },
            { account: { accountNumber: { contains: search, mode: "insensitive" as const } } },
            { account: { customer: { firstName: { contains: search, mode: "insensitive" as const } } } },
            { account: { customer: { lastName: { contains: search, mode: "insensitive" as const } } } },
            { account: { customer: { organizationName: { contains: search, mode: "insensitive" as const } } } },
          ],
        } : {}),
      },
      select: accountAdjustmentSelect,
      orderBy: { createdAt: "desc" },
      take: 2_000,
    });
    res.json(adjustments);
  } catch (error) { next(error); }
});

billingRouter.post(
  "/account-adjustments",
  requireRole("SYSTEM_ADMIN", "BILLING_OFFICER", "BILLING_SUPERVISOR", "FINANCE_MANAGER"),
  async (req, res, next) => {
    const data = parse(z.object({
      accountId: id,
      adjustmentType: z.enum(["DEBIT", "CREDIT"]),
      amount: money,
      reason: z.string().trim().min(5).max(2000),
      supportingFileName: z.string().trim().max(255).optional(),
      supportingContent: z.string().max(6_000_000).optional(),
    }), req.body, res);
    if (!data) return;
    try {
      const account = await prisma.customerAccount.findUnique({ where: { accountId: data.accountId } });
      if (!account) return res.status(404).json({ error: "Customer account not found" });
      if (account.accountStatus === "CLOSED") {
        return res.status(409).json({ error: "A closed customer account cannot be adjusted" });
      }
      const adjustmentNumber = `AADJ-${Date.now()}-${String(data.accountId).slice(-5)}`;
      const adjustment = await prisma.accountAdjustment.create({
        data: { ...data, adjustmentNumber, requestedBy: uid(req)!, status: "PENDING" },
        select: accountAdjustmentSelect,
      });
      res.status(201).json(adjustment);
    } catch (error) { next(error); }
  },
);

billingRouter.patch(
  "/account-adjustments/decision",
  requireRole("BILLING_SUPERVISOR", "FINANCE_MANAGER", "SYSTEM_ADMIN"),
  async (req, res, next) => {
    const data = parse(z.object({
      adjustmentIds: z.array(id).min(1).max(500),
      decision: z.enum(["APPROVE", "REJECT", "RETURN"]),
      comments: z.string().trim().min(3).max(2000),
    }), req.body, res);
    if (!data) return;
    const actorId = uid(req)!;
    try {
      const selected = await prisma.accountAdjustment.findMany({
        where: { accountAdjustmentId: { in: data.adjustmentIds } },
        select: { accountAdjustmentId: true, requestedBy: true, status: true },
      });
      if (selected.length !== data.adjustmentIds.length) {
        return res.status(404).json({ error: "One or more account adjustment requests were not found" });
      }
      if (selected.some((adjustment) => adjustment.status !== "PENDING")) {
        return res.status(409).json({ error: "Only pending account adjustment requests can be decided" });
      }
      if (!isSystemAdmin(req) && selected.some((adjustment) => adjustment.requestedBy === actorId)) {
        return res.status(403).json({
          error: "Maker-checker control: a requester cannot decide their own account adjustment. No selected requests were changed.",
        });
      }

      const nextStatus = data.decision === "APPROVE" ? "APPROVED" : data.decision === "RETURN" ? "RETURNED" : "REJECTED";
      await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{
          account_adjustment_id: bigint;
          account_id: bigint;
          adjustment_type: string;
          amount: Prisma.Decimal;
          status: string;
        }>>(Prisma.sql`
          SELECT account_adjustment_id, account_id, adjustment_type, amount, status
          FROM aquaflow.account_adjustments
          WHERE account_adjustment_id IN (${Prisma.join(data.adjustmentIds)})
          FOR UPDATE
        `);
        if (locked.length !== data.adjustmentIds.length || locked.some((adjustment) => adjustment.status !== "PENDING")) {
          const conflict = new Error("One or more account adjustments changed while you were reviewing them. Refresh and try again.");
          (conflict as any).statusCode = 409;
          throw conflict;
        }
        const decidedAt = new Date();
        for (const adjustment of locked) {
          if (data.decision === "APPROVE") {
            const signedAmount = adjustment.adjustment_type === "DEBIT"
              ? Number(adjustment.amount)
              : -Number(adjustment.amount);
            await tx.customerAccount.update({
              where: { accountId: adjustment.account_id },
              data: { currentBalance: { increment: signedAmount }, updatedAt: decidedAt },
            });
          }
          await tx.accountAdjustment.update({
            where: { accountAdjustmentId: adjustment.account_adjustment_id },
            data: {
              status: nextStatus,
              approvedBy: actorId,
              approvedAt: decidedAt,
              decisionComments: data.comments,
              updatedAt: decidedAt,
            },
          });
        }
      }, { maxWait: 10_000, timeout: 30_000 });
      res.json({ updated: data.adjustmentIds.length, status: nextStatus });
    } catch (error: any) {
      if (error?.statusCode) return res.status(error.statusCode).json({ error: error.message });
      next(error);
    }
  },
);

billingRouter.get("/adjustments", async (req, res, next) => {
  try {
    const status = String(req.query.status ?? "");
    res.json(await prisma.billingAdjustment.findMany({ where: status ? { status } : undefined, include: { bill: { include: { account: { include: { customer: true } }, billingCycle: true } }, requester: true, approver: true, events: { include: { performer: true }, orderBy: { createdAt: "desc" } } }, orderBy: { createdAt: "desc" } }));
  } catch (error) { next(error); }
});

billingRouter.post("/adjustments", requireRole("SYSTEM_ADMIN", "BILLING_OFFICER", "BILLING_SUPERVISOR"), async (req, res, next) => {
  const data = parse(z.object({ billId: id, adjustmentType: z.enum(["CREDIT_NOTE", "DEBIT_NOTE", "CORRECTION", "CANCELLATION"]), amount: money, reason: z.string().trim().min(5).max(2000), supportingFileName: z.string().max(255).optional(), supportingContent: z.string().max(6_000_000).optional() }), req.body, res);
  if (!data) return;
  try {
    const bill = await prisma.bill.findUnique({ where: { billId: data.billId } });
    if (!bill) return res.status(404).json({ error: "Bill not found" });
    if (!["APPROVED", "POSTED", "PARTIALLY_PAID"].includes(bill.status)) return res.status(409).json({ error: "Adjustments require an approved or posted bill" });
    if (["CREDIT_NOTE", "CANCELLATION"].includes(data.adjustmentType) && data.amount > Number(bill.totalCurrentCharges)) return res.status(400).json({ error: "Credit adjustment cannot exceed current bill charges" });
    const adjustmentNumber = `ADJ-${Date.now()}-${String(data.billId).slice(-4)}`;
    const adjustment = await prisma.billingAdjustment.create({ data: { ...data, adjustmentNumber, requestedBy: uid(req)!, status: "PENDING" } });
    await event({ billId: bill.billId, adjustmentId: adjustment.adjustmentId, eventType: "ADJUSTMENT_REQUESTED", newStatus: "PENDING", details: data.reason, performedBy: uid(req) });
    res.status(201).json(adjustment);
  } catch (error) { next(error); }
});

billingRouter.patch("/adjustments/decision", requireRole("BILLING_SUPERVISOR", "FINANCE_MANAGER", "SYSTEM_ADMIN"), async (req, res, next) => {
  const data = parse(z.object({ adjustmentIds: z.array(id).min(1).max(500), decision: z.enum(["APPROVE", "REJECT", "RETURN"]), comments: z.string().trim().min(3).max(2000) }), req.body, res);
  if (!data) return;
  try {
    const adjustments = await prisma.billingAdjustment.findMany({ where: { adjustmentId: { in: data.adjustmentIds } }, include: { bill: true } });
    if (adjustments.length !== data.adjustmentIds.length) return res.status(404).json({ error: "One or more adjustment requests were not found" });
    if (adjustments.some((adjustment: any) => adjustment.status !== "PENDING")) return res.status(409).json({ error: "Only pending adjustment requests can be decided" });
    const selfApprovals = adjustments.filter((adjustment: any) => adjustment.requestedBy === uid(req));
    if (selfApprovals.length && !isSystemAdmin(req)) {
      await prisma.billingSecurityAlert.createMany({ data: selfApprovals.map((adjustment: any) => ({ billId: adjustment.billId, alertType: "SELF_APPROVAL", attemptedAction: data.decision, details: "Adjustment requester attempted batch self-approval", attemptedBy: uid(req) })) });
      return res.status(403).json({ error: "Maker-checker control: a requester cannot decide their own adjustment. No selected requests were changed." });
    }
    const nextStatus = data.decision === "APPROVE" ? "POSTED" : data.decision === "RETURN" ? "RETURNED" : "REJECTED";
    await prisma.$transaction(async (tx) => {
      for (const adjustment of adjustments) {
        if (data.decision === "APPROVE") {
          const signed = ["CREDIT_NOTE", "CANCELLATION"].includes(adjustment.adjustmentType) ? -Number(adjustment.amount) : Number(adjustment.amount);
          await tx.bill.update({ where: { billId: adjustment.billId }, data: { adjustmentAmount: { increment: signed }, totalCurrentCharges: { increment: signed }, totalAmountDue: { increment: signed }, updatedAt: new Date() } });
          if (["POSTED", "PARTIALLY_PAID"].includes(adjustment.bill.status)) await tx.customerAccount.update({ where: { accountId: adjustment.bill.accountId }, data: { currentBalance: { increment: signed }, updatedAt: new Date() } });
        }
        await tx.billingAdjustment.update({ where: { adjustmentId: adjustment.adjustmentId }, data: { status: nextStatus, approvedBy: uid(req), approvedAt: new Date(), decisionComments: data.comments, updatedAt: new Date() } });
        await tx.billingEvent.create({ data: { billId: adjustment.billId, adjustmentId: adjustment.adjustmentId, eventType: `ADJUSTMENT_${nextStatus}`, previousStatus: "PENDING", newStatus: nextStatus, details: adjustment.requestedBy === uid(req) ? `System Administrator self-approval override: ${data.comments}` : data.comments, performedBy: uid(req) } });
      }
    });
    res.json({ updated: adjustments.length, status: nextStatus });
  } catch (error) { next(error); }
});

billingRouter.patch("/adjustments/:id/decision", requireRole("BILLING_SUPERVISOR", "FINANCE_MANAGER", "SYSTEM_ADMIN"), async (req, res, next) => {
  const adjustmentId = parse(id, req.params.id, res);
  const data = parse(z.object({ decision: z.enum(["APPROVE", "REJECT", "RETURN"]), comments: z.string().trim().min(3).max(2000) }), req.body, res);
  if (!adjustmentId || !data) return;
  try {
    const adjustment = await prisma.billingAdjustment.findUnique({ where: { adjustmentId }, include: { bill: true } });
    if (!adjustment) return res.status(404).json({ error: "Adjustment not found" });
    if (adjustment.status !== "PENDING") return res.status(409).json({ error: "This adjustment has already been decided" });
    if (adjustment.requestedBy === uid(req) && !isSystemAdmin(req)) {
      await prisma.billingSecurityAlert.create({ data: { billId: adjustment.billId, alertType: "SELF_APPROVAL", attemptedAction: data.decision, details: "Adjustment requester attempted self-approval", attemptedBy: uid(req) } });
      return res.status(403).json({ error: "Maker-checker control: the requester cannot approve their own adjustment" });
    }
    const nextStatus = data.decision === "APPROVE" ? "POSTED" : data.decision === "RETURN" ? "RETURNED" : "REJECTED";
    await prisma.$transaction(async (tx) => {
      if (data.decision === "APPROVE") {
        const signed = ["CREDIT_NOTE", "CANCELLATION"].includes(adjustment.adjustmentType) ? -Number(adjustment.amount) : Number(adjustment.amount);
        await tx.bill.update({ where: { billId: adjustment.billId }, data: { adjustmentAmount: { increment: signed }, totalCurrentCharges: { increment: signed }, totalAmountDue: { increment: signed }, updatedAt: new Date() } });
        if (["POSTED", "PARTIALLY_PAID"].includes(adjustment.bill.status)) await tx.customerAccount.update({ where: { accountId: adjustment.bill.accountId }, data: { currentBalance: { increment: signed }, updatedAt: new Date() } });
      }
      await tx.billingAdjustment.update({ where: { adjustmentId }, data: { status: nextStatus, approvedBy: uid(req), approvedAt: new Date(), decisionComments: data.comments, updatedAt: new Date() } });
      await tx.billingEvent.create({ data: { billId: adjustment.billId, adjustmentId, eventType: `ADJUSTMENT_${nextStatus}`, previousStatus: "PENDING", newStatus: nextStatus, details: adjustment.requestedBy === uid(req) ? `System Administrator self-approval override: ${data.comments}` : data.comments, performedBy: uid(req) } });
    });
    res.json({ status: nextStatus });
  } catch (error) { next(error); }
});

billingRouter.get("/alerts", async (req, res, next) => {
  try {
    const status = String(req.query.status ?? "OPEN");
    res.json(await prisma.billingSecurityAlert.findMany({ where: status ? { status } : undefined, include: { bill: true, attempter: true, resolver: true }, orderBy: { createdAt: "desc" } }));
  } catch (error) { next(error); }
});

billingRouter.patch("/alerts/:id/resolve", requireRole("SYSTEM_ADMIN", "BILLING_SUPERVISOR", "FINANCE_MANAGER"), async (req, res, next) => {
  const alertId = parse(id, req.params.id, res); if (!alertId) return;
  try { res.json(await prisma.billingSecurityAlert.update({ where: { alertId }, data: { status: "RESOLVED", resolvedBy: uid(req), resolvedAt: new Date() } })); }
  catch (error) { next(error); }
});

billingRouter.get("/audit", async (req, res, next) => {
  try {
    const cycleId = req.query.billingCycleId ? BigInt(String(req.query.billingCycleId)) : undefined;
    res.json(await prisma.billingEvent.findMany({ where: cycleId ? { billingCycleId: cycleId } : undefined, include: { billingCycle: true, bill: true, adjustment: true, performer: true }, orderBy: { createdAt: "desc" }, take: 3000 }));
  } catch (error) { next(error); }
});

billingRouter.get("/dashboard", async (req, res, next) => {
  try {
    const groupId = req.query.billingPeriodGroupId ? BigInt(String(req.query.billingPeriodGroupId)) : undefined;
    const cycleId = req.query.billingCycleId ? BigInt(String(req.query.billingCycleId)) : undefined;
    const group = groupId
      ? await prisma.billingPeriodGroup.findUnique({ where: { billingPeriodGroupId: groupId }, include: { billingCycles: true } })
      : !cycleId
        ? await prisma.billingPeriodGroup.findFirst({ include: { billingCycles: true }, orderBy: { periodStart: "desc" } })
        : null;
    const cycle = cycleId ? await prisma.billingCycle.findUnique({ where: { billingCycleId: cycleId } }) : null;
    const selectedCycles = group?.billingCycles ?? (cycle ? [cycle] : []);
    const selectedCycleIds = selectedCycles.map((item) => item.billingCycleId);
    const where = selectedCycleIds.length ? { billingCycleId: { in: selectedCycleIds } } : { billingCycleId: { in: [-1n] } };
    const candidatesPromise = Promise.all(selectedCycles.filter((item) => item.cycleType !== "METER_REPLACEMENT").map((item) =>
      cycleCandidates(item.billingCycleId, { includePreviousBalance: true }).catch((error: any) => {
        if (error.status === 409) return null;
        throw error;
      }),
    ));
    const [bills, alerts, adjustments, recent, candidateSets] = await Promise.all([
      prisma.bill.findMany({
        where,
        select: {
          status: true,
          previousBalance: true,
          totalCurrentCharges: true,
          penalties: true,
          paidAmount: true,
          notificationStatus: true,
          readingId: true,
          billingCycleId: true,
          postedAt: true,
          postedBy: true,
          events: { where: { eventType: "BILL_POSTED" }, select: { eventType: true }, take: 1 },
        },
      }),
      prisma.billingSecurityAlert.count({ where: { status: "OPEN", bill: where } }),
      prisma.billingAdjustment.count({ where: { status: "PENDING", bill: where } }),
      prisma.billingEvent.findMany({ where, include: { bill: { include: { account: { include: { customer: true } } } }, performer: true }, orderBy: { createdAt: "desc" }, take: 8 }),
      candidatesPromise,
    ]);
    const statusSummary = summarizeBillStatuses(bills);
    const cycleCompletionStatuses = selectedCycles.map((selectedCycle) => billingCompletionStatus(
      bills.filter((bill) => bill.billingCycleId === selectedCycle.billingCycleId),
    ));
    const completionStatus = aggregateBillingGroupStatus(cycleCompletionStatuses);
    const eligibleNotBilled = candidateSets.reduce((total, candidates) => total + (candidates?.rows.filter((row) => row.eligible).length ?? 0), 0);
    const eligibleNotNotifiedBills = bills.filter((bill) =>
      bill.readingId != null &&
      postedBillStatuses.includes(bill.status as (typeof postedBillStatuses)[number]) &&
      !["QUEUED", "SENT", "NOT_REQUIRED"].includes(bill.notificationStatus),
    );
    const meterReplacementCycleIds = new Set(
      selectedCycles
        .filter((item) => item.cycleType === "METER_REPLACEMENT")
        .map((item) => item.billingCycleId),
    );
    const eligibleNotNotifiedMeterReplacement = eligibleNotNotifiedBills.filter(
      (bill) => meterReplacementCycleIds.has(bill.billingCycleId),
    ).length;
    const eligibleNotNotifiedOther = eligibleNotNotifiedBills.length - eligibleNotNotifiedMeterReplacement;
    const eligibleNotNotified = eligibleNotNotifiedBills.length;
    const totalCurrentBilling = round(bills.reduce(
      (sum, bill) => sum + Number(bill.totalCurrentCharges),
      0,
    ));
    res.json({
      group: group ? { ...group, operationalStatus: aggregateBillingGroupStatus(group.billingCycles.map((item) => item.status)), completionStatus } : null,
      cycle: cycle ? { ...cycle, operationalStatus: cycle.status, completionStatus } : null,
      completionStatus,
      customersToBill: bills.length + eligibleNotBilled,
      billsGenerated: statusSummary.generated,
      eligibleNotBilled,
      eligibleNotNotified,
      eligibleNotNotifiedMeterReplacement,
      eligibleNotNotifiedOther,
      pending: statusSummary.pendingApproval,
      approvedAwaitingPosting: statusSummary.approvedAwaitingPosting,
      posted: statusSummary.posted,
      readyToPost: statusSummary.approvedAwaitingPosting,
      postingInconsistencies: statusSummary.postingInconsistencies,
      unpostedNotifications: bills.filter((bill) => bill.status === "APPROVED" && bill.notificationStatus === "SENT").length,
      other: statusSummary.other,
      totalBilling: totalCurrentBilling,
      notified: bills.filter((bill) => postedBillStatuses.includes(bill.status as (typeof postedBillStatuses)[number]) && bill.notificationStatus === "SENT").length,
      cancelled: statusSummary.cancelled,
      alerts,
      adjustments,
      recent: recent.map((row: any) => ({ ...row, customerName: customerName(row.bill?.account?.customer) })),
    });
  } catch (error) { next(error); }
});
