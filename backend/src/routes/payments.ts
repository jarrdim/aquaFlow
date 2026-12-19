import { Prisma } from "@prisma/client";
import { createHash } from "crypto";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { isSystemAdmin, requireAuth, requireRole, requireRoleOrPermission, requireScopedPermission, SCOPED_STAFF_ROLES } from "../middleware/auth";
import {
  getMpesaC2bConfig,
  getMpesaConfig,
  parseMpesaDate,
  registerC2bUrls,
} from "../lib/mpesa";
import { initiateMpesaStk } from "../lib/mpesaStk";
import { readPaymentLinkToken } from "../lib/paymentLink";
import { applyExistingC2bNewConnectionPayment } from "../lib/newConnectionPayment";
import {
  billStateAfterReversal,
  paymentPersistenceError,
  planBillAllocations,
  validatePaymentSplits,
} from "../lib/paymentAllocation";

export const paymentsRouter = Router();

const c2bCallbackSchema = z.object({
  TransactionType: z.string().optional(),
  TransID: z.string().trim().min(1).max(100),
  TransTime: z.union([z.string(), z.number()]),
  TransAmount: z.coerce.number().positive().max(999_999_999),
  BusinessShortCode: z.union([z.string(), z.number()]),
  BillRefNumber: z.string().trim().min(1).max(100),
  InvoiceNumber: z.string().optional(),
  OrgAccountBalance: z.union([z.string(), z.number()]).optional(),
  ThirdPartyTransID: z.string().optional(),
  MSISDN: z.union([z.string(), z.number()]).optional(),
  FirstName: z.string().optional(),
  MiddleName: z.string().optional(),
  LastName: z.string().optional(),
});

function c2bCallbackAuthorized(req: any, kind: "validation" | "confirmation") {
  const dedicated = kind === "validation"
    ? process.env.MPESA_C2B_VALIDATION_TOKEN
    : process.env.MPESA_C2B_CONFIRMATION_TOKEN;
  const expected = (dedicated ?? process.env.MPESA_C2B_CALLBACK_TOKEN ?? process.env.MPESA_CALLBACK_TOKEN)?.trim();
  return Boolean(expected && req.query.token === expected);
}

function c2bShortCodeMatches(value: string | number) {
  const expected = (process.env.MPESA_C2B_SHORTCODE ?? process.env.MPESA_SHORTCODE ?? process.env.MPESA_SHORT_CODE)?.trim();
  return Boolean(expected && String(value).trim() === expected);
}

function c2bPayerName(body: z.infer<typeof c2bCallbackSchema>) {
  return [body.FirstName, body.MiddleName, body.LastName]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ")
    .slice(0, 200) || undefined;
}

function boundedC2bText(value: string | number | undefined, maximum: number) {
  const text = value == null ? "" : String(value).trim();
  return text ? text.slice(0, maximum) : undefined;
}

function publicCallbackUrl(value: string) {
  const url = new URL(value);
  url.search = "";
  url.hash = "";
  return url.toString();
}

function c2bConfigurationFingerprint(config: ReturnType<typeof getMpesaC2bConfig>) {
  return createHash("sha256")
    .update(JSON.stringify({
      environment: config.environment,
      shortCode: config.shortCode,
      validationUrl: config.validationUrl,
      confirmationUrl: config.confirmationUrl,
      responseType: config.responseType,
    }))
    .digest("hex");
}

function c2bAccountCandidates(reference: string) {
  const raw = reference.trim();
  const withoutPrefix = raw.replace(/^ACC[-\s]*/i, "").trim();
  const candidates = [raw, withoutPrefix, `ACC-${withoutPrefix}`];
  if (/^\d{1,4}$/.test(withoutPrefix)) {
    candidates.push(`ACC-${withoutPrefix.padStart(5, "0")}`);
  }
  return [...new Set(candidates.filter(Boolean))];
}

function findC2bAccount(
  database: Prisma.TransactionClient | typeof prisma,
  reference: string,
) {
  return database.customerAccount.findFirst({
    where: {
      OR: c2bAccountCandidates(reference).map((accountNumber) => ({
        accountNumber: { equals: accountNumber, mode: "insensitive" as const },
      })),
    },
  });
}

async function findC2bReconnectionRequest(
  database: Prisma.TransactionClient | typeof prisma,
  reference: string,
) {
  const rows = await database.$queryRaw<any[]>(Prisma.sql`
    SELECT r.reconnection_request_id AS "reconnectionRequestId",r.request_number AS "requestNumber",
      r.account_id AS "accountId",r.reconnection_fee AS "reconnectionFee",
      r.fee_payment_status AS "feePaymentStatus",r.status,
      ca.account_number AS "accountNumber"
    FROM aquaflow.reconnection_requests r
    JOIN aquaflow.customer_accounts ca ON ca.account_id=r.account_id
    WHERE UPPER(r.request_number)=UPPER(${reference.trim()})
      AND r.status IN ('SUBMITTED','APPROVED','WORK_ORDER_CREATED')
    ORDER BY r.created_at DESC LIMIT 1`);
  return rows[0] ?? null;
}

async function findC2bNewConnectionApplication(
  database: Prisma.TransactionClient | typeof prisma,
  reference: string,
) {
  const rows = await database.$queryRaw<any[]>(Prisma.sql`
    SELECT connection_application_id AS "connectionApplicationId",
      application_number AS "applicationNumber", quotation_total AS "quotationTotal",
      amount_paid AS "amountPaid", status
    FROM aquaflow.new_connection_applications
    WHERE UPPER(application_number)=UPPER(${reference.trim()})
      AND status IN ('QUOTED','PARTIALLY_PAID')
    ORDER BY created_at DESC LIMIT 1`);
  return rows[0] ?? null;
}

// PayBill validation is deliberately read-only. Confirmation is the source of
// truth and remains capable of preserving an unmatched payment in suspense.
paymentsRouter.post(["/c2b/validation", "/mpesa/c2b/validation"], async (req, res, next) => {
  if (!c2bCallbackAuthorized(req, "validation")) {
    console.warn("Rejected unauthorized C2B validation callback", {
      shortCode: req.body?.BusinessShortCode,
      transactionId: req.body?.TransID,
    });
    return res.status(401).json({ ResultCode: "C2B00012", ResultDesc: "Unauthorized callback" });
  }
  const parsed = c2bCallbackSchema.safeParse(req.body);
  if (!parsed.success || !c2bShortCodeMatches(parsed.data.BusinessShortCode))
    return res.json({ ResultCode: "C2B00012", ResultDesc: "Invalid transaction details" });
  try {
    const reconnection = await findC2bReconnectionRequest(prisma, parsed.data.BillRefNumber);
    if (reconnection) {
      if (reconnection.feePaymentStatus === "PAID") return res.json({ ResultCode: "C2B00013", ResultDesc: "Reconnection fee already paid" });
      if (Number(parsed.data.TransAmount) !== Number(reconnection.reconnectionFee)) {
        return res.json({ ResultCode: "C2B00013", ResultDesc: `Pay the exact reconnection fee of KSh ${Number(reconnection.reconnectionFee).toFixed(2)}` });
      }
      return res.json({ ResultCode: 0, ResultDesc: "Accepted" });
    }
    const connection = await findC2bNewConnectionApplication(prisma, parsed.data.BillRefNumber);
    if (connection) {
      const outstanding = Number(connection.quotationTotal) - Number(connection.amountPaid);
      if (Number(parsed.data.TransAmount) > outstanding + 0.009)
        return res.json({ ResultCode: "C2B00013", ResultDesc: `Amount exceeds the connection balance of KSh ${outstanding.toFixed(2)}` });
      return res.json({ ResultCode: 0, ResultDesc: "Accepted" });
    }
    const account = await findC2bAccount(prisma, parsed.data.BillRefNumber);
    return res.json(account
      ? { ResultCode: 0, ResultDesc: "Accepted" }
      : { ResultCode: "C2B00011", ResultDesc: "Invalid account number" });
  } catch (error) {
    next(error);
  }
});

paymentsRouter.post(["/c2b/confirmation", "/mpesa/c2b/confirmation"], async (req, res, next) => {
  if (!c2bCallbackAuthorized(req, "confirmation")) {
    console.warn("Rejected unauthorized C2B confirmation callback", {
      shortCode: req.body?.BusinessShortCode,
      transactionId: req.body?.TransID,
    });
    return res.status(401).json({ ResultCode: "C2B00012", ResultDesc: "Unauthorized callback" });
  }
  const parsed = c2bCallbackSchema.safeParse(req.body);
  if (!parsed.success || !c2bShortCodeMatches(parsed.data.BusinessShortCode))
    return res.status(400).json({ ResultCode: "C2B00012", ResultDesc: "Invalid transaction details" });
  const body = parsed.data;
  const transactionReference = body.TransID.trim().slice(0, 100);
  const customerReference = body.BillRefNumber.trim().slice(0, 100);
  const paymentDate = parseMpesaDate(body.TransTime);
  try {
    const existing = await prisma.payment.findUnique({ where: { transactionReference } });
    if (existing) return res.json({ ResultCode: 0, ResultDesc: "Accepted" });

    await prisma.$transaction(async (tx) => {
      const channel = await tx.paymentChannel.findFirst({
        where: {
          status: "ACTIVE",
          OR: [
            { channelCode: "MPESA" },
            { channelName: { equals: "MPESA", mode: "insensitive" } },
          ],
        },
      });
      if (!channel)
        throw Object.assign(new Error("Active M-Pesa payment channel is not configured"), { status: 503 });
      const reconnection = await findC2bReconnectionRequest(tx, customerReference);
      const reconnectionAmountMatches = reconnection &&
        Number(body.TransAmount) === Number(reconnection.reconnectionFee) &&
        reconnection.feePaymentStatus !== "PAID";
      const connection = reconnectionAmountMatches
        ? null
        : await findC2bNewConnectionApplication(tx, customerReference);
      const connectionOutstanding = connection
        ? Number(connection.quotationTotal) - Number(connection.amountPaid)
        : 0;
      const connectionAmountMatches = Boolean(connection && Number(body.TransAmount) <= connectionOutstanding + 0.009);
      const account = reconnectionAmountMatches
        ? await tx.customerAccount.findUnique({ where: { accountId: BigInt(reconnection.accountId) } })
        : connectionAmountMatches ? null : await findC2bAccount(tx, customerReference);
      const payment = await tx.payment.create({
        data: {
          transactionReference,
          accountId: account?.accountId,
          channelId: channel.channelId,
          payerName: c2bPayerName(body),
          payerPhone: boundedC2bText(body.MSISDN, 30),
          amount: body.TransAmount,
          paymentDate,
          valueDate: new Date(Date.UTC(paymentDate.getUTCFullYear(), paymentDate.getUTCMonth(), paymentDate.getUTCDate())),
          customerReference,
          paymentType: reconnectionAmountMatches
            ? "RECONNECTION_FEE"
            : connectionAmountMatches ? "NEW_CONNECTION_FEE" : "BILL_PAYMENT",
          remarks: reconnectionAmountMatches
            ? `M-Pesa PayBill reconnection fee for ${reconnection.requestNumber}`
            : connectionAmountMatches
              ? `M-Pesa PayBill new connection payment for ${connection.applicationNumber}`
              : "M-Pesa PayBill C2B payment",
          matchingStatus: reconnectionAmountMatches ? "MATCHED" : "UNMATCHED",
          paymentStatus: reconnectionAmountMatches ? "POSTED" : "RECEIVED",
          unallocatedAmount: reconnectionAmountMatches ? 0 : body.TransAmount,
          ...(reconnectionAmountMatches ? { postedAt: new Date() } : {}),
          externalPayload: req.body,
        },
      });

      if (connectionAmountMatches) {
        await applyExistingC2bNewConnectionPayment(tx, {
          applicationId: BigInt(connection.connectionApplicationId),
          applicationNumber: String(connection.applicationNumber),
          quotationTotal: connection.quotationTotal,
          amountPaid: connection.amountPaid,
          paymentId: payment.paymentId,
          transactionReference,
          amount: Number(body.TransAmount),
          actor: null,
          now: paymentDate,
        });
      } else if (account && reconnectionAmountMatches) {
        const receipt = await tx.receipt.create({
          data: {
            receiptNumber: `RCT-${new Date().getFullYear()}-${String(payment.paymentId).padStart(6, "0")}`,
            paymentId: payment.paymentId,
            accountId: account.accountId,
            amount: body.TransAmount,
          },
        });
        await tx.$executeRaw`UPDATE aquaflow.reconnection_requests
          SET fee_payment_status='PAID',fee_payment_id=${payment.paymentId},fee_paid_at=NOW(),updated_at=NOW()
          WHERE reconnection_request_id=${reconnection.reconnectionRequestId}`;
        await tx.paymentEvent.create({
          data: {
            paymentId: payment.paymentId,
            eventType: "MPESA_C2B_RECONNECTION_FEE_POSTED",
            previousStatus: "RECEIVED", newStatus: "POSTED",
            details: `PayBill ${transactionReference}; reconnection fee KSh ${Number(body.TransAmount).toFixed(2)}`,
            metadata: { receiptId: String(receipt.receiptId), customerReference, reconnectionRequestId: String(reconnection.reconnectionRequestId) },
          },
        });
      } else if (account) {
        const allocation = await allocate(tx, payment, account.accountId, null);
        const receipt = await tx.receipt.create({
          data: {
            receiptNumber: `RCT-${new Date().getFullYear()}-${String(payment.paymentId).padStart(6, "0")}`,
            paymentId: payment.paymentId,
            accountId: account.accountId,
            amount: body.TransAmount,
          },
        });
        await tx.paymentEvent.create({
          data: {
            paymentId: payment.paymentId,
            eventType: "MPESA_C2B_PAYMENT_POSTED",
            previousStatus: "RECEIVED",
            newStatus: "POSTED",
            details: `PayBill ${transactionReference}; KSh ${allocation.allocated.toFixed(2)} allocated`,
            metadata: { receiptId: String(receipt.receiptId), customerReference },
          },
        });
      } else {
        await tx.suspensePayment.create({
          data: {
            paymentId: payment.paymentId,
            suspenseReason: "PayBill account number did not match a customer account",
            receivedReference: customerReference,
          },
        });
        await tx.paymentEvent.create({
          data: {
            paymentId: payment.paymentId,
            eventType: "MPESA_C2B_PAYMENT_UNMATCHED",
            newStatus: "UNMATCHED",
            details: `Unmatched PayBill account number ${customerReference}`,
          },
        });
      }
    });
    return res.json({ ResultCode: 0, ResultDesc: "Accepted" });
  } catch (error: any) {
    // Daraja retries callbacks. Treat a concurrent retry as successful only
    // after verifying that the transaction reference now exists.
    if (error?.code === "P2002") {
      const duplicate = await prisma.payment.findUnique({ where: { transactionReference } });
      if (duplicate) return res.json({ ResultCode: 0, ResultDesc: "Accepted" });
    }
    if (error?.code === "P2000") {
      console.error("C2B payment text exceeded the production database column", {
        transactionReferenceLength: transactionReference.length,
        customerReferenceLength: customerReference.length,
        payerNameLength: c2bPayerName(body)?.length ?? 0,
        payerPhoneLength: boundedC2bText(body.MSISDN, 30)?.length ?? 0,
      });
    }
    next(error);
  }
});

// Daraja calls this endpoint directly, so it must remain outside JWT authentication.
// The CheckoutRequestID and unique M-Pesa receipt protect the financial posting path
// against spoofed, duplicate and retried callbacks.
paymentsRouter.post("/mpesa/callback", async (req, res, next) => {
  const expectedToken = process.env.MPESA_CALLBACK_TOKEN?.trim();
  if (expectedToken && req.query.token !== expectedToken)
    return res
      .status(401)
      .json({ ResultCode: 1, ResultDesc: "Unauthorized callback" });
  const callback = req.body?.Body?.stkCallback;
  if (!callback?.CheckoutRequestID)
    return res
      .status(400)
      .json({ ResultCode: 1, ResultDesc: "Invalid callback" });
  try {
    const request = await prisma.mpesaStkRequest.findUnique({
      where: { checkoutRequestId: String(callback.CheckoutRequestID) },
    });
    // Acknowledge unknown or already processed callbacks without creating money.
    if (
      !request ||
      ["COMPLETED", "FAILED", "CANCELLED"].includes(request.status)
    )
      return res.json({ ResultCode: 0, ResultDesc: "Accepted" });
    const resultCode = Number(callback.ResultCode);
    if (resultCode !== 0) {
      await prisma.mpesaStkRequest.update({
        where: { stkRequestId: request.stkRequestId },
        data: {
          status: resultCode === 1032 ? "CANCELLED" : "FAILED",
          resultCode,
          resultDescription: String(
            callback.ResultDesc ?? "M-Pesa request failed",
          ),
          callbackPayload: req.body,
          completedAt: new Date(),
          updatedAt: new Date(),
        },
      });
      if (request.purposeType === "RECONNECTION_FEE" && request.purposeReference) {
        await prisma.$executeRaw`
          UPDATE aquaflow.reconnection_requests
          SET fee_payment_status='UNPAID', updated_at=NOW()
          WHERE request_number=${request.purposeReference} AND fee_payment_status='PENDING'`;
      }
      if (request.purposeType === "NEW_CONNECTION_FEE" && request.purposeReference) {
        await prisma.$executeRaw`
          UPDATE aquaflow.new_connection_applications
          SET updated_at=NOW()
          WHERE application_number=${request.purposeReference}`;
      }
      return res.json({ ResultCode: 0, ResultDesc: "Accepted" });
    }
    const items = Array.isArray(callback.CallbackMetadata?.Item)
      ? callback.CallbackMetadata.Item
      : [];
    const value = (key: string) =>
      items.find((item: any) => item?.Name === key)?.Value;
    const receiptNumber = String(value("MpesaReceiptNumber") ?? "").trim();
    const paidAmount = Number(value("Amount"));
    const phoneNumber = String(value("PhoneNumber") ?? request.phoneNumber);
    const transactionDate = parseMpesaDate(value("TransactionDate"));
    if (!receiptNumber || !Number.isFinite(paidAmount) || paidAmount <= 0)
      throw Object.assign(
        new Error("Successful M-Pesa callback is missing receipt details"),
        { status: 400 },
      );
    if (Math.abs(paidAmount - Number(request.amount)) >= 0.01)
      throw Object.assign(
        new Error(
          "M-Pesa callback amount does not match the initiated request",
        ),
        { status: 409 },
      );

    await prisma.$transaction(async (tx) => {
      const locked = await tx.mpesaStkRequest.findUniqueOrThrow({
        where: { stkRequestId: request.stkRequestId },
      });
      if (locked.status === "COMPLETED") return;
      const existing = await tx.payment.findUnique({
        where: { transactionReference: receiptNumber },
      });
      if (existing) {
        await tx.mpesaStkRequest.update({
          where: { stkRequestId: request.stkRequestId },
          data: {
            paymentId: existing.paymentId,
            status: "COMPLETED",
            resultCode: 0,
            resultDescription: String(callback.ResultDesc ?? "Completed"),
            mpesaReceiptNumber: receiptNumber,
            transactionDate,
            callbackPayload: req.body,
            completedAt: new Date(),
            updatedAt: new Date(),
          },
        });
        if (locked.purposeType === "RECONNECTION_FEE" && locked.purposeReference) {
          await tx.$executeRaw`
            UPDATE aquaflow.reconnection_requests
            SET fee_payment_status='PAID', fee_payment_id=${existing.paymentId},
              fee_paid_at=COALESCE(fee_paid_at, NOW()), updated_at=NOW()
            WHERE request_number=${locked.purposeReference}`;
        }
        if (locked.purposeType === "NEW_CONNECTION_FEE" && locked.purposeReference) {
          await tx.$executeRaw`
            UPDATE aquaflow.new_connection_applications
            SET amount_paid=GREATEST(amount_paid, ${Number(locked.amount)}),
              payment_reference=${receiptNumber},
              status=CASE WHEN ${Number(locked.amount)} >= quotation_total THEN 'PAID' ELSE 'PARTIALLY_PAID' END,
              updated_at=NOW()
            WHERE application_number=${locked.purposeReference}`;
        }
        return;
      }
      const channel = await tx.paymentChannel.findFirst({
        where: {
          OR: [
            { channelCode: "MPESA" },
            { channelName: { equals: "MPESA", mode: "insensitive" } },
          ],
        },
      });
      if (!channel || channel.status !== "ACTIVE")
        throw Object.assign(
          new Error("Active M-Pesa payment channel is not configured"),
          { status: 409 },
        );
      const isPurposePayment = ["RECONNECTION_FEE", "NEW_CONNECTION_FEE"].includes(request.purposeType);
      const account = request.accountId
        ? await tx.customerAccount.findUniqueOrThrow({ where: { accountId: request.accountId } })
        : null;
      if (!account && !isPurposePayment) {
        throw Object.assign(new Error("A customer account is required for this payment"), { status: 409 });
      }
      const payment = await tx.payment.create({
        data: {
          transactionReference: receiptNumber,
          accountId: account?.accountId ?? null,
          channelId: channel.channelId,
          amount: paidAmount,
          paymentDate: transactionDate,
          valueDate: new Date(
            Date.UTC(
              transactionDate.getUTCFullYear(),
              transactionDate.getUTCMonth(),
              transactionDate.getUTCDate(),
            ),
          ),
          payerPhone: phoneNumber,
          customerReference: request.purposeReference ?? account?.accountNumber,
          paymentType: request.purposeType,
          remarks: request.purposeType === "RECONNECTION_FEE"
            ? `M-Pesa reconnection fee for ${request.purposeReference}`
            : request.purposeType === "NEW_CONNECTION_FEE"
              ? `M-Pesa new connection payment for ${request.purposeReference}`
              : "M-Pesa Express STK Push",
          matchingStatus: "UNMATCHED",
          paymentStatus: "RECEIVED",
          unallocatedAmount: paidAmount,
          externalPayload: req.body,
          receivedBy: request.initiatedBy,
        },
      });
      const allocation = isPurposePayment
        ? { allocated: 0, remaining: 0, matchingStatus: "MATCHED" }
        : await allocate(tx, payment, account!.accountId, request.initiatedBy);
      if (isPurposePayment) {
        await tx.payment.update({
          where: { paymentId: payment.paymentId },
          data: {
            matchingStatus: "MATCHED",
            paymentStatus: "POSTED",
            unallocatedAmount: 0,
            postedAt: new Date(),
            updatedAt: new Date(),
          },
        });
        if (request.purposeType === "RECONNECTION_FEE") {
          await tx.$executeRaw`
            UPDATE aquaflow.reconnection_requests
            SET fee_payment_status='PAID', fee_payment_id=${payment.paymentId},
              fee_paid_at=NOW(), updated_at=NOW()
            WHERE request_number=${request.purposeReference}`;
        } else {
          await tx.$executeRaw`
            UPDATE aquaflow.new_connection_applications
            SET amount_paid=amount_paid + ${paidAmount}, payment_reference=${receiptNumber},
              status=CASE WHEN amount_paid + ${paidAmount} >= quotation_total THEN 'PAID' ELSE 'PARTIALLY_PAID' END,
              updated_at=NOW()
            WHERE application_number=${request.purposeReference}`;
          await tx.$executeRaw`
            INSERT INTO aquaflow.new_connection_activities
              (connection_application_id, activity_type, notes, performed_by)
            SELECT connection_application_id, 'MPESA_PAYMENT',
              ${`M-Pesa payment ${receiptNumber}: KSh ${paidAmount.toFixed(2)}`}, NULL
            FROM aquaflow.new_connection_applications
            WHERE application_number=${request.purposeReference}`;
        }
      }
      const receipt = await tx.receipt.create({
        data: {
          receiptNumber: `RCT-${new Date().getFullYear()}-${String(payment.paymentId).padStart(6, "0")}`,
          paymentId: payment.paymentId,
          accountId: account?.accountId ?? null,
          amount: paidAmount,
          issuedBy: request.initiatedBy,
        },
      });
      await tx.paymentEvent.create({
        data: {
          paymentId: payment.paymentId,
          eventType: "MPESA_STK_PAYMENT_POSTED",
          previousStatus: "RECEIVED",
          newStatus: "POSTED",
          details: request.purposeType === "RECONNECTION_FEE"
            ? `M-Pesa Express ${receiptNumber}; reconnection fee ${request.purposeReference}`
            : request.purposeType === "NEW_CONNECTION_FEE"
              ? `M-Pesa Express ${receiptNumber}; new connection ${request.purposeReference}`
              : `M-Pesa Express ${receiptNumber}; KSh ${allocation.allocated.toFixed(2)} allocated`,
          performedBy: request.initiatedBy,
          metadata: {
            stkRequestId: String(request.stkRequestId),
            checkoutRequestId: request.checkoutRequestId,
            receiptId: String(receipt.receiptId),
          },
        },
      });
      await tx.mpesaStkRequest.update({
        where: { stkRequestId: request.stkRequestId },
        data: {
          paymentId: payment.paymentId,
          status: "COMPLETED",
          resultCode: 0,
          resultDescription: String(callback.ResultDesc ?? "Completed"),
          mpesaReceiptNumber: receiptNumber,
          transactionDate,
          callbackPayload: req.body,
          completedAt: new Date(),
          updatedAt: new Date(),
        },
      });
    });
    res.json({ ResultCode: 0, ResultDesc: "Accepted" });
  } catch (e) {
    next(e);
  }
});

// Public, token-scoped payment page endpoints. The encrypted token binds every
// request to one account and approved notice, so no staff session is required.
// Disconnected and suspended accounts must remain payable: clearing their debt
// is part of the path back to active service. Closed and pending accounts are
// deliberately excluded from public collection.
const publicPaymentAccountStatuses = new Set(["ACTIVE", "SUSPENDED", "DISCONNECTED"]);
function isPubliclyPayableAccount<T extends { accountStatus: string }>(account: T | null): account is T {
  return Boolean(account && publicPaymentAccountStatuses.has(account.accountStatus));
}

paymentsRouter.get("/public-link/:token", async (req, res, next) => {
  try {
    const payload = readPaymentLinkToken(req.params.token);
    if (payload.connectionApplicationId) {
      const application = await prisma.newConnectionApplication.findUnique({
        where: { connectionApplicationId: BigInt(payload.connectionApplicationId) },
      });
      if (!application || application.applicationNumber.toUpperCase() !== payload.purposeReference.toUpperCase())
        return res.status(404).json({ error: "Connection quotation not found" });
      if (application.phoneNumber !== payload.recipientPhone)
        return res.status(410).json({ error: "This payment link was replaced after the contact phone changed" });
      const outstanding = Math.max(0, Number(application.quotationTotal) - Number(application.amountPaid));
      if (application.status === "PAID" || outstanding <= 0)
        return res.status(410).json({ error: "This connection quotation has been fully paid" });
      if (!["QUOTED", "PARTIALLY_PAID"].includes(application.status))
        return res.status(404).json({ error: "Connection quotation is not available for payment" });
      return res.json({
        paymentKind: "NEW_CONNECTION",
        accountNumber: application.applicationNumber,
        purposeReference: application.applicationNumber,
        customerName: application.applicantName,
        phoneNumber: application.phoneNumber,
        outstandingBalance: outstanding,
        quotationTotal: Number(application.quotationTotal),
        amountPaid: Number(application.amountPaid),
        paybillNumber: (process.env.MPESA_C2B_SHORTCODE ?? process.env.MPESA_SHORTCODE ?? process.env.MPESA_SHORT_CODE ?? "823496").trim(),
        expiresAt: payload.expiresAt,
      });
    }
    const [account, notice] = await Promise.all([
      prisma.customerAccount.findUnique({
        where: { accountId: BigInt(payload.accountId!) },
        include: { customer: true },
      }),
      payload.noticeId
        ? prisma.debtNotice.findFirst({
            where: {
              noticeId: BigInt(payload.noticeId),
              accountId: BigInt(payload.accountId),
              noticeStatus: "APPROVED",
            },
          })
        : Promise.resolve(null),
    ]);
    if (!isPubliclyPayableAccount(account))
      return res.status(404).json({ error: "Payable customer account not found" });
    if (payload.noticeId && !notice)
      return res.status(404).json({ error: "Approved payment notice not found" });
    res.json({
      accountNumber: account.accountNumber,
      customerName:
        account.customer.organizationName ||
        [account.customer.firstName, account.customer.middleName, account.customer.lastName]
          .filter(Boolean)
          .join(" "),
      phoneNumber: account.customer.phoneNumber,
      outstandingBalance: Number(account.currentBalance),
      noticeNumber: notice?.noticeNumber,
      paymentDeadline: notice?.paymentDeadline,
      expiresAt: payload.expiresAt,
    });
  } catch (error: any) {
    if (error.status)
      return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

paymentsRouter.post("/public-link/:token/stk", async (req, res, next) => {
  const parsed = z.object({
    phoneNumber: z.string().trim().min(9).max(20),
    amount: z.coerce.number().int().positive().max(250_000),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  try {
    const payload = readPaymentLinkToken(req.params.token);
    if (payload.connectionApplicationId) {
      const application = await prisma.newConnectionApplication.findUnique({
        where: { connectionApplicationId: BigInt(payload.connectionApplicationId) },
      });
      if (!application || application.applicationNumber.toUpperCase() !== payload.purposeReference.toUpperCase())
        return res.status(404).json({ error: "Connection quotation not found" });
      if (application.phoneNumber !== payload.recipientPhone)
        return res.status(410).json({ error: "This payment link was replaced after the contact phone changed" });
      const outstanding = Math.max(0, Number(application.quotationTotal) - Number(application.amountPaid));
      if (application.status === "PAID" || outstanding <= 0)
        return res.status(410).json({ error: "This connection quotation has been fully paid" });
      if (!["QUOTED", "PARTIALLY_PAID"].includes(application.status))
        return res.status(409).json({ error: "This connection quotation is not awaiting payment" });
      if (parsed.data.amount > outstanding + 0.009)
        return res.status(400).json({ error: `Amount cannot exceed the connection balance of KSh ${outstanding.toLocaleString()}` });
      const row = await initiateMpesaStk({
        account: application.accountId ? await prisma.customerAccount.findUnique({ where: { accountId: application.accountId } }) : null,
        phoneNumber: parsed.data.phoneNumber,
        amount: parsed.data.amount,
        initiatedBy: null,
        accountReference: application.applicationNumber,
        description: "Samdamte new connection payment",
        purposeType: "NEW_CONNECTION_FEE",
        purposeReference: application.applicationNumber,
      });
      return res.status(201).json({
        stkRequestId: row.stkRequestId.toString(),
        status: row.status,
        customerMessage: row.customerMessage,
      });
    }
    const account = await prisma.customerAccount.findUnique({
      where: { accountId: BigInt(payload.accountId!) },
    });
    if (!isPubliclyPayableAccount(account))
      return res.status(404).json({ error: "Payable customer account not found" });
    if (payload.noticeId) {
      const approvedNotice = await prisma.debtNotice.count({
        where: {
          noticeId: BigInt(payload.noticeId),
          accountId: account.accountId,
          noticeStatus: "APPROVED",
        },
      });
      if (!approvedNotice)
        return res.status(404).json({ error: "Approved payment notice not found" });
    }
    const balance = Math.max(0, Math.ceil(Number(account.currentBalance)));
    if (!balance) return res.status(409).json({ error: "This account has no outstanding balance" });
    if (parsed.data.amount > balance)
      return res.status(400).json({ error: `Amount cannot exceed the current balance of KSh ${balance.toLocaleString()}` });
    const row = await initiateMpesaStk({
      account,
      phoneNumber: parsed.data.phoneNumber,
      amount: parsed.data.amount,
      initiatedBy: null,
      description: "Samdamte water account payment",
    });
    res.status(201).json({
      stkRequestId: row.stkRequestId.toString(),
      status: row.status,
      customerMessage: row.customerMessage,
    });
  } catch (error: any) {
    if (error.status)
      return res.status(error.status).json({ error: error.message, ...(error.stkRequestId ? { stkRequestId: String(error.stkRequestId) } : {}) });
    next(error);
  }
});

paymentsRouter.get("/public-link/:token/stk/:id", async (req, res, next) => {
  try {
    const payload = readPaymentLinkToken(req.params.token);
    if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: "Invalid payment request" });
    const row = await prisma.mpesaStkRequest.findFirst({
      where: payload.connectionApplicationId ? {
        stkRequestId: BigInt(req.params.id),
        purposeType: "NEW_CONNECTION_FEE",
        purposeReference: payload.purposeReference,
      } : {
        stkRequestId: BigInt(req.params.id),
        accountId: BigInt(payload.accountId!),
      },
      include: { payment: { include: { receipt: true } } },
    });
    if (!row) return res.status(404).json({ error: "Payment request not found" });
    res.json({
      stkRequestId: row.stkRequestId.toString(),
      status: row.status,
      resultDescription: row.resultDescription,
      mpesaReceiptNumber: row.mpesaReceiptNumber,
      receiptNumber: row.payment?.receipt?.receiptNumber,
    });
  } catch (error: any) {
    if (error.status)
      return res.status(error.status).json({ error: error.message });
    next(error);
  }
});

paymentsRouter.use(requireAuth);
paymentsRouter.use((req, res, next) => {
  const path = req.path;
  let permissions: string[];
  if (path.startsWith("/unmatched") || /^\/\d+\/allocate$/.test(path)) {
    permissions = [req.method === "GET" ? "PAYMENT_UNMATCHED_VIEW" : "PAYMENT_UNMATCHED_MANAGE"];
  } else if (path.startsWith("/dashboard/")) {
    permissions = ["PAYMENT_DASHBOARD_VIEW"];
  } else if (path.startsWith("/mpesa/c2b")) {
    permissions = ["PAYMENT_C2B_MANAGE"];
  } else if (path.startsWith("/channels") && req.method !== "GET") {
    permissions = ["PAYMENT_CHANNEL_MANAGE"];
  } else if (path.startsWith("/accounts") || (path === "/channels" && req.method === "GET")) {
    permissions = ["PAYMENT_OPERATIONS", "PAYMENT_UNMATCHED_VIEW"];
  } else {
    permissions = ["PAYMENT_OPERATIONS"];
  }
  return requireScopedPermission(SCOPED_STAFF_ROLES, permissions)(req, res, next);
});
const id = z.coerce.bigint().positive();
const amount = z.coerce.number().positive().max(999_999_999);
const staff = requireRoleOrPermission(
  ["SYSTEM_ADMIN", "FINANCE_MANAGER", "CASHIER", "ACCOUNTANT"],
  ["PAYMENT_OPERATIONS"],
);
const checker = requireRoleOrPermission(
  ["SYSTEM_ADMIN", "FINANCE_MANAGER", "ACCOUNTANT"],
  ["PAYMENT_OPERATIONS"],
);
const unmatchedManager = requireRoleOrPermission(
  ["SYSTEM_ADMIN", "FINANCE_MANAGER", "ACCOUNTANT"],
  ["PAYMENT_UNMATCHED_MANAGE"],
);
const unmatchedViewer = requireRoleOrPermission(
  ["SYSTEM_ADMIN", "FINANCE_MANAGER", "ACCOUNTANT"],
  ["PAYMENT_UNMATCHED_VIEW"],
);
const revenueDashboardViewer = requireRoleOrPermission(
  ["SYSTEM_ADMIN", "FINANCE_MANAGER", "CASHIER", "ACCOUNTANT", "AUDITOR"],
  ["PAYMENT_DASHBOARD_VIEW"],
);
const uid = (req: any) => (req.user?.userId ? BigInt(req.user.userId) : null);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const name = (customer: any) =>
  customer?.organizationName ||
  [customer?.firstName, customer?.middleName, customer?.lastName]
    .filter(Boolean)
    .join(" ");
const round = (value: number) =>
  Math.round((value + Number.EPSILON) * 100) / 100;
const historicalReceiptSchema = z.object({
  receipts: z.array(z.object({
    accountNumber: z.string().trim().min(1).max(50),
    transactionReference: z.string().trim().min(1).max(100),
    originalReference: z.string().trim().min(1).max(100).optional(),
    amount: z.coerce.number().positive().max(999_999_999),
    paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })).min(1).max(250),
});
function parse<T>(
  schema: z.ZodType<T>,
  value: unknown,
  res: any,
): T | undefined {
  const result = schema.safeParse(value);
  if (!result.success) {
    res.status(400).json({ error: result.error.flatten() });
    return;
  }
  return result.data;
}

paymentsRouter.post("/historical-receipts/import", requireRoleOrPermission(["SYSTEM_ADMIN", "FINANCE_MANAGER"], ["PAYMENT_OPERATIONS"]), async (req, res, next) => {
  const parsed = historicalReceiptSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const rows = parsed.data.receipts;
  const references = rows.map((row) => row.transactionReference);
  const duplicates = references.filter((reference, index) => references.indexOf(reference) !== index);
  if (duplicates.length) return res.status(409).json({ error: `Duplicate reference(s) in batch: ${[...new Set(duplicates)].join(", ")}` });
  try {
    const [accounts, existing] = await Promise.all([
      prisma.customerAccount.findMany({ where: { accountNumber: { in: rows.map((row) => row.accountNumber) } }, select: { accountId: true, accountNumber: true } }),
      prisma.payment.findMany({ where: { transactionReference: { in: references } }, select: { transactionReference: true } }),
    ]);
    const accountByNumber = new Map(accounts.map((account) => [account.accountNumber, account]));
    const missing = [...new Set(rows.map((row) => row.accountNumber).filter((number) => !accountByNumber.has(number)))];
    if (missing.length) return res.status(409).json({ error: `${missing.length} account(s) were not found: ${missing.join(", ")}` });
    const existingReferences = new Set(existing.map((payment) => payment.transactionReference));
    const newRows = rows.filter((row) => !existingReferences.has(row.transactionReference));
    const importer = uid(req);
    await prisma.$transaction(async (tx) => {
      const channel = await tx.paymentChannel.upsert({
        where: { channelCode: "LEGACY_MAJIWARE" },
        update: { status: "ACTIVE" },
        create: { channelCode: "LEGACY_MAJIWARE", channelName: "Legacy MajiWare Receipts", requiresReference: true, autoAllocation: false, receiptRequired: true, remarks: "Historical receipts migrated from MajiWare", status: "ACTIVE" },
      });
      for (const row of newRows) {
        const account = accountByNumber.get(row.accountNumber)!;
        const paymentDate = day(row.paymentDate);
        const payment = await tx.payment.create({ data: {
          transactionReference: row.transactionReference, accountId: account.accountId, channelId: channel.channelId,
          amount: row.amount, paymentDate, valueDate: paymentDate, customerReference: row.accountNumber,
          paymentType: "BILL_PAYMENT", remarks: `Historical MajiWare receipt ${row.originalReference ?? row.transactionReference}`,
          matchingStatus: "MATCHED", paymentStatus: "POSTED", unallocatedAmount: 0, postedAt: new Date(),
          reconciliationStatus: "UNRECONCILED", receivedBy: importer,
          externalPayload: { source: "MAJIWARE", originalReference: row.originalReference ?? row.transactionReference },
        } });
        await tx.customerAccount.update({ where: { accountId: account.accountId }, data: { currentBalance: { decrement: row.amount } } });
        await tx.receipt.create({ data: { receiptNumber: row.transactionReference, paymentId: payment.paymentId, accountId: account.accountId, amount: row.amount, issueDate: paymentDate, issuedBy: importer } });
        await tx.paymentEvent.create({ data: { paymentId: payment.paymentId, eventType: "HISTORICAL_RECEIPT_IMPORTED", newStatus: "POSTED", details: `Imported MajiWare receipt ${row.originalReference ?? row.transactionReference}`, performedBy: importer, metadata: { source: "MAJIWARE", originalReference: row.originalReference ?? row.transactionReference } } });
      }
    }, { timeout: 120_000 });
    res.json({ imported: newRows.length, skipped: rows.length - newRows.length });
  } catch (error) { next(error); }
});

const paymentInclude = {
  account: { include: { customer: true, category: true } },
  channel: true,
  receiver: true,
  allocations: {
    include: { bill: { include: { billingCycle: true } }, allocator: true },
    orderBy: { createdAt: "asc" as const },
  },
  receipt: true,
  reversals: {
    include: { requester: true, approver: true },
    orderBy: { createdAt: "desc" as const },
  },
  suspense: true,
  events: {
    include: { performer: true },
    orderBy: { createdAt: "desc" as const },
  },
} as const;

const paymentReportInclude = {
  ...paymentInclude,
  allocations: {
    include: {
      bill: { include: { billingCycle: true, items: true } },
      allocator: true,
    },
    orderBy: { createdAt: "asc" as const },
  },
} as const;

async function addSuggestedAccounts(payments: any[]) {
  const candidatesByPayment = new Map<string, string[]>();
  const candidateNumbers = new Set<string>();

  for (const payment of payments) {
    if (payment.accountId || !payment.customerReference) continue;
    const candidates = c2bAccountCandidates(payment.customerReference);
    candidatesByPayment.set(String(payment.paymentId), candidates);
    candidates.forEach((candidate) => candidateNumbers.add(candidate.toUpperCase()));
  }

  if (!candidateNumbers.size) {
    return payments.map((payment) => ({
      ...payment,
      customerName: name(payment.account?.customer),
      suggestedAccount: null,
    }));
  }

  const accounts = await prisma.customerAccount.findMany({
    where: {
      accountNumber: { in: [...candidateNumbers] },
    },
    include: { customer: true },
  });
  const accountsByNumber = new Map(
    accounts.map((account) => [account.accountNumber.toUpperCase(), account]),
  );

  return payments.map((payment) => {
    const candidates = candidatesByPayment.get(String(payment.paymentId)) ?? [];
    const account = candidates
      .map((candidate) => accountsByNumber.get(candidate.toUpperCase()))
      .find(Boolean);
    return {
      ...payment,
      customerName: name(payment.account?.customer),
      suggestedAccount: account
        ? { ...account, customerName: name(account.customer) }
        : null,
    };
  });
}

async function allocate(
  tx: any,
  payment: any,
  accountId: bigint,
  actor: bigint | null,
  prefetchedBills?: any[],
) {
  const bills = prefetchedBills ?? await loadAllocatableBills(tx, [accountId]);
  const plan = planBillAllocations(Number(payment.amount), bills);
  if (plan.allocations.length) {
    await tx.paymentAllocation.createMany({
      data: plan.allocations.map((item) => ({
        paymentId: payment.paymentId,
        billId: item.billId,
        allocatedAmount: item.amount,
        allocatedBy: actor,
      })),
    });
    const billChanges = plan.allocations.map((item) => Prisma.sql`
      (${item.billId}::bigint, ${item.paidAmount}::numeric, ${item.status}::text)
    `);
    await tx.$executeRaw(Prisma.sql`
      UPDATE aquaflow.bills AS bill
      SET paid_amount = changes.paid_amount,
          status = changes.status,
          updated_at = NOW()
      FROM (VALUES ${Prisma.join(billChanges)}) AS changes(bill_id, paid_amount, status)
      WHERE bill.bill_id = changes.bill_id
    `);
  }
  await tx.customerAccount.update({
    where: { accountId },
    data: {
      currentBalance: { decrement: Number(payment.amount) },
      updatedAt: new Date(),
    },
  });
  // Reaching this function means the payment has already been matched to a
  // verified customer account. A payment can have no bill allocation when the
  // account has no open bill; that remainder is valid account credit, not an
  // unmatched payment.
  const matchingStatus = "MATCHED";
  await tx.payment.update({
    where: { paymentId: payment.paymentId },
    data: {
      accountId,
      matchingStatus,
      paymentStatus: "POSTED",
      unallocatedAmount: plan.remaining,
      postedAt: new Date(),
      updatedAt: new Date(),
    },
  });
  return { allocated: plan.allocated, remaining: plan.remaining, matchingStatus };
}

async function loadAllocatableBills(tx: any, accountIds: bigint[]) {
  if (!accountIds.length) return [];
  await tx.$queryRaw(Prisma.sql`
    SELECT bill_id
    FROM aquaflow.bills
    WHERE account_id IN (${Prisma.join(accountIds)})
      AND status IN ('POSTED', 'PARTIALLY_PAID')
    ORDER BY bill_id
    FOR UPDATE
  `);
  return tx.bill.findMany({
    where: { accountId: { in: accountIds }, status: { in: ["POSTED", "PARTIALLY_PAID"] } },
    orderBy: [{ dueDate: "asc" }, { billId: "asc" }],
  });
}

paymentsRouter.get("/channels", async (_req, res, next) => {
  try {
    res.json(
      await prisma.paymentChannel.findMany({ orderBy: { channelName: "asc" } }),
    );
  } catch (e) {
    next(e);
  }
});

paymentsRouter.get("/unmatched/count", unmatchedViewer, async (_req, res, next) => {
  try {
    const count = await prisma.payment.count({
      where: {
        paymentStatus: "RECEIVED",
        matchingStatus: "UNMATCHED",
        accountId: null,
      },
    });
    res.json({ count });
  } catch (error) {
    next(error);
  }
});

// The allocation screen only needs unresolved receipts. Do not make it load the
// complete payment register (with allocations, reversals and audit events) and
// then filter thousands of records in the browser.
paymentsRouter.get("/unmatched", unmatchedViewer, async (_req, res, next) => {
  try {
    const rows = await prisma.payment.findMany({
      where: {
        paymentStatus: "RECEIVED",
        matchingStatus: "UNMATCHED",
        accountId: null,
      },
      include: {
        channel: true,
      },
      orderBy: [{ paymentDate: "desc" }, { paymentId: "desc" }],
    });
    res.json(await addSuggestedAccounts(rows));
  } catch (error) {
    next(error);
  }
});
paymentsRouter.post(
  "/channels",
  requireRole("SYSTEM_ADMIN", "FINANCE_MANAGER"),
  async (req, res, next) => {
    const data = parse(
      z.object({
        channelCode: z.string().trim().min(2).max(30),
        channelName: z.string().trim().min(2).max(100),
        requiresReference: z.boolean().default(true),
        accountIdentifier: z.string().max(100).optional(),
        bankName: z.string().max(120).optional(),
        branchName: z.string().max(120).optional(),
        bankAccountNumber: z.string().max(100).optional(),
        autoAllocation: z.boolean().default(true),
        receiptRequired: z.boolean().default(true),
        status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
        remarks: z.string().max(1000).optional(),
      }),
      req.body,
      res,
    );
    if (!data) return;
    try {
      res
        .status(201)
        .json(
          await prisma.paymentChannel.create({
            data: { ...data, channelCode: data.channelCode.toUpperCase() },
          }),
        );
    } catch (e) {
      next(e);
    }
  },
);
paymentsRouter.patch(
  "/channels/:id",
  requireRole("SYSTEM_ADMIN", "FINANCE_MANAGER"),
  async (req, res, next) => {
    const channelId = parse(id, req.params.id, res);
    if (!channelId) return;
    const data = parse(
      z.object({
        accountIdentifier: z.string().max(100).nullable().optional(),
        bankName: z.string().max(120).nullable().optional(),
        branchName: z.string().max(120).nullable().optional(),
        bankAccountNumber: z.string().max(100).nullable().optional(),
        autoAllocation: z.boolean().optional(),
        receiptRequired: z.boolean().optional(),
        status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
        remarks: z.string().max(1000).nullable().optional(),
      }),
      req.body,
      res,
    );
    if (!data) return;
    try {
      res.json(
        await prisma.paymentChannel.update({
          where: { channelId },
          data: { ...data, updatedAt: new Date() },
        }),
      );
    } catch (e) {
      next(e);
    }
  },
);

paymentsRouter.get("/accounts/count", async (_req, res, next) => {
  try {
    res.json({
      count: await prisma.customerAccount.count(),
    });
  } catch (error) {
    next(error);
  }
});

paymentsRouter.get("/accounts", async (req, res, next) => {
  try {
    const q = String(req.query.q ?? "").trim();
    const includeAll = String(req.query.includeAll ?? "").toLowerCase() === "true";
    const preferPaymentHistory =
      String(req.query.preferPaymentHistory ?? "").toLowerCase() === "true";
    const rows = await prisma.customerAccount.findMany({
      where: {
        ...(includeAll ? {} : { accountStatus: "ACTIVE" as const }),
        ...(q
          ? {
              OR: [
                { accountNumber: { contains: q, mode: "insensitive" } },
                {
                  customer: {
                    OR: [
                      { customerNumber: { contains: q, mode: "insensitive" } },
                      { firstName: { contains: q, mode: "insensitive" } },
                      { middleName: { contains: q, mode: "insensitive" } },
                      { lastName: { contains: q, mode: "insensitive" } },
                      {
                        organizationName: { contains: q, mode: "insensitive" },
                      },
                      { phoneNumber: { contains: q } },
                    ],
                  },
                },
              ],
            }
          : {}),
      },
      include: { customer: true },
      orderBy: { accountNumber: "asc" },
      // Record Payment requests the complete directory, including non-active
      // accounts. Other payment workflows remain restricted to active accounts.
      ...(q ? { take: 100 } : includeAll ? {} : { take: 20_000 }),
    });
    let orderedRows = rows;
    if (preferPaymentHistory && !q) {
      const latestPayment = await prisma.payment.findFirst({
        where: {
          accountId: { not: null },
          account: { accountStatus: "ACTIVE" },
        },
        orderBy: [{ paymentDate: "desc" }, { paymentId: "desc" }],
        select: { accountId: true },
      });
      if (latestPayment?.accountId) {
        const preferredId = latestPayment.accountId.toString();
        orderedRows = [...rows].sort((left, right) => {
          const leftPreferred = left.accountId.toString() === preferredId;
          const rightPreferred = right.accountId.toString() === preferredId;
          return Number(rightPreferred) - Number(leftPreferred);
        });
      }
    }
    res.json(
      orderedRows.map((a: any) => ({ ...a, customerName: name(a.customer) })),
    );
  } catch (e) {
    next(e);
  }
});

paymentsRouter.get("/mpesa/config", (_req, res) => {
  try {
    const config = getMpesaConfig();
    res.json({
      configured: true,
      environment: config.environment,
      shortCode: config.shortCode,
      callbackSecured: Boolean(config.callbackToken),
    });
  } catch (e: any) {
    res.json({
      configured: false,
      environment: process.env.MPESA_ENVIRONMENT ?? "sandbox",
      error: e.message,
    });
  }
});

paymentsRouter.get("/mpesa/c2b/config", async (_req, res, next) => {
  try {
    const config = getMpesaC2bConfig();
    const confirmedCallback = await prisma.payment.findFirst({
      where: {
        channel: {
          OR: [
            { channelCode: "MPESA" },
            { channelName: { equals: "MPESA", mode: "insensitive" } },
          ],
        },
        remarks: "M-Pesa PayBill C2B payment",
      },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    let registration = null;
    try {
      registration = await prisma.mpesaC2bRegistration.findUnique({
        where: { configurationFingerprint: c2bConfigurationFingerprint(config) },
      });
    } catch (error: any) {
      // Older deployments may have received working callbacks before the
      // registration-state migration was installed. Do not hide live config.
      if (error?.code !== "P2021") throw error;
    }
    const registered = Boolean(registration || confirmedCallback);
    res.json({
      configured: true,
      environment: config.environment,
      shortCode: config.shortCode,
      responseType: config.responseType,
      callbackSecured: Boolean(config.validationToken && config.confirmationToken),
      validationUrl: publicCallbackUrl(config.validationUrl),
      confirmationUrl: publicCallbackUrl(config.confirmationUrl),
      registered,
      registeredAt: registration?.registeredAt ?? confirmedCallback?.createdAt ?? null,
      registrationSource: registration ? "SAFARICOM_REGISTRATION" : confirmedCallback ? "CONFIRMED_CALLBACK" : null,
      registrationResponseCode: registration?.responseCode ?? null,
    });
  } catch (e: any) {
    if (!e?.status) return next(e);
    res.json({
      configured: false,
      environment: process.env.MPESA_ENVIRONMENT ?? "sandbox",
      error: e.message,
    });
  }
});

paymentsRouter.post(
  "/mpesa/c2b/register",
  requireRole("SYSTEM_ADMIN", "FINANCE_MANAGER"),
  async (req, res, next) => {
    try {
      const config = getMpesaC2bConfig();
      const response = await registerC2bUrls();
      const responseCode = String(response.ResponseCode ?? "");
      if (!["0", "00000000"].includes(responseCode)) {
        throw Object.assign(
          new Error(String(response.ResponseDescription ?? "Safaricom did not accept the C2B URLs")),
          { status: 502 },
        );
      }
      const registration = await prisma.mpesaC2bRegistration.upsert({
        where: { configurationFingerprint: c2bConfigurationFingerprint(config) },
        create: {
          configurationFingerprint: c2bConfigurationFingerprint(config),
          environment: config.environment,
          shortCode: config.shortCode,
          validationUrl: publicCallbackUrl(config.validationUrl),
          confirmationUrl: publicCallbackUrl(config.confirmationUrl),
          responseCode,
          responseDescription: boundedC2bText(response.ResponseDescription, 255),
          registeredBy: BigInt(req.user!.userId),
        },
        update: {
          responseCode,
          responseDescription: boundedC2bText(response.ResponseDescription, 255),
          registeredBy: BigInt(req.user!.userId),
          registeredAt: new Date(),
        },
      });
      res.json({ ...response, registered: true, registeredAt: registration.registeredAt });
    } catch (error: any) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      next(error);
    }
  },
);

paymentsRouter.get("/mpesa/stk", async (req, res, next) => {
  try {
    const accountId = req.query.accountId
      ? BigInt(String(req.query.accountId))
      : undefined;
    res.json(
      await prisma.mpesaStkRequest.findMany({
        where: accountId ? { accountId } : undefined,
        include: {
          account: { include: { customer: true } },
          payment: { include: { receipt: true } },
          initiator: true,
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    );
  } catch (e) {
    next(e);
  }
});

paymentsRouter.get("/mpesa/stk/:id", async (req, res, next) => {
  const stkRequestId = parse(id, req.params.id, res);
  if (!stkRequestId) return;
  try {
    const row = await prisma.mpesaStkRequest.findUnique({
      where: { stkRequestId },
      include: {
        account: { include: { customer: true } },
        payment: { include: { receipt: true } },
      },
    });
    if (!row) return res.status(404).json({ error: "STK request not found" });
    res.json(row);
  } catch (e) {
    next(e);
  }
});

paymentsRouter.post("/mpesa/stk", staff, async (req, res, next) => {
  const data = parse(
    z.object({
      accountId: id,
      phoneNumber: z.string().trim().max(20).optional(),
      amount: z.coerce.number().positive().max(250_000),
    }),
    req.body,
    res,
  );
  if (!data) return;
  try {
    const account = await prisma.customerAccount.findUnique({
      where: { accountId: data.accountId },
      include: { customer: true },
    });
    if (!account || !["ACTIVE", "SUSPENDED", "DISCONNECTED"].includes(account.accountStatus))
      return res
        .status(404)
        .json({ error: "Payable customer account not found" });
    const phoneNumber = String(
      data.phoneNumber || account.customer.phoneNumber || "",
    ).trim();
    if (phoneNumber.length < 9)
      return res.status(409).json({
        error: "The selected customer does not have a valid phone number",
      });
    const row = await initiateMpesaStk({
      account,
      phoneNumber,
      amount: data.amount,
      initiatedBy: uid(req),
    });
    res.status(201).json(row);
  } catch (e: any) {
    if (e.status)
      return res.status(e.status).json({
        error: e.message,
        ...(e.stkRequestId ? { stkRequestId: e.stkRequestId } : {}),
        ...(e.daraja ? { details: e.daraja } : {}),
      });
    next(e);
  }
});

paymentsRouter.get("/", async (req, res, next) => {
  try {
    const status = String(req.query.status ?? ""),
      channelId = req.query.channelId
        ? BigInt(String(req.query.channelId))
        : undefined,
      accountId = req.query.accountId
        ? BigInt(String(req.query.accountId))
        : undefined,
      zoneId = req.query.zoneId
        ? BigInt(String(req.query.zoneId))
        : undefined,
      q = String(req.query.search ?? ""),
      from = String(req.query.from ?? ""),
      to = String(req.query.to ?? "");
    const includeBillItems = req.query.includeBillItems === "true";
    const validDate = /^\d{4}-\d{2}-\d{2}$/;
    if ((from && !validDate.test(from)) || (to && !validDate.test(to)))
      return res.status(400).json({ error: "Valid from and to dates are required" });
    if (from && to && from > to)
      return res.status(400).json({ error: "From date cannot be after to date" });
    const toExclusive = to ? new Date(`${to}T00:00:00.000Z`) : undefined;
    toExclusive?.setUTCDate(toExclusive.getUTCDate() + 1);
    const valueDate: Prisma.DateTimeFilter | undefined = from || to
      ? {
          ...(from ? { gte: new Date(`${from}T00:00:00.000Z`) } : {}),
          ...(toExclusive ? { lt: toExclusive } : {}),
        }
      : undefined;
    const paginated = req.query.page !== undefined;
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(req.query.pageSize) || 50));
    let accountScope: Prisma.PaymentWhereInput | undefined;
    if (accountId) {
      const account = await prisma.customerAccount.findUnique({
        where: { accountId },
        select: { accountNumber: true },
      });
      const accountReferences = account
        ? Array.from(
            new Set([
              account.accountNumber,
              account.accountNumber.replace(/^ACC-/i, ""),
            ]),
          )
        : [];
      accountScope = {
        OR: [
          { accountId },
          { receipt: { is: { accountId } } },
          { allocations: { some: { bill: { accountId } } } },
          ...accountReferences.map((reference) => ({
            customerReference: { equals: reference, mode: "insensitive" as const },
          })),
        ],
      };
    }
    const searchScope: Prisma.PaymentWhereInput | undefined = q
      ? {
          OR: [
            { transactionReference: { contains: q, mode: "insensitive" } },
            { payerName: { contains: q, mode: "insensitive" } },
            { payerPhone: { contains: q } },
            { customerReference: { contains: q, mode: "insensitive" } },
            { account: { accountNumber: { contains: q, mode: "insensitive" } } },
            { account: { customer: { firstName: { contains: q, mode: "insensitive" } } } },
            { account: { customer: { middleName: { contains: q, mode: "insensitive" } } } },
            { account: { customer: { lastName: { contains: q, mode: "insensitive" } } } },
            { account: { customer: { organizationName: { contains: q, mode: "insensitive" } } } },
          ],
        }
      : undefined;
    const where: Prisma.PaymentWhereInput = {
      ...(status ? { paymentStatus: status } : {}),
      ...(channelId ? { channelId } : {}),
      ...(zoneId ? { account: { property: { zoneId } } } : {}),
      ...(valueDate ? { valueDate } : {}),
      ...((accountScope || searchScope)
        ? { AND: [accountScope, searchScope].filter(Boolean) as Prisma.PaymentWhereInput[] }
        : {}),
    };
    const orderBy: Prisma.PaymentOrderByWithRelationInput[] = [
      { paymentDate: "desc" },
      { paymentId: "desc" },
    ];
    if (paginated) {
      const [rows, total] = await Promise.all([
        prisma.payment.findMany({
          where,
          include: includeBillItems ? paymentReportInclude : paymentInclude,
          orderBy,
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        prisma.payment.count({ where }),
      ]);
      return res.json({
        items: await addSuggestedAccounts(rows),
        total,
        page,
        pageSize,
        pages: Math.max(1, Math.ceil(total / pageSize)),
      });
    }
    const rows = await prisma.payment.findMany({
      where,
      include: includeBillItems ? paymentReportInclude : paymentInclude,
      orderBy,
      ...(includeBillItems ? {} : { take: 3000 }),
    });
    res.json(await addSuggestedAccounts(rows));
  } catch (e) {
    next(e);
  }
});

paymentsRouter.post("/record", staff, async (req, res, next) => {
  const data = parse(
    z.object({
      accountId: id,
      channelId: id,
      transactionReference: z.string().trim().min(2).max(100).regex(
        /^[A-Za-z0-9](?:[A-Za-z0-9 ./_-]*[A-Za-z0-9])?$/,
        "Payment reference must start and end with a letter or number",
      ),
      amount,
      paymentDate: z.string().min(10),
      payerName: z.string().max(200).optional(),
      payerPhone: z.string().max(30).optional(),
      paymentType: z
        .enum(["BILL_PAYMENT", "ADVANCE_PAYMENT", "DEPOSIT"])
        .default("BILL_PAYMENT"),
      autoAllocate: z.boolean().default(true),
      remarks: z.string().max(1000).optional(),
    }),
    req.body,
    res,
  );
  if (!data) return;
  try {
    const result = await prisma.$transaction(async (tx) => {
      const channel = await tx.paymentChannel.findUnique({
        where: { channelId: data.channelId },
      });
      if (!channel || channel.status !== "ACTIVE")
        throw Object.assign(new Error("Select an active payment channel"), {
          status: 400,
        });
      const account = await tx.customerAccount.findUnique({
        where: { accountId: data.accountId },
      });
      if (!account)
        throw Object.assign(new Error("Customer account not found"), {
          status: 404,
        });
      const payment = await tx.payment.create({
        data: {
          transactionReference: data.transactionReference,
          accountId: data.accountId,
          channelId: data.channelId,
          amount: data.amount,
          paymentDate: new Date(data.paymentDate),
          valueDate: day(data.paymentDate.slice(0, 10)),
          payerName: data.payerName,
          payerPhone: data.payerPhone,
          customerReference: account.accountNumber,
          paymentType: data.paymentType,
          remarks: data.remarks,
          matchingStatus: "UNMATCHED",
          paymentStatus: "RECEIVED",
          unallocatedAmount: data.amount,
          receivedBy: uid(req),
        },
      });
      const allocation = data.autoAllocate
        ? await allocate(tx, payment, data.accountId, uid(req))
        : { allocated: 0, remaining: data.amount, matchingStatus: "UNMATCHED" };
      if (!data.autoAllocate) {
        await tx.customerAccount.update({
          where: { accountId: data.accountId },
          data: { currentBalance: { decrement: data.amount } },
        });
        await tx.payment.update({
          where: { paymentId: payment.paymentId },
          data: {
            matchingStatus: "MATCHED",
            paymentStatus: "POSTED",
            postedAt: new Date(),
          },
        });
      }
      const receipt = await tx.receipt.create({
        data: {
          receiptNumber: `RCT-${new Date().getFullYear()}-${String(payment.paymentId).padStart(6, "0")}`,
          paymentId: payment.paymentId,
          accountId: data.accountId,
          amount: data.amount,
          issuedBy: uid(req),
        },
      });
      await tx.paymentEvent.create({
        data: {
          paymentId: payment.paymentId,
          eventType: "PAYMENT_POSTED",
          previousStatus: "RECEIVED",
          newStatus: "POSTED",
          details: `${channel.channelName} payment recorded; KSh ${allocation.allocated.toFixed(2)} allocated`,
          performedBy: uid(req),
        },
      });
      return {
        paymentId: payment.paymentId,
        receiptId: receipt.receiptId,
        ...allocation,
      };
    });
    res.status(201).json(result);
  } catch (e: any) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    if (e.code === "P2002")
      return res
        .status(409)
        .json({ error: "Payment reference already exists" });
    const persistenceError = paymentPersistenceError(e);
    if (persistenceError)
      return res.status(persistenceError.status).json({ error: persistenceError.message });
    next(e);
  }
});

paymentsRouter.post(
  "/mpesa",
  requireRole("SYSTEM_ADMIN", "FINANCE_MANAGER"),
  async (req, res, next) => {
    const data = parse(
      z.object({
        transactionReference: z.string().trim().min(5),
        customerReference: z.string().trim().min(1),
        payerName: z.string().optional(),
        payerPhone: z.string().optional(),
        amount,
        paymentDate: z.string().min(10),
      }),
      req.body,
      res,
    );
    if (!data) return;
    try {
      const channel = await prisma.paymentChannel.findFirst({
        where: {
          OR: [
            { channelCode: "MPESA" },
            { channelName: { equals: "MPESA", mode: "insensitive" } },
          ],
        },
      });
      if (!channel)
        return res
          .status(409)
          .json({ error: "M-Pesa channel is not configured" });
      const account = await prisma.customerAccount.findUnique({
        where: { accountNumber: data.customerReference },
      });
      if (account) {
        const result = await prisma.$transaction(async (tx) => {
          const payment = await tx.payment.create({
            data: {
              ...data,
              accountId: account.accountId,
              channelId: channel.channelId,
              paymentDate: new Date(data.paymentDate),
              valueDate: day(data.paymentDate.slice(0, 10)),
              matchingStatus: "UNMATCHED",
              paymentStatus: "RECEIVED",
              unallocatedAmount: data.amount,
              receivedBy: uid(req),
            },
          });
          const allocation = await allocate(
            tx,
            payment,
            account.accountId,
            uid(req),
          );
          const receipt = await tx.receipt.create({
            data: {
              receiptNumber: `RCT-${new Date().getFullYear()}-${String(payment.paymentId).padStart(6, "0")}`,
              paymentId: payment.paymentId,
              accountId: account.accountId,
              amount: data.amount,
              issuedBy: uid(req),
            },
          });
          await tx.paymentEvent.create({
            data: {
              paymentId: payment.paymentId,
              eventType: "MPESA_PAYMENT_POSTED",
              previousStatus: "RECEIVED",
              newStatus: "POSTED",
              details: `M-Pesa payment received; KSh ${allocation.allocated.toFixed(2)} allocated`,
              performedBy: uid(req),
            },
          });
          return {
            paymentId: payment.paymentId,
            receiptId: receipt.receiptId,
            ...allocation,
          };
        });
        return res.status(201).json(result);
      }
      const payment = await prisma.payment.create({
        data: {
          ...data,
          channelId: channel.channelId,
          paymentDate: new Date(data.paymentDate),
          valueDate: day(data.paymentDate.slice(0, 10)),
          matchingStatus: "UNMATCHED",
          paymentStatus: "RECEIVED",
          unallocatedAmount: data.amount,
          receivedBy: uid(req),
        },
      });
      await prisma.suspensePayment.create({
        data: {
          paymentId: payment.paymentId,
          suspenseReason: "Customer reference did not match an active account",
          receivedReference: data.customerReference,
        },
      });
      await prisma.paymentEvent.create({
        data: {
          paymentId: payment.paymentId,
          eventType: "MPESA_PAYMENT_UNMATCHED",
          newStatus: "UNMATCHED",
          details: `Unmatched customer reference ${data.customerReference}`,
          performedBy: uid(req),
        },
      });
      res.status(201).json(payment);
    } catch (e: any) {
      if (e.code === "P2002")
        return res
          .status(409)
          .json({ error: "M-Pesa transaction reference already exists" });
      const persistenceError = paymentPersistenceError(e);
      if (persistenceError)
        return res.status(persistenceError.status).json({ error: persistenceError.message });
      next(e);
    }
  },
);

paymentsRouter.patch("/:id/allocate", unmatchedManager, async (req, res, next) => {
  const paymentId = parse(id, req.params.id, res);
  const data = parse(
    z.union([
      z.object({ accountId: id, reason: z.string().trim().min(5).max(1000) }),
      z.object({
        allocations: z.array(z.object({
          accountId: id,
          amount: z.coerce.number().positive().max(999_999_999),
        })).min(1).max(50),
        reason: z.string().trim().min(5).max(1000),
      }),
    ]),
    req.body,
    res,
  );
  if (!paymentId || !data) return;
  try {
    const result = await prisma.$transaction(async (tx) => {
      // Serialize allocation attempts without inventing a temporary payment
      // status. Production constrains payment_status to RECEIVED, POSTED or
      // REVERSED, so the database row lock is the concurrency control.
      const locked = await tx.$queryRaw<Array<{ paymentId: bigint }>>`
        SELECT payment_id AS "paymentId"
        FROM aquaflow.payments
        WHERE payment_id = ${paymentId}
        FOR UPDATE`;
      if (!locked.length)
        throw Object.assign(new Error("Payment not found"), { status: 404 });
      const payment = await tx.payment.findUnique({ where: { paymentId } });
      if (!payment || payment.paymentStatus !== "RECEIVED" || payment.matchingStatus !== "UNMATCHED" || payment.accountId)
        throw Object.assign(
          new Error("Only received unmatched payments can be allocated"),
          { status: 409 },
        );

      const allocations = "allocations" in data
        ? data.allocations.map((allocation) => ({
            accountId: allocation.accountId,
            amount: round(allocation.amount),
          }))
        : [{ accountId: data.accountId, amount: round(Number(payment.amount)) }];
      validatePaymentSplits(Number(payment.amount), allocations);

      const accounts = await tx.customerAccount.findMany({
        where: { accountId: { in: allocations.map((allocation) => allocation.accountId) } },
        select: { accountId: true, accountNumber: true },
      });
      if (accounts.length !== allocations.length)
        throw Object.assign(new Error("Every allocation must use an existing customer account"), { status: 400 });

      // Lock and load every candidate bill once. This both serializes competing
      // allocations and avoids one bill-list query for every row in a split.
      const allocatableBills = await loadAllocatableBills(
        tx,
        allocations.map((allocation) => allocation.accountId),
      );
      const billsByAccount = new Map<string, any[]>();
      for (const bill of allocatableBills) {
        const key = String(bill.accountId);
        billsByAccount.set(key, [...(billsByAccount.get(key) ?? []), bill]);
      }

      if (allocations.length === 1) {
        const allocation = await allocate(
          tx,
          payment,
          allocations[0].accountId,
          uid(req),
          billsByAccount.get(String(allocations[0].accountId)) ?? [],
        );
        await tx.suspensePayment.updateMany({
          where: { paymentId },
          data: {
            status: "RESOLVED",
            resolvedAccountId: allocations[0].accountId,
            resolvedBy: uid(req),
            resolutionDate: new Date(),
          },
        });
        const receipt = await tx.receipt.create({
          data: {
            receiptNumber: `RCT-${new Date().getFullYear()}-${String(payment.paymentId).padStart(6, "0")}`,
            paymentId,
            accountId: allocations[0].accountId,
            amount: payment.amount,
            issuedBy: uid(req),
          },
        });
        await tx.paymentEvent.create({
          data: {
            paymentId,
            eventType: "UNMATCHED_PAYMENT_ALLOCATED",
            previousStatus: "UNMATCHED",
            newStatus: allocation.matchingStatus,
            details: data.reason,
            performedBy: uid(req),
          },
        });
        return { ...allocation, receiptId: receipt.receiptId, receipts: [{ receiptId: receipt.receiptId, accountId: allocations[0].accountId, amount: allocations[0].amount }] };
      }

      const accountNumbers = new Map(accounts.map((account) => [String(account.accountId), account.accountNumber]));
      const splitResults: Array<{ paymentId: bigint; receiptId: bigint; accountId: bigint; accountNumber: string; amount: number }> = [];
      for (const [index, split] of allocations.entries()) {
        const suffix = `/S${index + 1}`;
        const transactionReference = `${payment.transactionReference.slice(0, 100 - suffix.length)}${suffix}`;
        const child = await tx.payment.create({
          data: {
            parentPaymentId: payment.paymentId,
            transactionReference,
            accountId: split.accountId,
            channelId: payment.channelId,
            payerName: payment.payerName,
            payerPhone: payment.payerPhone,
            amount: split.amount,
            paymentDate: payment.paymentDate,
            valueDate: payment.valueDate,
            customerReference: accountNumbers.get(String(split.accountId)),
            matchingStatus: "UNMATCHED",
            paymentStatus: "RECEIVED",
            paymentType: payment.paymentType,
            remarks: `Split from ${payment.transactionReference}. ${data.reason}`,
            unallocatedAmount: split.amount,
            reconciliationStatus: payment.reconciliationStatus,
            externalPayload: {
              source: "UNMATCHED_PAYMENT_SPLIT",
              sourcePaymentId: String(payment.paymentId),
              sourceTransactionReference: payment.transactionReference,
              splitSequence: index + 1,
              splitCount: allocations.length,
            },
            receivedBy: uid(req),
          },
        });
        await allocate(
          tx,
          child,
          split.accountId,
          uid(req),
          billsByAccount.get(String(split.accountId)) ?? [],
        );
        const receipt = await tx.receipt.create({
          data: {
            receiptNumber: `RCT-${new Date().getFullYear()}-${String(child.paymentId).padStart(6, "0")}`,
            paymentId: child.paymentId,
            accountId: split.accountId,
            amount: split.amount,
            issuedBy: uid(req),
          },
        });
        await tx.paymentEvent.create({
          data: {
            paymentId: child.paymentId,
            eventType: "SPLIT_PAYMENT_POSTED",
            previousStatus: "RECEIVED",
            newStatus: "POSTED",
            details: `KSh ${split.amount.toFixed(2)} split from ${payment.transactionReference}. ${data.reason}`,
            performedBy: uid(req),
            metadata: { sourcePaymentId: String(payment.paymentId), splitSequence: index + 1, splitCount: allocations.length },
          },
        });
        splitResults.push({ paymentId: child.paymentId, receiptId: receipt.receiptId, accountId: split.accountId, accountNumber: accountNumbers.get(String(split.accountId))!, amount: split.amount });
      }

      await tx.suspensePayment.updateMany({
        where: { paymentId },
        data: {
          status: "RESOLVED",
          resolvedAccountId: null,
          resolvedBy: uid(req),
          resolutionDate: new Date(),
        },
      });
      await tx.payment.update({
        where: { paymentId },
        data: {
          matchingStatus: "MATCHED",
          // The source is an audit record, not an account credit. Keep its
          // allowed RECEIVED status while child payments are POSTED.
          paymentStatus: "RECEIVED",
          unallocatedAmount: 0,
          postedAt: new Date(),
          remarks: `Split across ${allocations.length} accounts. ${data.reason}`,
          updatedAt: new Date(),
        },
      });
      await tx.paymentEvent.create({
        data: {
          paymentId,
          eventType: "UNMATCHED_PAYMENT_SPLIT",
          previousStatus: "UNMATCHED",
          newStatus: "MATCHED",
          details: data.reason,
          performedBy: uid(req),
          metadata: {
            allocations: splitResults.map((split) => ({
              paymentId: String(split.paymentId),
              receiptId: String(split.receiptId),
              accountId: String(split.accountId),
              accountNumber: split.accountNumber,
              amount: split.amount,
            })),
          },
        },
      });
      return { matchingStatus: "MATCHED", split: true, allocated: Number(payment.amount), remaining: 0, receipts: splitResults };
    }, { maxWait: 10_000, timeout: 30_000 });
    res.json(result);
  } catch (e: any) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    if (e.code === "P2002") return res.status(409).json({ error: "This payment split has already been posted" });
    const persistenceError = paymentPersistenceError(e);
    if (persistenceError) return res.status(persistenceError.status).json({ error: persistenceError.message });
    next(e);
  }
});

paymentsRouter.get("/receipts/:id", async (req, res, next) => {
  const receiptId = parse(id, req.params.id, res);
  if (!receiptId) return;
  try {
    const receipt = await prisma.receipt.findUnique({
      where: { receiptId },
      include: {
        payment: { include: paymentInclude },
        account: { include: { customer: true } },
        issuer: true,
      },
    });
    if (!receipt) return res.status(404).json({ error: "Receipt not found" });
    res.json({ ...receipt, customerName: name(receipt.account?.customer) });
  } catch (e) {
    next(e);
  }
});

paymentsRouter.get("/reversals/list", async (req, res, next) => {
  try {
    const status = String(req.query.status ?? "");
    res.json(
      await prisma.paymentReversal.findMany({
        where: status ? { status } : undefined,
        include: {
          payment: { include: paymentInclude },
          requester: true,
          approver: true,
        },
        orderBy: { createdAt: "desc" },
      }),
    );
  } catch (e) {
    next(e);
  }
});
paymentsRouter.post("/reversals", staff, async (req, res, next) => {
  const data = parse(
    z.object({
      paymentId: id,
      reversalReason: z.string().trim().min(3),
      detailedExplanation: z.string().trim().min(5).max(2000),
      supportingFileName: z.string().max(255).optional(),
      supportingContent: z.string().max(6_000_000).optional(),
    }),
    req.body,
    res,
  );
  if (!data) return;
  try {
    const payment = await prisma.payment.findUnique({
      where: { paymentId: data.paymentId },
    });
    if (!payment || payment.paymentStatus !== "POSTED")
      return res
        .status(409)
        .json({ error: "Only posted payments can be reversed" });
    if (
      await prisma.paymentReversal.findFirst({
        where: { paymentId: data.paymentId, status: "PENDING" },
      })
    )
      return res
        .status(409)
        .json({ error: "A reversal request is already pending" });
    const reversal = await prisma.paymentReversal.create({
      data: {
        ...data,
        reversalReference: `REV-${Date.now()}-${String(data.paymentId).slice(-4)}`,
        reversalAmount: payment.amount,
        requestedBy: uid(req)!,
      },
    });
    await prisma.paymentEvent.create({
      data: {
        paymentId: data.paymentId,
        reversalId: reversal.reversalId,
        eventType: "REVERSAL_REQUESTED",
        newStatus: "PENDING",
        details: data.detailedExplanation,
        performedBy: uid(req),
      },
    });
    res.status(201).json(reversal);
  } catch (e) {
    next(e);
  }
});
paymentsRouter.patch(
  "/reversals/:id/decision",
  checker,
  async (req, res, next) => {
    const reversalId = parse(id, req.params.id, res);
    const data = parse(
      z.object({
        decision: z.enum(["APPROVE", "REJECT"]),
        comments: z.string().trim().min(3).max(2000),
      }),
      req.body,
      res,
    );
    if (!reversalId || !data) return;
    try {
      const reversal = await prisma.paymentReversal.findUnique({
        where: { reversalId },
        include: { payment: { include: { allocations: { where: { status: "ACTIVE" } }, manualInvoicePayment: { include: { invoice: true } } } } },
      });
      if (!reversal || reversal.status !== "PENDING")
        return res
          .status(409)
          .json({ error: "Only pending reversals can be decided" });
      // System administrators may complete an emergency self-decision. All
      // other roles remain subject to the maker-checker separation rule.
      if (reversal.requestedBy === uid(req) && !isSystemAdmin(req))
        return res
          .status(403)
          .json({
            error:
              "Maker-checker control: the requester cannot decide their own reversal",
          });
      if (data.decision === "REJECT") {
        await prisma.paymentReversal.update({
          where: { reversalId },
          data: {
            status: "REJECTED",
            approvedBy: uid(req),
            decidedAt: new Date(),
            decisionComments: data.comments,
          },
        });
        return res.json({ status: "REJECTED" });
      }
      await prisma.$transaction(async (tx) => {
        for (const allocation of reversal.payment.allocations) {
          const bill = await tx.bill.findUniqueOrThrow({
            where: { billId: allocation.billId },
          });
          const reversed = billStateAfterReversal(
            bill.totalAmountDue,
            bill.paidAmount,
            allocation.allocatedAmount,
          );
          await tx.bill.update({
            where: { billId: bill.billId },
            data: {
              paidAmount: reversed.paidAmount,
              status: reversed.status,
              updatedAt: new Date(),
            },
          });
        }
        const invoicePayment = reversal.payment.manualInvoicePayment;
        if (invoicePayment) {
          const paidAmount = round(Math.max(0, Number(invoicePayment.invoice.paidAmount) - Number(invoicePayment.amount)));
          const balanceAmount = round(Number(invoicePayment.invoice.totalAmount) - paidAmount);
          const invoiceStatus = paidAmount > 0 ? "PARTIALLY_PAID" : "ISSUED";
          await tx.manualInvoice.update({
            where: { invoiceId: invoicePayment.invoiceId },
            data: { paidAmount, balanceAmount, status: invoiceStatus },
          });
          await tx.manualInvoiceEvent.create({
            data: {
              invoiceId: invoicePayment.invoiceId,
              eventType: "PAYMENT_REVERSED",
              previousStatus: invoicePayment.invoice.status,
              newStatus: invoiceStatus,
              details: data.comments,
              performedBy: uid(req),
            },
          });
        }
        await tx.$executeRaw`UPDATE aquaflow.payment_allocations SET status = 'REVERSED' WHERE payment_id = ${reversal.paymentId}`;
        if (reversal.payment.accountId)
          await tx.customerAccount.update({
            where: { accountId: reversal.payment.accountId },
            data: {
              currentBalance: { increment: reversal.payment.amount },
              updatedAt: new Date(),
            },
          });
        await tx.payment.update({
          where: { paymentId: reversal.paymentId },
          data: {
            paymentStatus: "REVERSED",
            unallocatedAmount: 0,
            updatedAt: new Date(),
          },
        });
        await tx.receipt.updateMany({
          where: { paymentId: reversal.paymentId },
          data: { receiptStatus: "REVERSED" },
        });
        await tx.paymentReversal.update({
          where: { reversalId },
          data: {
            status: "POSTED",
            approvedBy: uid(req),
            decidedAt: new Date(),
            decisionComments: data.comments,
          },
        });
        await tx.paymentEvent.create({
          data: {
            paymentId: reversal.paymentId,
            reversalId,
            eventType: "PAYMENT_REVERSED",
            previousStatus: "POSTED",
            newStatus: "REVERSED",
            details: data.comments,
            performedBy: uid(req),
          },
        });
      });
      res.json({ status: "POSTED" });
    } catch (e) {
      next(e);
    }
  },
);

paymentsRouter.get("/reconciliation/batches", async (_req, res, next) => {
  try {
    res.json(
      await prisma.paymentReconciliationBatch.findMany({
        include: { channel: true, creator: true, completer: true },
        orderBy: { createdAt: "desc" },
      }),
    );
  } catch (e) {
    next(e);
  }
});
paymentsRouter.post(
  "/reconciliation/batches",
  checker,
  async (req, res, next) => {
    const data = parse(
      z.object({
        channelId: id,
        periodStart: z.string().min(10),
        periodEnd: z.string().min(10),
        statementTotal: z.coerce.number().nonnegative(),
        statementFileName: z.string().max(255).optional(),
        remarks: z.string().max(1000).optional(),
      }),
      req.body,
      res,
    );
    if (!data) return;
    try {
      const start = day(data.periodStart),
        end = new Date(`${data.periodEnd}T23:59:59.999Z`);
      const aggregate = await prisma.payment.aggregate({
        where: {
          channelId: data.channelId,
          paymentStatus: "POSTED",
          paymentDate: { gte: start, lte: end },
        },
        _sum: { amount: true },
      });
      const systemTotal = round(Number(aggregate._sum.amount ?? 0)),
        matchedAmount = round(Math.min(systemTotal, data.statementTotal)),
        variance = round(data.statementTotal - systemTotal),
        status = Math.abs(variance) < 0.01 ? "RECONCILED" : "REVIEW_REQUIRED";
      const batch = await prisma.paymentReconciliationBatch.create({
        data: {
          batchReference: `REC-${Date.now()}`,
          channelId: data.channelId,
          periodStart: start,
          periodEnd: day(data.periodEnd),
          statementTotal: data.statementTotal,
          systemTotal,
          matchedAmount,
          variance,
          statementFileName: data.statementFileName,
          remarks: data.remarks,
          status,
          createdBy: uid(req),
          ...(status === "RECONCILED"
            ? { completedBy: uid(req), completedAt: new Date() }
            : {}),
        },
      });
      await prisma.paymentEvent.create({
        data: {
          eventType: "RECONCILIATION_CREATED",
          newStatus: status,
          details: `${batch.batchReference}; variance KSh ${variance.toFixed(2)}`,
          performedBy: uid(req),
        },
      });
      res.status(201).json(batch);
    } catch (e) {
      next(e);
    }
  },
);

paymentsRouter.get("/dashboard/summary", revenueDashboardViewer, async (req, res, next) => {
  try {
    const now = new Date();
    const allAvailable = String(req.query.all ?? "").toLowerCase() === "true";
    const earliestPosted = allAvailable ? await prisma.payment.aggregate({
      where: { paymentStatus: "POSTED" },
      _min: { valueDate: true },
    }) : null;
    const from = req.query.from
      ? day(String(req.query.from))
      : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const finalDay = req.query.to
      ? day(String(req.query.to))
      : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const to = new Date(finalDay);
    to.setUTCHours(23, 59, 59, 999);
    const paymentWhere = { valueDate: { gte: from, lte: to } };
    const customRange = Boolean(req.query.from || req.query.to || allAvailable);
    const trendFrom = allAvailable && earliestPosted?._min.valueDate
      ? day(earliestPosted._min.valueDate.toISOString().slice(0, 10))
      : customRange
      ? new Date(from)
      : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const trendEnd = new Date(finalDay);
    const trendWhere = { valueDate: { gte: trendFrom, lte: to }, paymentStatus: "POSTED" };
    const [payments, pendingReversals, receipts, recentPayments, trendPayments, allTimePosted] = await Promise.all([
      prisma.payment.findMany({
        where: paymentWhere,
        select: {
          paymentId: true,
          amount: true,
          paymentDate: true,
          valueDate: true,
          paymentStatus: true,
          matchingStatus: true,
          remarks: true,
          channel: { select: { channelName: true } },
          events: { select: { eventType: true } },
        },
        orderBy: { paymentDate: "desc" },
      }),
      prisma.paymentReversal.count({ where: { status: "PENDING" } }),
      prisma.receipt.count({ where: { issueDate: { gte: from, lte: to } } }),
      prisma.payment.findMany({
        where: paymentWhere,
        include: paymentInclude,
        orderBy: { paymentDate: "desc" },
        take: 10,
      }),
      prisma.payment.findMany({
        where: trendWhere,
        select: { amount: true, valueDate: true },
        orderBy: { valueDate: "asc" },
      }),
      prisma.payment.aggregate({
        where: { paymentStatus: "POSTED" },
        _sum: { amount: true },
        _count: { _all: true },
        _min: { valueDate: true },
      }),
    ]);
    const valid = payments.filter((p: any) => p.paymentStatus === "POSTED");
    const channels: Record<string, number> = {};
    const channelBreakdowns: Record<string, Record<string, number>> = {};
    valid.forEach(
      (p: any) => {
        const channelName = p.channel.channelName;
        channels[channelName] = round(
          (channels[p.channel.channelName] ?? 0) + Number(p.amount),
        );
        if (/m[\s-]?pesa/i.test(channelName)) {
          const eventTypes = new Set<string>(
            p.events.map((event: any) => String(event.eventType ?? "")),
          );
          const remarks = String(p.remarks ?? "").toUpperCase();
          const source = [...eventTypes].some((type) => type.startsWith("MPESA_C2B_")) || remarks.includes("C2B")
            ? "C2B"
            : eventTypes.has("MPESA_STK_PAYMENT_POSTED") || remarks.includes("STK PUSH") || remarks.includes("M-PESA EXPRESS")
              ? "STK Push"
              : "Other M-Pesa";
          channelBreakdowns[channelName] ??= {};
          channelBreakdowns[channelName][source] = round(
            (channelBreakdowns[channelName][source] ?? 0) + Number(p.amount),
          );
        }
      },
    );
    const dailyMap = new Map<string, { amount: number; count: number }>();
    trendPayments.forEach((p: any) => {
      const key = new Date(p.valueDate).toISOString().slice(0, 10);
      const current = dailyMap.get(key) ?? { amount: 0, count: 0 };
      dailyMap.set(key, {
        amount: round(current.amount + Number(p.amount)),
        count: current.count + 1,
      });
    });
    res.json({
      total: round(
        valid.reduce((s: number, p: any) => s + Number(p.amount), 0),
      ),
      channels,
      channelBreakdowns,
      payments: valid.length,
      allTimeTotal: round(Number(allTimePosted._sum.amount ?? 0)),
      allTimePayments: allTimePosted._count._all,
      collectionStartDate: allTimePosted._min.valueDate,
      unmatched: payments.filter(
        (p: any) =>
          p.paymentStatus !== "REVERSED" && p.matchingStatus === "UNMATCHED",
      ).length,
      pendingReversals,
      receipts,
      dailyCollections: (() => {
        const rows = [];
        // Keep every calendar day in the requested period. Zero-collection
        // days are meaningful in a trend and must not disappear before the
        // first payment or between active days.
        for (const cursor = new Date(trendFrom); cursor <= trendEnd; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
          const date = cursor.toISOString().slice(0, 10);
          rows.push({ date, ...(dailyMap.get(date) ?? { amount: 0, count: 0 }) });
        }
        return rows;
      })(),
      recent: recentPayments
        .map((p: any) => ({
          ...p,
          customerName: name(p.account?.customer),
        })),
    });
  } catch (e) {
    next(e);
  }
});
paymentsRouter.get("/audit/events", async (req, res, next) => {
  try {
    res.json(
      await prisma.paymentEvent.findMany({
        include: { payment: true, reversal: true, performer: true },
        orderBy: { createdAt: "desc" },
        take: 3000,
      }),
    );
  } catch (e) {
    next(e);
  }
});
