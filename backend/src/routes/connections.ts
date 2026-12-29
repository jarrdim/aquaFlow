import { Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { initiateMpesaStk } from "../lib/mpesaStk";
import { requireAuth, requirePermission } from "../middleware/auth";
import {
  applyExistingC2bNewConnectionPayment,
  postOfflineNewConnectionPayment,
} from "../lib/newConnectionPayment";
import { paymentPersistenceError, roundMoney } from "../lib/paymentAllocation";
import { queueConnectionPaymentSms, queueQuoteRevisionSms } from "../lib/connectionQuoteNotification";

export const connectionsRouter = Router();
connectionsRouter.use(requireAuth);

const canView = requirePermission("CONNECTION_VIEW");
const canCreate = requirePermission("CONNECTION_CREATE");
const canProcess = requirePermission("CONNECTION_PROCESS");
const positiveId = z.coerce.bigint().positive();
const statuses = [
  "SUBMITTED", "INSPECTION_SCHEDULED", "INSPECTED", "QUOTED",
  "PARTIALLY_PAID", "PAID", "APPROVED", "CUSTOMER_CREATED",
  "INSTALLATION_ORDERED", "INSTALLATION_COMPLETED", "ACTIVE", "REJECTED",
] as const;
const removableStatuses = new Set(["PARTIALLY_PAID", "INSPECTION_SCHEDULED", "INSTALLATION_ORDERED"]);
const removableInstallationWorkOrderStatuses = new Set([
  "CREATED",
  "ASSIGNED",
  "ACCEPTED",
  "IN_PROGRESS",
  "COMPLETED",
  "VERIFIED",
  "CLOSED",
  "REOPENED",
  "CANCELLED",
]);

function normalizeKenyanPhone(value: unknown) {
  if (typeof value !== "string") return value;
  const compact = value.trim().replace(/[\s()-]/g, "");
  if (compact.startsWith("0")) return `+254${compact.slice(1)}`;
  if (compact.startsWith("254")) return `+${compact}`;
  return compact;
}

function currentUserId(req: Express.Request) {
  return BigInt(req.user!.userId);
}

function isC2bPayment(payment: { remarks?: string | null; externalPayload?: unknown; events?: Array<{ eventType: string }> }) {
  const payload = payment.externalPayload as Record<string, unknown> | null;
  return Boolean(
    (payload?.TransID && payload?.BillRefNumber) ||
    payment.remarks?.toUpperCase().includes("C2B") ||
    payment.events?.some((event) => event.eventType.startsWith("MPESA_C2B_")),
  );
}

async function recordActivity(applicationId: bigint, type: string, notes: string | null, userId: bigint) {
  await prisma.$executeRaw`
    INSERT INTO aquaflow.new_connection_activities
      (connection_application_id, activity_type, notes, performed_by)
    VALUES (${applicationId}, ${type}, ${notes}, ${userId})`;
}

connectionsRouter.get("/dashboard", canView, async (_req, res) => {
  const rows = await prisma.$queryRaw<any[]>`
    SELECT COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status IN ('SUBMITTED','INSPECTION_SCHEDULED','INSPECTED','QUOTED','PARTIALLY_PAID','PAID','APPROVED','CUSTOMER_CREATED','INSTALLATION_ORDERED','INSTALLATION_COMPLETED'))::int AS open,
      COUNT(*) FILTER (WHERE status IN ('SUBMITTED','INSPECTION_SCHEDULED'))::int AS awaiting_inspection,
      COUNT(*) FILTER (WHERE status IN ('QUOTED','PARTIALLY_PAID'))::int AS awaiting_payment,
      COUNT(*) FILTER (WHERE status = 'PAID')::int AS awaiting_approval,
      COUNT(*) FILTER (WHERE status = 'ACTIVE')::int AS active,
      COALESCE(SUM(quotation_total), 0) AS quoted_value,
      COALESCE(SUM(amount_paid), 0) AS collected_value
    FROM aquaflow.new_connection_applications`;
  res.json(rows[0]);
});

connectionsRouter.get("/lookups", canView, async (_req, res) => {
  const [zones, officers, fee] = await Promise.all([
    prisma.$queryRaw<any[]>`
      SELECT zone_id AS "zoneId", zone_code AS "zoneCode", zone_name AS "zoneName"
      FROM aquaflow.zones WHERE status = 'ACTIVE' ORDER BY zone_name`,
    prisma.$queryRaw<any[]>`
      SELECT u.user_id AS "userId", CONCAT_WS(' ', u.first_name, u.last_name) AS "name", u.username
      FROM aquaflow.users u WHERE u.status = 'ACTIVE' ORDER BY u.first_name, u.last_name`,
    prisma.$queryRaw<any[]>`
      SELECT default_connection_fee AS "defaultConnectionFee"
      FROM aquaflow.system_settings WHERE setting_id = 1`,
  ]);
  res.json({ zones, officers, defaultConnectionFee: fee[0]?.defaultConnectionFee ?? null, statuses });
});

connectionsRouter.get("/", canView, async (req, res) => {
  const page = Math.max(1, Number(req.query.page ?? 1));
  const pageSize = Math.min(100, Math.max(10, Number(req.query.pageSize ?? 25)));
  const search = String(req.query.search ?? "").trim();
  const status = String(req.query.status ?? "").trim();
  const zoneId = String(req.query.zoneId ?? "").trim();
  const pattern = `%${search}%`;
  const parsedZoneId = zoneId ? positiveId.safeParse(zoneId) : null;
  if (zoneId && !parsedZoneId?.success) return res.status(400).json({ error: "Invalid zone" });
  const zone = parsedZoneId?.success ? parsedZoneId.data : null;
  const offset = (page - 1) * pageSize;
  const [countRows, rows] = await Promise.all([
    prisma.$queryRaw<{ count: number }[]>`
      SELECT COUNT(*)::int AS count
      FROM aquaflow.new_connection_applications a
      WHERE (${search} = '' OR a.application_number ILIKE ${pattern}
        OR a.applicant_name ILIKE ${pattern} OR a.phone_number ILIKE ${pattern}
        OR COALESCE(a.identification_number, '') ILIKE ${pattern})
        AND (${status} = '' OR a.status = ${status})
        AND (${zone}::bigint IS NULL OR a.zone_id = ${zone})`,
    prisma.$queryRaw<any[]>`
      SELECT a.connection_application_id AS "connectionApplicationId",
        a.application_number AS "applicationNumber", a.applicant_name AS "applicantName",
        a.phone_number AS "phoneNumber", a.connection_type AS "connectionType",
        a.status, a.connection_fee AS "connectionFee", a.quotation_total AS "quotationTotal",
        a.amount_paid AS "amountPaid", a.created_at AS "createdAt",
        a.account_id AS "accountId", ca.account_number AS "accountNumber",
        z.zone_name AS "zoneName"
      FROM aquaflow.new_connection_applications a
      LEFT JOIN aquaflow.zones z ON z.zone_id = a.zone_id
      LEFT JOIN aquaflow.customer_accounts ca ON ca.account_id = a.account_id
      WHERE (${search} = '' OR a.application_number ILIKE ${pattern}
        OR a.applicant_name ILIKE ${pattern} OR a.phone_number ILIKE ${pattern}
        OR COALESCE(a.identification_number, '') ILIKE ${pattern})
        AND (${status} = '' OR a.status = ${status})
        AND (${zone}::bigint IS NULL OR a.zone_id = ${zone})
      ORDER BY a.created_at DESC
      LIMIT ${pageSize} OFFSET ${offset}`,
  ]);
  const total = countRows[0]?.count ?? 0;
  res.json({ rows, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) });
});

connectionsRouter.delete("/:id", canProcess, async (req, res, next) => {
  const parsed = positiveId.safeParse(req.params.id);
  if (!parsed.success) return res.status(400).json({ error: "Invalid connection application" });

  try {
    const application = await prisma.newConnectionApplication.findUnique({
      where: { connectionApplicationId: parsed.data },
      select: {
        connectionApplicationId: true,
        applicationNumber: true,
        status: true,
        accountId: true,
        workOrderId: true,
      },
    });
    if (!application) return res.status(404).json({ error: "Connection application not found" });
    if (!removableStatuses.has(application.status)) {
      return res.status(409).json({
        error: "Only partially paid, inspection scheduled, or installation ordered applications can be removed here",
      });
    }
    if (application.status !== "INSTALLATION_ORDERED" && (application.accountId || application.workOrderId)) {
      return res.status(409).json({ error: "This application has unexpected account or work-order links and cannot be removed safely" });
    }
    const pendingStkRequests = await prisma.mpesaStkRequest.count({
      where: {
        purposeType: "NEW_CONNECTION_FEE",
        purposeReference: application.applicationNumber,
        status: "PENDING",
      },
    });
    if (pendingStkRequests) {
      return res.status(409).json({ error: "This application has a pending M-Pesa request. Wait for it to finish before removing the application" });
    }

    let releasedAccountNumber: string | null = null;
    await prisma.$transaction(async (tx) => {
      if (application.status === "INSTALLATION_ORDERED") {
        if (!application.accountId || !application.workOrderId) {
          throw new Error("The installation application is missing its account or work order and cannot be removed safely");
        }

        const [workOrder] = await tx.$queryRaw<Array<{
          workOrderId: bigint;
          accountId: bigint | null;
          status: string;
          typeCode: string;
        }>>`
          SELECT wo.work_order_id AS "workOrderId", wo.account_id AS "accountId",
            wo.status, wt.type_code AS "typeCode"
          FROM aquaflow.work_orders wo
          JOIN aquaflow.work_order_types wt ON wt.work_order_type_id = wo.work_order_type_id
          WHERE wo.work_order_id = ${application.workOrderId}
          FOR UPDATE`;
        if (!workOrder || workOrder.typeCode !== "NEW_CONNECTION" ||
          workOrder.accountId !== application.accountId ||
          !removableInstallationWorkOrderStatuses.has(workOrder.status)) {
          throw new Error("The installation work order has an unsupported status and cannot be removed safely");
        }

        const account = await tx.customerAccount.findUnique({
          where: { accountId: application.accountId },
          select: { accountNumber: true, openingBalance: true, currentBalance: true },
        });
        if (!account) throw new Error("The linked customer account was not found");
        if (Number(account.openingBalance) !== 0 || Number(account.currentBalance) !== 0) {
          throw new Error("The linked customer account has a balance and cannot be removed safely");
        }

        const [dependencies] = await tx.$queryRaw<Array<{ hasOperationalActivity: boolean }>>`
          SELECT (
            EXISTS (SELECT 1 FROM aquaflow.meter_assignments WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.meter_replacements WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.meter_readings WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.bills WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.payments WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.receipts WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.suspense_payments WHERE resolved_account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.mpesa_stk_requests WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.payment_plans WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.promises_to_pay WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.debt_notices WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.disconnection_list_items WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.debt_write_offs WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.arrears_actions WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.service_requests WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.account_balance_reconciliations WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.account_adjustments WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.reconnection_requests WHERE account_id = ${application.accountId}) OR
            EXISTS (SELECT 1 FROM aquaflow.disconnection_postings WHERE account_id = ${application.accountId}) OR
            EXISTS (
              SELECT 1 FROM aquaflow.notifications
              WHERE account_id = ${application.accountId} AND notification_type <> 'NEW_CUSTOMER_WELCOME'
            ) OR
            EXISTS (
              SELECT 1 FROM aquaflow.work_orders
              WHERE account_id = ${application.accountId} AND work_order_id <> ${application.workOrderId}
            ) OR
            EXISTS (
              SELECT 1 FROM aquaflow.new_connection_applications
              WHERE account_id = ${application.accountId}
                AND connection_application_id <> ${application.connectionApplicationId}
            )
          ) AS "hasOperationalActivity"`;
        if (dependencies?.hasOperationalActivity) {
          throw new Error("The linked customer account has operational activity and cannot be removed safely");
        }
        releasedAccountNumber = account.accountNumber;
      }

      await tx.newConnectionActivity.deleteMany({
        where: { connectionApplicationId: application.connectionApplicationId },
      });
      await tx.newConnectionApplication.delete({
        where: { connectionApplicationId: application.connectionApplicationId },
      });

      if (application.status === "INSTALLATION_ORDERED" && application.accountId && application.workOrderId) {
        // Keep the welcome-message audit, but release its foreign key to this pending account.
        await tx.notification.updateMany({
          where: { accountId: application.accountId, notificationType: "NEW_CUSTOMER_WELCOME" },
          data: { accountId: null },
        });
        // Some upgraded installations retain legacy work-order foreign keys
        // without ON DELETE CASCADE. Remove owned workflow rows explicitly so
        // this rollback behaves consistently on both old and current schemas.
        await tx.$executeRaw`DELETE FROM aquaflow.work_order_materials WHERE work_order_id = ${application.workOrderId}`;
        await tx.$executeRaw`DELETE FROM aquaflow.field_work_order_completion_reports WHERE work_order_id = ${application.workOrderId}`;
        await tx.$executeRaw`DELETE FROM aquaflow.field_disconnection_reports WHERE work_order_id = ${application.workOrderId}`;
        await tx.$executeRaw`DELETE FROM aquaflow.field_reconnection_reports WHERE work_order_id = ${application.workOrderId}`;
        await tx.$executeRaw`DELETE FROM aquaflow.work_order_consumables WHERE work_order_id = ${application.workOrderId}`;
        await tx.$executeRaw`DELETE FROM aquaflow.work_order_evidence WHERE work_order_id = ${application.workOrderId}`;
        await tx.$executeRaw`DELETE FROM aquaflow.work_order_updates WHERE work_order_id = ${application.workOrderId}`;
        await tx.$executeRaw`DELETE FROM aquaflow.work_order_assignments WHERE work_order_id = ${application.workOrderId}`;
        await tx.$executeRaw`UPDATE aquaflow.meter_alerts SET work_order_id = NULL WHERE work_order_id = ${application.workOrderId}`;
        await tx.$executeRaw`DELETE FROM aquaflow.work_orders WHERE work_order_id = ${application.workOrderId}`;
        await tx.customerAccount.delete({ where: { accountId: application.accountId } });
      }
    });
    res.json({
      message: `${application.applicationNumber} removed${releasedAccountNumber ? ` with pending account ${releasedAccountNumber} and its installation work order` : ""}. Posted payments and receipts were retained in the financial ledger.`,
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      return res.status(409).json({ error: "This application has linked operational records and cannot be removed safely" });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010" && error.meta?.code === "23503") {
      return res.status(409).json({ error: "This application still has a linked operational record and cannot be removed safely" });
    }
    if (error instanceof Error && error.message.includes("cannot be removed safely")) {
      return res.status(409).json({ error: error.message });
    }
    next(error);
  }
});

connectionsRouter.get("/:id", canView, async (req, res, next) => {
  const parsed = positiveId.safeParse(req.params.id);
  if (!parsed.success) return res.status(400).json({ error: "Invalid connection application" });
  try {
    const applications = await prisma.$queryRaw<any[]>`
      SELECT a.*, a.connection_application_id AS "connectionApplicationId",
        a.application_number AS "applicationNumber", a.customer_id AS "customerId",
        a.applicant_type AS "applicantType", a.applicant_name AS "applicantName",
        a.identification_number AS "identificationNumber", a.phone_number AS "phoneNumber",
        a.email_address AS "emailAddress", a.physical_address AS "physicalAddress",
        a.plot_number AS "plotNumber", a.zone_id AS "zoneId",
        a.connection_type AS "connectionType", a.connection_fee AS "connectionFee",
        a.connection_fee_overridden AS "connectionFeeOverridden",
        a.fee_override_reason AS "feeOverrideReason",
        a.inspection_scheduled_at AS "inspectionScheduledAt",
        a.inspection_officer_id AS "inspectionOfficerId",
        a.inspection_outcome AS "inspectionOutcome", a.inspection_notes AS "inspectionNotes",
        a.materials_cost AS "materialsCost", a.labour_cost AS "labourCost",
        a.quotation_total AS "quotationTotal", a.amount_paid AS "amountPaid",
        a.payment_reference AS "paymentReference", a.decision_notes AS "decisionNotes",
        a.account_id AS "accountId", a.work_order_id AS "workOrderId",
        a.created_at AS "createdAt", a.updated_at AS "updatedAt",
        z.zone_name AS "zoneName"
      FROM aquaflow.new_connection_applications a
      LEFT JOIN aquaflow.zones z ON z.zone_id = a.zone_id
      WHERE a.connection_application_id = ${parsed.data}`;
    if (!applications[0]) return res.status(404).json({ error: "Connection application not found" });

    const [activityResult, stkResult] = await Promise.allSettled([
      prisma.$queryRaw<any[]>`
      SELECT ac.connection_activity_id AS "connectionActivityId",
        ac.activity_type AS "activityType", ac.notes, ac.performed_at AS "performedAt",
        CONCAT_WS(' ', u.first_name, u.last_name) AS "performedByName"
      FROM aquaflow.new_connection_activities ac
      LEFT JOIN aquaflow.users u ON u.user_id = ac.performed_by
      WHERE ac.connection_application_id = ${parsed.data}
      ORDER BY ac.performed_at DESC`,
      prisma.mpesaStkRequest.findFirst({
        where: {
          purposeType: "NEW_CONNECTION_FEE",
          purposeReference: applications[0].applicationNumber,
        },
        select: {
          stkRequestId: true,
          status: true,
          customerMessage: true,
          resultDescription: true,
          mpesaReceiptNumber: true,
          createdAt: true,
          completedAt: true,
        },
        orderBy: { createdAt: "desc" },
      }),
    ]);
    if (activityResult.status === "rejected")
      console.error("Could not load new-connection activity history", activityResult.reason);
    if (stkResult.status === "rejected")
      console.error("Could not load latest new-connection M-Pesa request", stkResult.reason);
    res.json({
      ...applications[0],
      activities: activityResult.status === "fulfilled" ? activityResult.value : [],
      latestStkRequest: stkResult.status === "fulfilled" ? stkResult.value : null,
    });
  } catch (error) {
    next(error);
  }
});

connectionsRouter.get("/:id/customer-candidates", canProcess, async (req, res) => {
  const applicationId = positiveId.safeParse(req.params.id);
  if (!applicationId.success) return res.status(400).json({ error: "Invalid connection application" });
  const application = await prisma.newConnectionApplication.findUnique({
    where: { connectionApplicationId: applicationId.data },
    select: { status: true },
  });
  if (!application) return res.status(404).json({ error: "Connection application not found" });
  if (application.status !== "APPROVED") {
    return res.status(409).json({ error: "Existing customers can only be linked to an approved application" });
  }
  const search = String(req.query.search ?? "").trim();
  const pattern = `%${search}%`;
  const customers = await prisma.$queryRaw<any[]>`
    SELECT c.customer_id AS "customerId", c.customer_number AS "customerNumber",
      c.customer_type AS "customerType", c.first_name AS "firstName",
      c.middle_name AS "middleName", c.last_name AS "lastName",
      c.organization_name AS "organizationName", c.phone_number AS "phoneNumber",
      c.email_address AS "emailAddress", c.status,
      COUNT(DISTINCT ca.account_id)::int AS "accountCount",
      COALESCE(
        jsonb_agg(DISTINCT jsonb_build_object('meterId', m.meter_id::text, 'meterNumber', m.meter_number))
          FILTER (WHERE m.meter_id IS NOT NULL),
        '[]'::jsonb
      ) AS "activeMeters"
    FROM aquaflow.customers c
    LEFT JOIN aquaflow.customer_accounts ca ON ca.customer_id = c.customer_id
    LEFT JOIN aquaflow.meter_assignments ma ON ma.account_id = ca.account_id AND ma.assignment_status = 'ACTIVE'
    LEFT JOIN aquaflow.meters m ON m.meter_id = ma.meter_id
    WHERE (${search} = '' OR c.customer_number ILIKE ${pattern}
      OR c.phone_number ILIKE ${pattern} OR COALESCE(c.national_id, '') ILIKE ${pattern}
      OR COALESCE(c.registration_number, '') ILIKE ${pattern}
      OR COALESCE(c.first_name, '') ILIKE ${pattern}
      OR COALESCE(c.middle_name, '') ILIKE ${pattern}
      OR COALESCE(c.last_name, '') ILIKE ${pattern}
      OR COALESCE(c.organization_name, '') ILIKE ${pattern})
    GROUP BY c.customer_id
    ORDER BY c.created_at DESC
    LIMIT 20`;
  res.json({ items: customers });
});

connectionsRouter.get("/:id/c2b-payments", canView, async (req, res, next) => {
  const applicationId = positiveId.safeParse(req.params.id);
  const reference = z.string().trim().max(100).optional().safeParse(req.query.reference ? String(req.query.reference) : undefined);
  if (!applicationId.success) return res.status(400).json({ error: "Invalid connection application" });
  if (!reference.success) return res.status(400).json({ error: "Invalid M-Pesa reference" });
  try {
    const application = await prisma.newConnectionApplication.findUnique({
      where: { connectionApplicationId: applicationId.data },
      select: { applicationNumber: true, quotationTotal: true, amountPaid: true, status: true },
    });
    if (!application) return res.status(404).json({ error: "Connection application not found" });
    const payments = await prisma.payment.findMany({
      where: reference.data
        ? { transactionReference: { equals: reference.data, mode: "insensitive" } }
        : { customerReference: { equals: application.applicationNumber, mode: "insensitive" } },
      include: {
        account: { select: { accountId: true, accountNumber: true } },
        suspense: true,
        receipt: true,
        events: { select: { eventType: true }, orderBy: { createdAt: "desc" } },
      },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    const outstanding = roundMoney(Number(application.quotationTotal) - Number(application.amountPaid));
    res.json(payments.filter(isC2bPayment).map((payment) => ({
      paymentId: payment.paymentId,
      transactionReference: payment.transactionReference,
      customerReference: payment.customerReference,
      amount: payment.amount,
      paymentDate: payment.paymentDate,
      paymentStatus: payment.paymentStatus,
      matchingStatus: payment.matchingStatus,
      paymentType: payment.paymentType,
      account: payment.account,
      suspenseStatus: payment.suspense?.status ?? null,
      receiptNumber: payment.receipt?.receiptNumber ?? null,
      canApply: payment.accountId == null &&
        payment.paymentStatus === "RECEIVED" &&
        payment.matchingStatus === "UNMATCHED" &&
        payment.suspense?.status === "OPEN" &&
        ["QUOTED", "PARTIALLY_PAID"].includes(application.status) &&
        Number(payment.amount) <= outstanding + 0.009,
      applicationNumber: application.applicationNumber,
    })));
  } catch (error) { next(error); }
});

connectionsRouter.post("/:id/c2b-payments/:paymentId/apply", canProcess, async (req, res, next) => {
  const applicationId = positiveId.safeParse(req.params.id);
  const paymentId = positiveId.safeParse(req.params.paymentId);
  if (!applicationId.success || !paymentId.success)
    return res.status(400).json({ error: "Invalid connection application or payment" });
  try {
    const result = await prisma.$transaction(async (tx) => {
      const applications = await tx.$queryRaw<any[]>`
        SELECT connection_application_id, application_number, status,
          quotation_total, amount_paid
        FROM aquaflow.new_connection_applications
        WHERE connection_application_id=${applicationId.data}
        FOR UPDATE`;
      const application = applications[0];
      if (!application) throw Object.assign(new Error("Connection application not found"), { status: 404 });
      if (!["QUOTED", "PARTIALLY_PAID"].includes(application.status))
        throw Object.assign(new Error("Only quoted applications awaiting payment can receive a C2B payment"), { status: 409 });

      await tx.$queryRaw`
        SELECT payment_id FROM aquaflow.payments
        WHERE payment_id=${paymentId.data}
        FOR UPDATE`;
      const payment = await tx.payment.findUnique({
        where: { paymentId: paymentId.data },
        include: { suspense: true, receipt: true, allocations: true, events: { select: { eventType: true } } },
      });
      if (!payment) throw Object.assign(new Error("C2B payment not found"), { status: 404 });
      if (!isC2bPayment(payment))
        throw Object.assign(new Error("Only a verified M-Pesa C2B payment can be applied here"), { status: 409 });
      if (payment.accountId || payment.allocations.length || payment.paymentStatus === "POSTED")
        throw Object.assign(new Error("This payment is already matched or allocated and cannot be moved automatically"), { status: 409 });
      if (payment.paymentStatus !== "RECEIVED" || payment.matchingStatus !== "UNMATCHED" || payment.suspense?.status !== "OPEN" || payment.receipt)
        throw Object.assign(new Error("Only an open unmatched C2B payment can be applied"), { status: 409 });
      const outstanding = roundMoney(Number(application.quotation_total) - Number(application.amount_paid));
      const amount = Number(payment.amount);
      if (amount > outstanding + 0.009)
        throw Object.assign(new Error(`C2B payment exceeds the outstanding connection balance of KSh ${outstanding.toFixed(2)}`), { status: 409 });

      return applyExistingC2bNewConnectionPayment(tx, {
        applicationId: applicationId.data,
        applicationNumber: application.application_number,
        quotationTotal: application.quotation_total,
        amountPaid: application.amount_paid,
        paymentId: payment.paymentId,
        transactionReference: payment.transactionReference,
        amount,
        actor: currentUserId(req),
      });
    }, { maxWait: 10_000, timeout: 15_000 });
    res.json({
      ok: true,
      receiptNumber: result.receipt.receiptNumber,
      status: result.status,
      amountPaid: result.paidAmount,
    });
  } catch (error: any) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

connectionsRouter.post("/:id/stk", canProcess, async (req, res, next) => {
  const parsedId = positiveId.safeParse(req.params.id);
  const parsed = z.object({
    phoneNumber: z.preprocess(
      normalizeKenyanPhone,
      z.string().regex(/^\+254\d{9}$/, "Phone number must use +254 followed by 9 digits"),
    ),
    amount: z.coerce.number().positive().max(250_000),
  }).safeParse(req.body);
  if (!parsedId.success) return res.status(400).json({ error: "Invalid connection application" });
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid STK request" });
  try {
    const applications = await prisma.$queryRaw<any[]>`
      SELECT a.connection_application_id AS "connectionApplicationId",
        a.application_number AS "applicationNumber", a.status,
        a.quotation_total AS "quotationTotal", a.amount_paid AS "amountPaid",
        a.account_id AS "accountId", ca.account_number AS "accountNumber"
      FROM aquaflow.new_connection_applications a
      LEFT JOIN aquaflow.customer_accounts ca ON ca.account_id = a.account_id
      WHERE a.connection_application_id = ${parsedId.data}`;
    const application = applications[0];
    if (!application) return res.status(404).json({ error: "Connection application not found" });
    if (!["QUOTED", "PARTIALLY_PAID"].includes(application.status)) {
      return res.status(409).json({ error: "STK prompts can only be sent for quoted applications awaiting payment" });
    }
    const outstanding = Number(application.quotationTotal) - Number(application.amountPaid);
    if (parsed.data.amount > outstanding + 0.009) {
      return res.status(409).json({ error: `STK amount cannot exceed the outstanding balance of KSh ${outstanding.toFixed(2)}` });
    }
    const row = await initiateMpesaStk({
      account: application.accountId ? {
        accountId: BigInt(application.accountId),
        accountNumber: application.accountNumber,
      } : null,
      phoneNumber: parsed.data.phoneNumber,
      amount: parsed.data.amount,
      initiatedBy: currentUserId(req),
      accountReference: application.applicationNumber,
      description: "AquaFlow new connection payment",
      purposeType: "NEW_CONNECTION_FEE",
      purposeReference: application.applicationNumber,
    });
    await recordActivity(
      parsedId.data,
      "STK_PROMPT_SENT",
      `M-Pesa prompt sent to ${parsed.data.phoneNumber} for KSh ${parsed.data.amount.toFixed(2)}`,
      currentUserId(req),
    );
    res.status(201).json(row);
  } catch (error: any) {
    if (error.stkRequestId) {
      const existing = await prisma.mpesaStkRequest.findUnique({
        where: { stkRequestId: BigInt(error.stkRequestId) },
      });
      if (existing) return res.json(existing);
    }
    if (error.status) return res.status(error.status).json({
      error: error.message,
      ...(error.stkRequestId ? { stkRequestId: error.stkRequestId } : {}),
      ...(error.daraja ? { details: error.daraja } : {}),
    });
    next(error);
  }
});

const createSchema = z.object({
  applicantType: z.enum(["INDIVIDUAL", "ORGANIZATION"]).default("INDIVIDUAL"),
  applicantName: z.string().trim().min(2).max(200),
  identificationNumber: z.string().trim().max(80).optional().nullable(),
  phoneNumber: z.preprocess(
    normalizeKenyanPhone,
    z.string().regex(/^\+254\d{9}$/, "Phone number must use +254 followed by 9 digits"),
  ),
  emailAddress: z.union([z.string().trim().email(), z.literal("")]).optional().nullable(),
  physicalAddress: z.string().trim().min(3).max(300),
  plotNumber: z.string().trim().max(100).optional().nullable(),
  zoneId: z.coerce.bigint().positive().optional().nullable(),
  connectionType: z.enum(["DOMESTIC", "COMMERCIAL", "INSTITUTIONAL", "PUBLIC"]).default("DOMESTIC"),
  remarks: z.string().trim().max(1000).optional().nullable(),
  connectionFee: z.coerce.number().min(0).optional(),
  feeOverrideReason: z.string().trim().max(500).optional().nullable(),
});

connectionsRouter.post("/", canCreate, async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const defaults = await prisma.$queryRaw<{ fee: any }[]>`
    SELECT default_connection_fee AS fee
    FROM aquaflow.system_settings WHERE setting_id = 1`;
  const configuredFee = defaults[0]?.fee;
  if (configuredFee == null && parsed.data.connectionFee === undefined) {
    return res.status(409).json({
      error: "The default connection fee is not configured. Set it in System Settings or enter an authorized application override.",
    });
  }
  const defaultFee = configuredFee == null ? null : Number(configuredFee);
  const fee = parsed.data.connectionFee ?? defaultFee!;
  const overridden =
    parsed.data.connectionFee !== undefined &&
    (defaultFee === null || parsed.data.connectionFee !== defaultFee);
  if (overridden && !parsed.data.feeOverrideReason) {
    return res.status(400).json({ error: "A reason is required when overriding the default connection fee" });
  }
  const number = `NC-${new Date().getFullYear()}-${Date.now().toString().slice(-9)}`;
  const rows = await prisma.$queryRaw<any[]>`
    INSERT INTO aquaflow.new_connection_applications
      (application_number, applicant_type, applicant_name, identification_number,
       phone_number, email_address, physical_address, plot_number, zone_id,
       connection_type, connection_fee, connection_fee_overridden, fee_override_reason,
       remarks, created_by)
    VALUES (${number}, ${parsed.data.applicantType}, ${parsed.data.applicantName},
      ${parsed.data.identificationNumber || null}, ${parsed.data.phoneNumber},
      ${parsed.data.emailAddress || null}, ${parsed.data.physicalAddress},
      ${parsed.data.plotNumber || null}, ${parsed.data.zoneId ?? null},
      ${parsed.data.connectionType}, ${fee}, ${overridden},
      ${parsed.data.feeOverrideReason || null}, ${parsed.data.remarks || null},
      ${currentUserId(req)})
    RETURNING connection_application_id AS "connectionApplicationId",
      application_number AS "applicationNumber", status`;
  await recordActivity(rows[0].connectionApplicationId, "APPLICATION_SUBMITTED", "New connection application registered", currentUserId(req));
  res.status(201).json(rows[0]);
});

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("SCHEDULE_INSPECTION"), scheduledAt: z.coerce.date(), officerId: z.coerce.bigint().positive().optional().nullable(), notes: z.string().trim().max(1000).optional().nullable() }),
  z.object({ action: z.literal("RECORD_INSPECTION"), outcome: z.enum(["FEASIBLE", "NOT_FEASIBLE", "REVISIT"]), notes: z.string().trim().min(2).max(2000) }),
  z.object({ action: z.literal("ISSUE_QUOTATION"), materialsCost: z.coerce.number().min(0), labourCost: z.coerce.number().min(0), connectionFee: z.coerce.number().min(0).optional(), feeOverrideReason: z.string().trim().max(500).optional().nullable() }),
  z.object({
    action: z.literal("REVISE_QUOTATION"),
    connectionFee: z.coerce.number().min(0),
    materialsCost: z.coerce.number().min(0),
    labourCost: z.coerce.number().min(0),
    reason: z.string().trim().min(2).max(500),
  }),
  z.object({
    action: z.literal("RECORD_PAYMENT"),
    amount: z.coerce.number().positive(),
    reference: z.string().trim().min(2).max(120).regex(
      /^[A-Za-z0-9](?:[A-Za-z0-9 ./_-]*[A-Za-z0-9])?$/,
      "Payment reference must start and end with a letter or number",
    ),
    paymentMethod: z.enum(["CASH", "BANK", "MPESA_SEND_MONEY"]),
  }),
  z.object({ action: z.enum(["APPROVE", "REJECT", "MARK_INSTALLATION_ORDERED", "MARK_INSTALLATION_COMPLETED", "ACTIVATE"]), notes: z.string().trim().min(2).max(2000) }),
]);

connectionsRouter.patch("/:id/action", canProcess, async (req, res, next) => {
  const parsedId = positiveId.safeParse(req.params.id);
  const parsed = actionSchema.safeParse(req.body);
  if (!parsedId.success) return res.status(400).json({ error: "Invalid application" });
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid action" });
  const applicationId = parsedId.data;
  const current = await prisma.$queryRaw<any[]>`
    SELECT status, connection_fee, quotation_total, amount_paid,
      application_number, account_id, customer_id, applicant_name, phone_number
    FROM aquaflow.new_connection_applications WHERE connection_application_id = ${applicationId}`;
  if (!current[0]) return res.status(404).json({ error: "Connection application not found" });
  const data = parsed.data;
  const allowedStatuses: Record<typeof data.action, string[]> = {
    SCHEDULE_INSPECTION: ["SUBMITTED"],
    RECORD_INSPECTION: ["INSPECTION_SCHEDULED"],
    ISSUE_QUOTATION: ["INSPECTED"],
    REVISE_QUOTATION: ["QUOTED"],
    RECORD_PAYMENT: ["QUOTED", "PARTIALLY_PAID"],
    APPROVE: ["PAID"],
    REJECT: ["PAID"],
    MARK_INSTALLATION_ORDERED: ["CUSTOMER_CREATED"],
    MARK_INSTALLATION_COMPLETED: ["INSTALLATION_ORDERED"],
    ACTIVATE: ["INSTALLATION_COMPLETED"],
  };
  if (!allowedStatuses[data.action].includes(current[0].status)) {
    return res.status(409).json({
      error: `This action is not available while the application is ${String(current[0].status).toLowerCase().replace(/_/g, " ")}. Refresh the application to see its current action.`,
    });
  }
  if (data.action === "REVISE_QUOTATION") {
    try {
      const result = await prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<any[]>`
          SELECT connection_application_id, application_number, customer_id,
            phone_number, status, connection_fee, materials_cost, labour_cost,
            quotation_total, amount_paid
          FROM aquaflow.new_connection_applications
          WHERE connection_application_id=${applicationId}
          FOR UPDATE`;
        const application = rows[0];
        if (!application)
          throw Object.assign(new Error("Connection application not found"), { status: 404 });
        if (application.status !== "QUOTED")
          throw Object.assign(new Error("Only an unpaid quotation can be revised"), { status: 409 });
        if (Number(application.amount_paid) !== 0)
          throw Object.assign(new Error("A quotation with a recorded payment cannot be revised. Use an adjustment workflow instead"), { status: 409 });

        const activePrompt = await tx.mpesaStkRequest.findFirst({
          where: {
            purposeType: "NEW_CONNECTION_FEE",
            purposeReference: application.application_number,
            status: "PENDING",
            createdAt: { gte: new Date(Date.now() - 5 * 60 * 1000) },
          },
          select: { stkRequestId: true },
        });
        if (activePrompt)
          throw Object.assign(new Error("Wait for the active M-Pesa prompt to finish or expire before revising the quotation"), { status: 409 });

        const oldFee = Number(application.connection_fee);
        const oldMaterials = Number(application.materials_cost);
        const oldLabour = Number(application.labour_cost);
        const oldTotal = Number(application.quotation_total);
        const newTotal = roundMoney(data.connectionFee + data.materialsCost + data.labourCost);
        if (
          oldFee === data.connectionFee &&
          oldMaterials === data.materialsCost &&
          oldLabour === data.labourCost
        ) throw Object.assign(new Error("Change at least one quotation amount before saving the revision"), { status: 400 });

        await tx.mpesaStkRequest.updateMany({
          where: {
            purposeType: "NEW_CONNECTION_FEE",
            purposeReference: application.application_number,
            status: "PENDING",
          },
          data: {
            status: "CANCELLED",
            resultDescription: "Superseded by a revised quotation",
            completedAt: new Date(),
            updatedAt: new Date(),
          },
        });
        await tx.$executeRaw`
          UPDATE aquaflow.new_connection_applications
          SET connection_fee=${data.connectionFee},
            connection_fee_overridden=(connection_fee_overridden OR ${oldFee !== data.connectionFee}),
            fee_override_reason=CASE WHEN ${oldFee !== data.connectionFee} THEN ${data.reason} ELSE fee_override_reason END,
            materials_cost=${data.materialsCost}, labour_cost=${data.labourCost},
            quotation_total=${newTotal}, updated_at=NOW()
          WHERE connection_application_id=${applicationId}`;
        const note = `Quotation revised: KSh ${oldTotal.toFixed(2)} (fee ${oldFee.toFixed(2)}, materials ${oldMaterials.toFixed(2)}, labour ${oldLabour.toFixed(2)}) to KSh ${newTotal.toFixed(2)} (fee ${data.connectionFee.toFixed(2)}, materials ${data.materialsCost.toFixed(2)}, labour ${data.labourCost.toFixed(2)}). Reason: ${data.reason}`;
        await tx.newConnectionActivity.create({
          data: {
            connectionApplicationId: applicationId,
            activityType: "QUOTATION_REVISED",
            notes: note,
            performedBy: currentUserId(req),
          },
        });
        return {
          applicationNumber: String(application.application_number),
          customerId: application.customer_id ? BigInt(application.customer_id) : null,
          phoneNumber: String(application.phone_number),
          oldTotal,
          newTotal,
        };
      }, { maxWait: 10_000, timeout: 15_000 });

      const notification = await queueQuoteRevisionSms({
        applicationId,
        applicationNumber: result.applicationNumber,
        customerId: result.customerId,
        recipient: result.phoneNumber,
        oldTotal: result.oldTotal,
        newTotal: result.newTotal,
        requestedBy: currentUserId(req),
      });
      return res.json({ ok: true, quotationTotal: result.newTotal, smsQueued: Boolean(notification) });
    } catch (error: any) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      return next(error);
    }
  }
  if (data.action === "RECORD_PAYMENT") {
    try {
      const result = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<any[]>`
          SELECT connection_application_id, application_number, account_id,
            status, quotation_total, amount_paid
          FROM aquaflow.new_connection_applications
          WHERE connection_application_id=${applicationId}
          FOR UPDATE`;
        const application = locked[0];
        if (!application)
          throw Object.assign(new Error("Connection application not found"), { status: 404 });
        if (!["QUOTED", "PARTIALLY_PAID"].includes(application.status))
          throw Object.assign(new Error("Only quoted applications awaiting payment can receive a manual payment"), { status: 409 });

        const outstanding = roundMoney(Number(application.quotation_total) - Number(application.amount_paid));
        if (outstanding <= 0)
          throw Object.assign(new Error("This connection quotation has no outstanding balance"), { status: 409 });
        if (data.amount > outstanding + 0.009)
          throw Object.assign(new Error(`Payment cannot exceed the outstanding quotation balance of KSh ${outstanding.toFixed(2)}`), { status: 409 });

        const channelCode = data.paymentMethod;
        const channelName = data.paymentMethod === "MPESA_SEND_MONEY"
          ? "M-Pesa"
          : data.paymentMethod === "BANK"
            ? "Bank"
            : "Cash";
        const channel = await tx.paymentChannel.findFirst({
          where: {
            status: "ACTIVE",
            OR: [
              { channelCode },
              { channelName: { equals: channelName, mode: "insensitive" } },
            ],
          },
        });
        if (!channel)
          throw Object.assign(new Error(`An active ${channelName} payment channel is required`), { status: 409 });

        return postOfflineNewConnectionPayment(tx, {
          applicationId,
          applicationNumber: application.application_number,
          accountId: application.account_id,
          quotationTotal: application.quotation_total,
          amountPaid: application.amount_paid,
          amount: data.amount,
          reference: data.reference,
          paymentMethod: data.paymentMethod,
          actor: currentUserId(req),
          channelId: channel.channelId,
        });
      }, { maxWait: 10_000, timeout: 15_000 });
      return res.json({
        ok: true,
        paymentId: result.payment.paymentId,
        receiptId: result.receipt.receiptId,
        receiptNumber: result.receipt.receiptNumber,
        status: result.status,
        amountPaid: result.paidAmount,
      });
    } catch (error: any) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      if (error.code === "P2002")
        return res.status(409).json({ error: "This payment reference has already been recorded" });
      const persistenceError = paymentPersistenceError(error);
      if (persistenceError)
        return res.status(persistenceError.status).json({ error: persistenceError.message });
      return next(error);
    }
  }
  let note: string | null = "notes" in data ? (data.notes ?? null) : null;
  if (data.action === "SCHEDULE_INSPECTION") {
    await prisma.$executeRaw`UPDATE aquaflow.new_connection_applications SET status='INSPECTION_SCHEDULED', inspection_scheduled_at=${data.scheduledAt}, inspection_officer_id=${data.officerId ?? null}, inspection_notes=${data.notes || null}, updated_at=NOW() WHERE connection_application_id=${applicationId}`;
  } else if (data.action === "RECORD_INSPECTION") {
    const next = data.outcome === "FEASIBLE" ? "INSPECTED" : data.outcome === "NOT_FEASIBLE" ? "REJECTED" : "SUBMITTED";
    note = `Inspection outcome: ${data.outcome.replace(/_/g, " ")}. ${data.notes}`;
    await prisma.$executeRaw`
      UPDATE aquaflow.new_connection_applications
      SET status=${next},
        inspection_outcome=${data.outcome},
        inspection_notes=${data.notes},
        inspection_scheduled_at=CASE WHEN ${data.outcome}='REVISIT' THEN NULL ELSE inspection_scheduled_at END,
        inspection_officer_id=CASE WHEN ${data.outcome}='REVISIT' THEN NULL ELSE inspection_officer_id END,
        updated_at=NOW()
      WHERE connection_application_id=${applicationId}`;
  } else if (data.action === "ISSUE_QUOTATION") {
    const oldFee = Number(current[0].connection_fee);
    const fee = data.connectionFee ?? oldFee;
    const overridden = fee !== oldFee;
    if (overridden && !data.feeOverrideReason) return res.status(400).json({ error: "A reason is required to override the connection fee" });
    const total = fee + data.materialsCost + data.labourCost;
    note = `Quotation issued for KSh ${total.toFixed(2)}`;
    await prisma.$executeRaw`UPDATE aquaflow.new_connection_applications SET status='QUOTED', connection_fee=${fee}, connection_fee_overridden=(connection_fee_overridden OR ${overridden}), fee_override_reason=COALESCE(${data.feeOverrideReason || null}, fee_override_reason), materials_cost=${data.materialsCost}, labour_cost=${data.labourCost}, quotation_total=${total}, updated_at=NOW() WHERE connection_application_id=${applicationId}`;
  } else {
    const next = {
      APPROVE: "APPROVED", REJECT: "REJECTED",
      MARK_INSTALLATION_ORDERED: "INSTALLATION_ORDERED",
      MARK_INSTALLATION_COMPLETED: "INSTALLATION_COMPLETED", ACTIVATE: "ACTIVE",
    }[data.action];
    if (data.action === "APPROVE") {
      note = `${data.notes} Welcome SMS will be sent automatically when the customer account number is created.`;
    }
    await prisma.$executeRaw`UPDATE aquaflow.new_connection_applications SET status=${next}, decision_notes=${data.notes}, updated_at=NOW() WHERE connection_application_id=${applicationId}`;
  }
  await recordActivity(applicationId, data.action, note, currentUserId(req));
  if (data.action === "ISSUE_QUOTATION") {
    const issued = await prisma.newConnectionApplication.findUniqueOrThrow({
      where: { connectionApplicationId: applicationId },
      select: {
        applicationNumber: true,
        applicantName: true,
        customerId: true,
        phoneNumber: true,
        quotationTotal: true,
        amountPaid: true,
      },
    });
    await queueConnectionPaymentSms({
      applicationId,
      applicationNumber: issued.applicationNumber,
      applicantName: issued.applicantName,
      customerId: issued.customerId,
      recipient: issued.phoneNumber,
      quotationTotal: Number(issued.quotationTotal),
      amountPaid: Number(issued.amountPaid),
      requestedBy: currentUserId(req),
    });
  }
  res.json({ ok: true });
});

connectionsRouter.post("/:id/payment-link", canProcess, async (req, res, next) => {
  const applicationId = positiveId.safeParse(req.params.id);
  if (!applicationId.success) return res.status(400).json({ error: "Invalid connection application" });
  try {
    const application = await prisma.newConnectionApplication.findUnique({
      where: { connectionApplicationId: applicationId.data },
      select: {
        connectionApplicationId: true,
        applicationNumber: true,
        applicantName: true,
        customerId: true,
        phoneNumber: true,
        quotationTotal: true,
        amountPaid: true,
        status: true,
      },
    });
    if (!application) return res.status(404).json({ error: "Connection application not found" });
    if (!["QUOTED", "PARTIALLY_PAID"].includes(application.status))
      return res.status(409).json({ error: "Payment links are available only for quotations awaiting payment" });
    const outstanding = roundMoney(Number(application.quotationTotal) - Number(application.amountPaid));
    if (outstanding <= 0)
      return res.status(409).json({ error: "This quotation has already been fully paid" });
    const queued = await queueConnectionPaymentSms({
      applicationId: application.connectionApplicationId,
      applicationNumber: application.applicationNumber,
      applicantName: application.applicantName,
      customerId: application.customerId,
      recipient: application.phoneNumber,
      quotationTotal: Number(application.quotationTotal),
      amountPaid: Number(application.amountPaid),
      requestedBy: currentUserId(req),
    });
    if (!queued)
      return res.status(503).json({ error: "The payment SMS could not be queued. Check the SMS provider and try again" });
    res.status(201).json({
      ok: true,
      recipient: application.phoneNumber,
      reference: application.applicationNumber,
      expiresAt: queued.expiresAt,
    });
  } catch (error) {
    next(error);
  }
});

connectionsRouter.patch("/:id/contact", canProcess, async (req, res, next) => {
  const applicationId = positiveId.safeParse(req.params.id);
  const parsed = z.object({
    phoneNumber: z.preprocess(
      normalizeKenyanPhone,
      z.string().regex(/^\+254\d{9}$/, "Phone number must use +254 followed by 9 digits"),
    ),
  }).safeParse(req.body);
  if (!applicationId.success) return res.status(400).json({ error: "Invalid connection application" });
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid phone number" });
  try {
    const updated = await prisma.$transaction(async (tx) => {
      const application = await tx.newConnectionApplication.findUnique({
        where: { connectionApplicationId: applicationId.data },
        select: { phoneNumber: true, status: true },
      });
      if (!application)
        throw Object.assign(new Error("Connection application not found"), { status: 404 });
      if (["CUSTOMER_CREATED", "INSTALLATION_ORDERED", "INSTALLATION_COMPLETED", "ACTIVE"].includes(application.status))
        throw Object.assign(new Error("Update the customer profile phone number after the customer account has been created"), { status: 409 });
      if (application.phoneNumber === parsed.data.phoneNumber)
        return application;
      const row = await tx.newConnectionApplication.update({
        where: { connectionApplicationId: applicationId.data },
        data: { phoneNumber: parsed.data.phoneNumber },
        select: { phoneNumber: true, status: true },
      });
      await tx.newConnectionActivity.create({
        data: {
          connectionApplicationId: applicationId.data,
          activityType: "CONTACT_PHONE_UPDATED",
          notes: `Contact phone changed from ${application.phoneNumber} to ${parsed.data.phoneNumber}. Previously issued payment links were invalidated.`,
          performedBy: currentUserId(req),
        },
      });
      return row;
    });
    res.json(updated);
  } catch (error: any) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

connectionsRouter.post("/:id/link-customer", canProcess, async (req, res) => {
  const applicationId = positiveId.safeParse(req.params.id);
  const customerId = positiveId.safeParse(req.body.customerId);
  if (!applicationId.success || !customerId.success) return res.status(400).json({ error: "Invalid application or customer" });
  const changed = await prisma.$executeRaw`
    UPDATE aquaflow.new_connection_applications
    SET customer_id=${customerId.data}, status='CUSTOMER_CREATED', updated_at=NOW()
    WHERE connection_application_id=${applicationId.data} AND status='APPROVED'`;
  if (!changed) return res.status(409).json({ error: "Only an approved application can create/link a customer" });
  await recordActivity(applicationId.data, "CUSTOMER_CREATED", `Customer ${customerId.data} linked through the existing customer wizard`, currentUserId(req));
  res.json({ ok: true });
});
