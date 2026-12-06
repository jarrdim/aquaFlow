import { Router } from "express";
import { z } from "zod";
import nodemailer from "nodemailer";
import crypto from "crypto";
import { prisma } from "../lib/prisma";
import { requireAuth, requireRole } from "../middleware/auth";
import {
  decryptProviderSecret,
  encryptProviderSecret,
} from "../lib/notificationSecrets";
import { createPaymentLinkToken, publicAppUrl } from "../lib/paymentLink";
import { billingCycleLabel, isFinalBillNotificationEligible, notificationRequiresPostedBill } from "../lib/billingPeriodGroup";
import { preferredCustomerPortalUsername, resolveCustomerPortalUsername } from "../lib/customerPortalUsername";
import {
  MOBILE_APP_LAUNCH_NOTIFICATION_TYPE,
  MOBILE_APP_LAUNCH_SMS_TEMPLATE,
  mobileAppPasswordAccountPart,
  mobileAppInitialPassword,
  renderMobileAppLaunchSms,
} from "../lib/mobileAppLaunch";
import { hashPasswordBatch } from "../lib/passwordHashBatch";

export const notificationsRouter = Router();

function messageDate(value: Date) {
  return `${String(value.getUTCDate()).padStart(2, "0")}/${String(value.getUTCMonth() + 1).padStart(2, "0")}/${value.getUTCFullYear()}`;
}

function nextPaymentDeadline(value: Date) {
  const year = value.getUTCFullYear();
  const month = value.getUTCMonth();
  return value.getUTCDate() <= 10
    ? new Date(Date.UTC(year, month, 10))
    : new Date(Date.UTC(year, month + 1, 10));
}

function withBalancePaymentLink(
  message: string,
  accountId: bigint,
  notificationType: string,
  channel: string,
  scheduledAt?: Date | null,
  details?: {
    customerName: string;
    accountNumber: string;
    balance: string;
    reconnectionFee: number;
  },
) {
  if (notificationType !== "BALANCE_REMINDER" || channel !== "SMS")
    return message;
  const startsAt = scheduledAt && scheduledAt > new Date() ? scheduledAt : new Date();
  const expiresAt = new Date(startsAt.getTime() + 14 * 86_400_000);
  const token = createPaymentLinkToken({
    accountId: accountId.toString(),
    expiresAt: expiresAt.toISOString(),
  });
  const url = `${publicAppUrl()}/pay/${token}`;
  if (!details) return `${message}\n\nClick the link below to pay\n${url}`;
  const deadline = nextPaymentDeadline(startsAt);
  const fee = details.reconnectionFee.toLocaleString("en-KE", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
  return `Dear ${details.customerName},\n\nFINAL REMINDER: Your water account ${details.accountNumber} has an outstanding balance of KSh ${details.balance}.\n\nKindly settle the balance by ${messageDate(deadline)} to avoid disconnection of your water service.\n\nPay conveniently using the link below:\n${url}\n\nReconnection fee: KSh ${fee}.\n\nIf you have already paid, please disregard this message.\n\nWe make it safe because water is life.\n\nThank you for your cooperation.`;
}

const onfonConfigurationSchema = z.object({
  driver: z.literal("ONFON").default("ONFON"),
  senderId: z.string().trim().min(2).max(20),
  endpointUrl: z.string().url().default("https://api.onfonmedia.co.ke/v1/sms/SendBulkSMS"),
});
const onfonSecretSchema = z.object({
  apiKey: z.string().trim().min(8),
  clientId: z.string().trim().min(8),
  accessKey: z.string().trim().min(8),
  callbackToken: z.string().trim().min(24),
});

function normalizeSmsPhone(value: string) {
  const digits = value.replace(/\D/g, "");
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  throw new Error("Use a valid Kenyan mobile number, for example 0712345678.");
}

function onfonSettings(provider: any) {
  const configuration = onfonConfigurationSchema.parse(provider.configuration);
  if (!provider.encryptedSecret) throw new Error("Onfon credentials have not been configured.");
  const secrets = onfonSecretSchema.parse(JSON.parse(decryptProviderSecret(provider.encryptedSecret)));
  return { configuration, secrets };
}

function findOnfonMessageId(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findOnfonMessageId(item);
      if (found) return found;
    }
    return null;
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (key.replace(/[^a-z]/gi, "").toLowerCase() === "messageid" && item != null && String(item).trim())
      return String(item).trim();
  }
  for (const item of Object.values(value as Record<string, unknown>)) {
    const found = findOnfonMessageId(item);
    if (found) return found;
  }
  return null;
}

function onfonConnectionError(error: unknown) {
  const value = error as any;
  const cause = value?.cause;
  if (value?.name === "TimeoutError" || value?.name === "AbortError")
    return "Onfon did not respond within 20 seconds. Please try again.";
  const detail = cause?.message || value?.message;
  const code = cause?.code ? ` (${cause.code})` : "";
  return detail
    ? `Could not connect to Onfon: ${detail}${code}.`
    : "Could not connect to Onfon. Check the backend server's internet, DNS, and firewall access to api.onfonmedia.co.ke.";
}

async function onfonRequest(provider: any, recipient: string, message: string) {
  const { configuration, secrets } = onfonSettings(provider);
  const number = normalizeSmsPhone(recipient);
  const payload = {
    SenderId: configuration.senderId,
    IsUnicode: /[^\u0000-\u007f]/.test(message),
    IsFlash: false,
    MessageParameters: [{ Number: number, Text: message }],
    ApiKey: secrets.apiKey,
    ClientId: secrets.clientId,
  };
  let response: Response;
  try {
    response = await fetch(configuration.endpointUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", AccessKey: secrets.accessKey },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw new Error(onfonConnectionError(error));
  }
  const result: any = await response.json().catch(() => ({}));
  if (!response.ok || Number(result.ErrorCode) !== 0) {
    throw new Error(result.ErrorDescription || `Onfon returned HTTP ${response.status}.`);
  }
  // Onfon installations return MessageId with different casing and sometimes
  // nest it below another Data/Messages object. A successful response without
  // an ID is still accepted; the synthetic reference keeps the audit record.
  const returnedMessageId = findOnfonMessageId(result);
  const messageId = returnedMessageId || `ONFON-ACCEPTED-${crypto.randomUUID()}`;
  return { number, messageId, returnedMessageId, result };
}

async function syncDebtNoticeDeliveryStatus(notification: any) {
  if (!notification || notification.notificationType !== "DEBT_NOTICE") return;
  const rawNoticeId = (notification.metadata as any)?.debtNoticeId;
  if (!rawNoticeId || !/^\d+$/.test(String(rawNoticeId))) return;
  const deliveryStatus = String(notification.deliveryStatus ?? "").toUpperCase();
  if (!["PENDING", "QUEUED", "SENT", "DELIVERED", "FAILED"].includes(deliveryStatus)) return;
  await prisma.debtNotice.updateMany({
    where: { noticeId: BigInt(String(rawNoticeId)) },
    data: { deliveryStatus, updatedAt: new Date() },
  });
}

// Onfon calls this route without an AquaFlow login. The per-provider token is
// checked before any delivery state is changed.
notificationsRouter.get("/onfon/dlr", async (req, res, next) => {
  try {
    const messageId = String(req.query.messageId ?? "").trim();
    const token = String(req.query.token ?? "").trim();
    if (!messageId || !token) return res.status(400).json({ error: "Missing delivery report parameters." });
    let notification = await prisma.notification.findFirst({
      where: { externalReference: messageId },
      include: { provider: true },
    });
    if (!notification && req.query.mobile) {
      try {
        const normalized = normalizeSmsPhone(String(req.query.mobile));
        const local = `0${normalized.slice(3)}`;
        notification = await prisma.notification.findFirst({
          where: {
            channel: "SMS",
            deliveryStatus: "SENT",
            externalReference: { startsWith: "ONFON-ACCEPTED-" },
            recipient: { in: [normalized, `+${normalized}`, local] },
            sentAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
          },
          include: { provider: true },
          orderBy: { sentAt: "desc" },
        });
      } catch { /* Ignore an invalid mobile value in the provider callback. */ }
    }
    if (!notification?.provider) return res.status(200).json({ received: true });
    let configuredToken = "";
    try { configuredToken = onfonSettings(notification.provider).secrets.callbackToken; } catch { return res.status(403).json({ error: "Invalid callback configuration." }); }
    const supplied = Buffer.from(token);
    const configured = Buffer.from(configuredToken);
    if (supplied.length !== configured.length || !crypto.timingSafeEqual(supplied, configured))
      return res.status(403).json({ error: "Invalid callback token." });
    const providerStatus = String(req.query.status ?? "").toUpperCase();
    const delivered = ["DELIVERED", "DELIVRD", "SUCCESS"].includes(providerStatus);
    const failed = ["FAILED", "UNDELIV", "UNDELIVERED", "EXPIRED", "REJECTD", "REJECTED"].includes(providerStatus);
    const now = new Date();
    const [updatedNotification] = await prisma.$transaction([
      prisma.notification.update({
        where: { notificationId: notification.notificationId },
        data: {
          deliveryStatus: delivered ? "DELIVERED" : failed ? "FAILED" : "SENT",
          externalReference: messageId,
          deliveredAt: delivered ? now : notification.deliveredAt,
          failureReason: failed ? String(req.query.shortMessage || `Onfon status: ${providerStatus}`).slice(0, 2000) : null,
          updatedAt: now,
        },
      }),
      prisma.notificationDeliveryAttempt.updateMany({
        where: { notificationId: notification.notificationId, providerReference: messageId },
        data: {
          status: delivered ? "DELIVERED" : failed ? "FAILED" : "SENT",
          responsePayload: Object.fromEntries(Object.entries(req.query).map(([key, value]) => [key, String(value ?? "")])),
          errorMessage: failed ? String(req.query.shortMessage || providerStatus).slice(0, 2000) : null,
        },
      }),
    ]);
    await syncDebtNoticeDeliveryStatus(updatedNotification);
    res.status(200).json({ received: true });
  } catch (error) { next(error); }
});

notificationsRouter.use(requireAuth);

const id = z.coerce.bigint().positive();
const channels = z.array(z.enum(["SMS", "EMAIL", "PUSH"])).min(1);
const managers = requireRole(
  "SYSTEM_ADMIN",
  "BILLING_OFFICER",
  "BILLING_SUPERVISOR",
  "FINANCE_MANAGER",
  "CASHIER",
  "ACCOUNTANT",
  "CREDIT_CONTROL_SUPERVISOR",
  "CREDIT_CONTROL_OFFICER",
);
const administrators = requireRole("SYSTEM_ADMIN");
const portalCampaignManagers = requireRole("SYSTEM_ADMIN", "CUSTOMER_CARE_OFFICER");
const uid = (req: any) => (req.user?.userId ? BigInt(req.user.userId) : null);
const customerName = (customer: any) =>
  customer?.organizationName ||
  [customer?.firstName, customer?.middleName, customer?.lastName]
    .filter(Boolean)
    .join(" ");
const money = (value: unknown) =>
  Number(value ?? 0).toLocaleString("en-KE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const day = (value: unknown) =>
  value ? new Date(value as string).toLocaleDateString("en-KE") : "N/A";
const render = (
  text: string | null | undefined,
  values: Record<string, string>,
) =>
  String(text ?? "").replace(
    /{{\s*([a-zA-Z0-9_]+)\s*}}/g,
    (_all, key) => values[key] ?? `{{${key}}}`,
  );

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function emailHtml(subject: string, message: string) {
  const paragraphs = message
    .trim()
    .split(/\n\s*\n/)
    .filter(Boolean)
    .map(
      (paragraph) =>
        `<p style="margin:0 0 18px;color:#334155;font-size:16px;line-height:1.65;">${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`,
    )
    .join("");
  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5f9;padding:28px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
        <tr><td style="background:#075985;padding:24px 30px;color:#ffffff;">
          <div style="font-size:25px;font-weight:700;letter-spacing:.2px;">AquaFlow</div>
          <div style="margin-top:4px;font-size:13px;color:#bae6fd;">Water Utility Management</div>
        </td></tr>
        <tr><td style="padding:30px;">
          <h1 style="margin:0 0 24px;color:#0f172a;font-size:22px;line-height:1.35;">${escapeHtml(subject)}</h1>
          ${paragraphs}
          <div style="margin-top:26px;padding-top:20px;border-top:1px solid #e2e8f0;color:#64748b;font-size:13px;line-height:1.6;">
            This is an automated AquaFlow notification. Please contact the water utility office if you need assistance.
          </div>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

const smtpConfigurationSchema = z.object({
  host: z.string().trim().min(3),
  port: z.coerce.number().int().min(1).max(65535),
  secure: z.boolean().default(false),
  user: z.string().trim().min(3),
  fromEmail: z.string().email(),
  fromName: z.string().trim().min(2).max(100).default("AquaFlow"),
  replyTo: z.string().email().optional().nullable(),
});

const providerPublicSelect = {
  providerId: true,
  providerCode: true,
  providerName: true,
  channel: true,
  providerType: true,
  endpointUrl: true,
  environmentPrefix: true,
  configuration: true,
  secretConfiguredAt: true,
  isDefault: true,
  status: true,
  remarks: true,
  createdBy: true,
  createdAt: true,
  updatedAt: true,
} as const;

const include = {
  template: true,
  provider: { select: providerPublicSelect },
  customer: true,
  account: true,
  bill: { include: { billingCycle: true } },
  requester: true,
  attempts: { orderBy: { attemptNumber: "desc" as const } },
} as const;

async function activeTemplate(notificationType: string, channel: string) {
  const template = await prisma.notificationTemplate.findFirst({
    where: { notificationType, channel, status: "ACTIVE" },
    orderBy: { templateId: "desc" },
  });
  if (template) return template;
  const fallbacks: Record<string, { subject: string | null; messageBody: string }> = {
    BALANCE_REMINDER_SMS: {
      subject: null,
      messageBody:
        "Dear {{customer_name}},\n\nFINAL REMINDER: Your water account {{account_number}} has an outstanding balance of KSh {{balance}}.\n\nKindly settle the balance to avoid disconnection of your water service.\n\nIf you have already paid, please disregard this message.\n\nWe make it safe because water is life.\n\nThank you for your cooperation.",
    },
    BALANCE_REMINDER_EMAIL: {
      subject: "Outstanding balance for {{account_number}}",
      messageBody:
        "Dear {{customer_name}}, account {{account_number}} has an outstanding balance of KSh {{balance}}. Please arrange payment or contact the water utility if you need assistance.",
    },
  };
  const fallback = fallbacks[`${notificationType}_${channel}`];
  return fallback ? ({ templateId: null, ...fallback } as any) : null;
}

async function smtpTransport(provider: any) {
  const configuration = smtpConfigurationSchema.parse(provider.configuration);
  if (!provider.encryptedSecret) {
    throw new Error("The SMTP password has not been configured.");
  }
  return {
    configuration,
    transport: nodemailer.createTransport({
      host: configuration.host,
      port: configuration.port,
      secure: configuration.secure,
      requireTLS: !configuration.secure,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      auth: {
        user: configuration.user,
        pass: decryptProviderSecret(provider.encryptedSecret),
      },
    }),
  };
}

async function failAttempt(
  notification: any,
  provider: any,
  attemptNumber: number,
  reason: string,
) {
  const now = new Date();
  await prisma.notificationDeliveryAttempt.create({
    data: {
      notificationId: notification.notificationId,
      providerId: provider?.providerId,
      attemptNumber,
      status: "FAILED",
      errorMessage: reason.slice(0, 2000),
    },
  });
  return prisma.notification.update({
    where: { notificationId: notification.notificationId },
    data: {
      providerId: provider?.providerId,
      deliveryStatus: "FAILED",
      failureReason: reason.slice(0, 2000),
      retryCount: attemptNumber,
      lastAttemptAt: now,
      updatedAt: now,
    },
    include,
  });
}

async function processOneDelivery(notificationId: bigint) {
  let notification = await prisma.notification.findUnique({
    where: { notificationId },
    include: { provider: true, customer: true, account: { include: { customer: true } }, bill: { select: { status: true } } },
  });
  if (
    !notification ||
    !["QUEUED", "FAILED"].includes(notification.deliveryStatus)
  )
    return notification;
  if (notification.retryCount >= notification.maxRetries) return notification;
  if (notification.scheduledAt && notification.scheduledAt > new Date())
    return notification;
  const smsCustomer = notification.customer ?? notification.account?.customer;
  if (notification.channel === "SMS" && smsCustomer?.smsOptOut) {
    const now = new Date();
    const reason = "SMS delivery blocked by the customer's communication preference";
    const notificationBillId = notification.billId;
    return prisma.$transaction(async (tx) => {
      const cancelled = await tx.notification.update({
        where: { notificationId },
        data: {
          deliveryStatus: "CANCELLED",
          failureReason: reason,
          lastAttemptAt: now,
          updatedAt: now,
        },
        include,
      });
      if (notificationBillId) {
        await tx.billNotification.updateMany({
          where: { billId: notificationBillId, channel: "SMS", status: "QUEUED" },
          data: { status: "CANCELLED" },
        });
        const previouslySent = await tx.notification.count({
          where: {
            billId: notificationBillId,
            notificationId: { not: notificationId },
            deliveryStatus: { in: ["SENT", "DELIVERED"] },
          },
        });
        await tx.bill.update({
          where: { billId: notificationBillId },
          data: { notificationStatus: previouslySent ? "SENT" : "NOT_SENT", updatedAt: now },
        });
      }
      return cancelled;
    });
  }
  if (
    notificationRequiresPostedBill(notification.notificationType, Boolean(notification.bill)) &&
    (!notification.bill || !isFinalBillNotificationEligible(notification.bill))
  ) {
    const now = new Date();
    const notificationBillId = notification.billId;
    return prisma.$transaction(async (tx) => {
      const cancelled = await tx.notification.update({
        where: { notificationId },
        data: {
          deliveryStatus: "CANCELLED",
          failureReason: "Delivery blocked because the referenced bill has not been posted",
          lastAttemptAt: now,
          updatedAt: now,
        },
        include,
      });
      if (notificationBillId) {
        await tx.billNotification.updateMany({
          where: { billId: notificationBillId, status: "QUEUED" },
          data: { status: "CANCELLED" },
        });
        const previouslySent = await tx.notification.count({
          where: {
            billId: notificationBillId,
            notificationId: { not: notificationId },
            deliveryStatus: { in: ["SENT", "DELIVERED"] },
          },
        });
        await tx.bill.update({
          where: { billId: notificationBillId },
          data: { notificationStatus: previouslySent ? "SENT" : "NOT_SENT", updatedAt: now },
        });
      }
      return cancelled;
    });
  }

  if (
    notification.notificationType === "BALANCE_REMINDER" &&
    notification.channel === "SMS" &&
    notification.account
  ) {
    const settings = await prisma.systemSetting.findUnique({
      where: { settingId: 1n },
      select: { reconnectionFee: true },
    });
    const messageBody = withBalancePaymentLink(
      notification.messageBody,
      notification.account.accountId,
      notification.notificationType,
      notification.channel,
      notification.scheduledAt,
      {
        customerName: customerName(notification.account.customer),
        accountNumber: notification.account.accountNumber,
        balance: money(notification.account.currentBalance),
        reconnectionFee: Number(settings?.reconnectionFee ?? 1155),
      },
    );
    notification = await prisma.notification.update({
      where: { notificationId },
      data: { messageBody, updatedAt: new Date() },
      include: { provider: true, customer: true, account: { include: { customer: true } }, bill: { select: { status: true } } },
    });
  }

  const activeProviders = notification.provider
    ? []
    : await prisma.notificationProvider.findMany({
        where: { channel: notification.channel, status: "ACTIVE" },
        orderBy: [{ isDefault: "desc" }, { providerId: "asc" }],
        take: 2,
      });
  const provider =
    notification.provider ??
    activeProviders.find((candidate) => candidate.isDefault) ??
    (activeProviders.length === 1 ? activeProviders[0] : null);
  const attemptNumber = notification.retryCount + 1;
  const now = new Date();
  if (!provider) {
    await prisma.notificationDeliveryAttempt.create({
      data: {
        notificationId,
        attemptNumber,
        status: "FAILED",
        errorMessage: activeProviders.length > 1
          ? `Multiple active ${notification.channel} providers exist, but none is set as default.`
          : `No active ${notification.channel} provider is configured.`,
      },
    });
    return prisma.notification.update({
      where: { notificationId },
      data: {
        deliveryStatus: "FAILED",
        failureReason: activeProviders.length > 1
          ? `Multiple active ${notification.channel} providers exist, but none is set as default.`
          : `No active ${notification.channel} provider is configured.`,
        retryCount: attemptNumber,
        lastAttemptAt: now,
        updatedAt: now,
      },
      include,
    });
  }

  if (provider.providerType === "SMTP") {
    if (notification.channel !== "EMAIL") {
      return failAttempt(
        notification,
        provider,
        attemptNumber,
        "SMTP providers can only process email notifications.",
      );
    }
    try {
      const { configuration, transport } = await smtpTransport(provider);
      const emailSubject = notification.subject || "AquaFlow notification";
      const information = await transport.sendMail({
        from: {
          name: configuration.fromName,
          address: configuration.fromEmail,
        },
        to: notification.recipient,
        replyTo: configuration.replyTo || undefined,
        subject: emailSubject,
        text: notification.messageBody,
        html: emailHtml(emailSubject, notification.messageBody),
      });
      const reference = String(information.messageId || `SMTP-${Date.now()}`);
      await prisma.notificationDeliveryAttempt.create({
        data: {
          notificationId,
          providerId: provider.providerId,
          attemptNumber,
          status: "SENT",
          providerReference: reference,
          requestPayload: {
            recipient: notification.recipient,
            subject: notification.subject,
          },
          responsePayload: {
            accepted: information.accepted.map(String),
            rejected: information.rejected.map(String),
            messageId: reference,
          },
        },
      });
      const delivered = await prisma.notification.update({
        where: { notificationId },
        data: {
          providerId: provider.providerId,
          deliveryStatus: "SENT",
          externalReference: reference,
          sentAt: now,
          lastAttemptAt: now,
          failureReason: null,
          retryCount: attemptNumber,
          updatedAt: now,
        },
        include,
      });
      if (delivered.billId) await prisma.bill.update({ where: { billId: delivered.billId }, data: { notificationStatus: "SENT", updatedAt: now } });
      return delivered;
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "SMTP delivery failed.";
      return failAttempt(notification, provider, attemptNumber, reason);
    }
  }

  if (
    provider.providerType === "HTTP_API" &&
    provider.channel === "SMS" &&
    (provider.configuration as any)?.driver === "ONFON"
  ) {
    try {
      const accepted = await onfonRequest(
        provider,
        notification.recipient,
        notification.messageBody,
      );
      await prisma.notificationDeliveryAttempt.create({
        data: {
          notificationId,
          providerId: provider.providerId,
          attemptNumber,
          status: "SENT",
          providerReference: accepted.messageId,
          requestPayload: { recipient: accepted.number, senderId: (provider.configuration as any).senderId },
          responsePayload: accepted.result,
        },
      });
      const delivered = await prisma.notification.update({
        where: { notificationId },
        data: {
          providerId: provider.providerId,
          deliveryStatus: "SENT",
          externalReference: accepted.messageId,
          sentAt: now,
          lastAttemptAt: now,
          failureReason: null,
          retryCount: attemptNumber,
          updatedAt: now,
        },
        include,
      });
      if (delivered.billId) await prisma.bill.update({ where: { billId: delivered.billId }, data: { notificationStatus: "SENT", updatedAt: now } });
      return delivered;
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Onfon SMS delivery failed.";
      return failAttempt(notification, provider, attemptNumber, reason);
    }
  }

  if (provider.providerType !== "SIMULATED") {
    const reason = `${provider.providerName} is configured but its live connector is not enabled. Use a simulated provider until credentials are available.`;
    await prisma.notificationDeliveryAttempt.create({
      data: {
        notificationId,
        providerId: provider.providerId,
        attemptNumber,
        status: "FAILED",
        errorMessage: reason,
      },
    });
    return prisma.notification.update({
      where: { notificationId },
      data: {
        providerId: provider.providerId,
        deliveryStatus: "FAILED",
        failureReason: reason,
        retryCount: attemptNumber,
        lastAttemptAt: now,
        updatedAt: now,
      },
      include,
    });
  }

  const reference = `SIM-${notification.channel}-${Date.now()}-${notificationId}`;
  await prisma.notificationDeliveryAttempt.create({
    data: {
      notificationId,
      providerId: provider.providerId,
      attemptNumber,
      status: "DELIVERED",
      providerReference: reference,
      requestPayload: {
        recipient: notification.recipient,
        subject: notification.subject,
        message: notification.messageBody,
      },
      responsePayload: { accepted: true, simulated: true },
    },
  });
  const delivered = await prisma.notification.update({
    where: { notificationId },
    data: {
      providerId: provider.providerId,
      deliveryStatus: "DELIVERED",
      externalReference: reference,
      sentAt: now,
      deliveredAt: now,
      lastAttemptAt: now,
      failureReason: null,
      retryCount: attemptNumber,
      updatedAt: now,
    },
    include,
  });
  if (delivered.billId) await prisma.bill.update({ where: { billId: delivered.billId }, data: { notificationStatus: "SENT", updatedAt: now } });
  return delivered;
}

export async function processOne(notificationId: bigint) {
  const notification = await processOneDelivery(notificationId);
  await syncDebtNoticeDeliveryStatus(notification);
  return notification;
}

notificationsRouter.get("/dashboard", async (_req, res, next) => {
  try {
    const [total, queued, sent, delivered, failed, recent, groups] =
      await Promise.all([
        prisma.notification.count(),
        prisma.notification.count({ where: { deliveryStatus: "QUEUED" } }),
        prisma.notification.count({ where: { deliveryStatus: "SENT" } }),
        prisma.notification.count({ where: { deliveryStatus: "DELIVERED" } }),
        prisma.notification.count({ where: { deliveryStatus: "FAILED" } }),
        prisma.notification.findMany({
          include,
          orderBy: { createdAt: "desc" },
          take: 8,
        }),
        prisma.notification.groupBy({
          by: ["channel", "deliveryStatus"],
          _count: { _all: true },
        }),
      ]);
    const channelStats = new Map<string, {
      channel: string;
      count: number;
      queued: number;
      sent: number;
      delivered: number;
      failed: number;
    }>();
    for (const row of groups) {
      const stats = channelStats.get(row.channel) ?? {
        channel: row.channel,
        count: 0,
        queued: 0,
        sent: 0,
        delivered: 0,
        failed: 0,
      };
      const count = row._count._all;
      stats.count += count;
      if (row.deliveryStatus === "QUEUED") stats.queued += count;
      else if (row.deliveryStatus === "SENT") stats.sent += count;
      else if (row.deliveryStatus === "DELIVERED") stats.delivered += count;
      else if (row.deliveryStatus === "FAILED") stats.failed += count;
      channelStats.set(row.channel, stats);
    }
    res.json({
      total,
      queued,
      sent,
      delivered,
      failed,
      recent,
      byChannel: [...channelStats.values()].sort((a, b) => {
        const order = ["SMS", "PUSH"];
        const left = order.indexOf(a.channel);
        const right = order.indexOf(b.channel);
        return (left === -1 ? order.length : left) - (right === -1 ? order.length : right) || a.channel.localeCompare(b.channel);
      }),
    });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.get("/queue/count", async (_req, res, next) => {
  try {
    const queued = await prisma.notification.count({
      where: { deliveryStatus: "QUEUED" },
    });
    res.json({ queued });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.get("/targets", async (_req, res, next) => {
  try {
    const [accounts, bills, payments] = await Promise.all([
      prisma.customerAccount.findMany({
        where: { accountStatus: "ACTIVE" },
        include: { customer: true },
        orderBy: { accountNumber: "asc" },
      }),
      prisma.bill.findMany({
        where: { status: { in: ["POSTED", "PARTIALLY_PAID", "PAID"] } },
        include: {
          account: { include: { customer: true } },
          billingCycle: true,
        },
        orderBy: { createdAt: "desc" },
        take: 200,
      }),
      prisma.payment.findMany({
        where: { accountId: { not: null } },
        include: { account: { include: { customer: true } }, receipt: true },
        orderBy: { createdAt: "desc" },
        take: 200,
      }),
    ]);
    res.json({
      accounts: accounts.map((a) => ({
        ...a,
        customerName: customerName(a.customer),
      })),
      bills: bills.map((b) => ({
        ...b,
        customerName: customerName(b.account.customer),
      })),
      payments: payments.map((p) => ({
        ...p,
        customerName: customerName(p.account?.customer),
      })),
    });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.get("/templates", async (_req, res, next) => {
  try {
    res.json(
      await prisma.notificationTemplate.findMany({
        include: { creator: true },
        orderBy: [{ notificationType: "asc" }, { channel: "asc" }],
      }),
    );
  } catch (error) {
    next(error);
  }
});

notificationsRouter.post(
  "/templates",
  administrators,
  async (req, res, next) => {
    const parsed = z
      .object({
        templateCode: z.string().min(2),
        templateName: z.string().min(2),
        notificationType: z.string().min(2),
        channel: z.enum(["SMS", "EMAIL", "PUSH"]),
        subject: z.string().optional().nullable(),
        messageBody: z.string().min(2),
        description: z.string().optional().nullable(),
        variables: z.array(z.string()).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ error: parsed.error.flatten() });
    try {
      res.status(201).json(
        await prisma.notificationTemplate.create({
          data: {
            ...parsed.data,
            templateCode: parsed.data.templateCode.toUpperCase(),
            createdBy: uid(req),
          },
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

notificationsRouter.patch(
  "/templates/:id",
  administrators,
  async (req, res, next) => {
    const templateId = id.safeParse(req.params.id);
    const parsed = z
      .object({
        templateName: z.string().min(2).optional(),
        subject: z.string().nullable().optional(),
        messageBody: z.string().min(2).optional(),
        description: z.string().nullable().optional(),
        status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
      })
      .safeParse(req.body);
    if (!templateId.success || !parsed.success)
      return res.status(400).json({ error: "Invalid template update" });
    try {
      res.json(
        await prisma.notificationTemplate.update({
          where: { templateId: templateId.data },
          data: { ...parsed.data, updatedAt: new Date() },
        }),
      );
    } catch (error) {
      next(error);
    }
  },
);

notificationsRouter.get("/providers", async (_req, res, next) => {
  try {
    res.json(
      await prisma.notificationProvider.findMany({
        select: {
          ...providerPublicSelect,
          creator: {
            select: { userId: true, firstName: true, lastName: true },
          },
        },
        orderBy: [{ channel: "asc" }, { providerName: "asc" }],
      }),
    );
  } catch (error) {
    next(error);
  }
});

notificationsRouter.post(
  "/providers",
  administrators,
  async (req, res, next) => {
    const parsed = z
      .object({
        providerCode: z.string().min(2),
        providerName: z.string().min(2),
        channel: z.enum(["SMS", "EMAIL", "PUSH"]),
        providerType: z
          .enum(["SIMULATED", "HTTP_API", "SMTP"])
          .default("SIMULATED"),
        endpointUrl: z.string().url().optional().nullable(),
        isDefault: z.boolean().default(false),
        remarks: z.string().optional().nullable(),
      })
      .safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ error: parsed.error.flatten() });
    if (parsed.data.providerType === "SMTP" && parsed.data.channel !== "EMAIL")
      return res
        .status(400)
        .json({ error: "SMTP providers must use the EMAIL channel." });
    if (["SMTP", "HTTP_API"].includes(parsed.data.providerType) && parsed.data.isDefault)
      return res.status(409).json({
        error:
          "Create and configure the live provider before making it default.",
      });
    try {
      const result = await prisma.$transaction(async (tx) => {
        if (parsed.data.isDefault)
          await tx.notificationProvider.updateMany({
            where: { channel: parsed.data.channel },
            data: { isDefault: false },
          });
        return tx.notificationProvider.create({
          data: {
            ...parsed.data,
            providerCode: parsed.data.providerCode.toUpperCase(),
            ...(["SMTP", "HTTP_API"].includes(parsed.data.providerType)
              ? { status: "INACTIVE", isDefault: false }
              : {}),
            createdBy: uid(req),
          },
        });
      });
      const { encryptedSecret: _secret, ...safeResult } = result;
      res.status(201).json({
        ...safeResult,
        secretConfigured: Boolean(result.encryptedSecret),
      });
    } catch (error) {
      next(error);
    }
  },
);

notificationsRouter.patch(
  "/providers/:id",
  administrators,
  async (req, res, next) => {
    const providerId = id.safeParse(req.params.id);
    const parsed = z
      .object({
        providerName: z.string().min(2).optional(),
        endpointUrl: z.string().url().nullable().optional(),
        isDefault: z.boolean().optional(),
        status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
        remarks: z.string().nullable().optional(),
      })
      .safeParse(req.body);
    if (!providerId.success || !parsed.success)
      return res.status(400).json({ error: "Invalid provider update" });
    try {
      const current = await prisma.notificationProvider.findUniqueOrThrow({
        where: { providerId: providerId.data },
      });
      if (
        ["SMTP", "HTTP_API"].includes(current.providerType) &&
        (parsed.data.isDefault || parsed.data.status === "ACTIVE") &&
        (!current.encryptedSecret || !current.configuration)
      )
        return res.status(409).json({
          error:
            "Configure and test the provider credentials before activating this provider.",
        });
      const result = await prisma.$transaction(async (tx) => {
        if (parsed.data.isDefault)
          await tx.notificationProvider.updateMany({
            where: { channel: current.channel },
            data: { isDefault: false },
          });
        return tx.notificationProvider.update({
          where: { providerId: providerId.data },
          data: { ...parsed.data, updatedAt: new Date() },
        });
      });
      const { encryptedSecret: _secret, ...safeResult } = result;
      res.json({
        ...safeResult,
        secretConfigured: Boolean(result.encryptedSecret),
      });
    } catch (error) {
      next(error);
    }
  },
);

notificationsRouter.put(
  "/providers/:id/smtp",
  administrators,
  async (req, res, next) => {
    const providerId = id.safeParse(req.params.id);
    const parsed = smtpConfigurationSchema
      .extend({ password: z.string().min(8).max(500).optional() })
      .safeParse(req.body);
    if (!providerId.success || !parsed.success)
      return res.status(400).json({ error: "Invalid SMTP configuration" });
    try {
      const current = await prisma.notificationProvider.findUniqueOrThrow({
        where: { providerId: providerId.data },
      });
      if (current.channel !== "EMAIL" || current.providerType !== "SMTP")
        return res.status(409).json({
          error: "The selected provider is not an SMTP email provider.",
        });
      if (!parsed.data.password && !current.encryptedSecret)
        return res.status(400).json({ error: "SMTP password is required." });
      const { password, ...configuration } = parsed.data;
      const updated = await prisma.notificationProvider.update({
        where: { providerId: providerId.data },
        data: {
          configuration,
          ...(password
            ? {
                encryptedSecret: encryptProviderSecret(password),
                secretConfiguredAt: new Date(),
              }
            : {}),
          updatedAt: new Date(),
        },
        select: providerPublicSelect,
      });
      res.json({ ...updated, secretConfigured: true });
    } catch (error) {
      next(error);
    }
  },
);

notificationsRouter.put(
  "/providers/:id/onfon",
  administrators,
  async (req, res, next) => {
    const providerId = id.safeParse(req.params.id);
    const parsed = onfonConfigurationSchema.extend({
      apiKey: z.string().trim().min(8).optional(),
      clientId: z.string().trim().min(8).optional(),
      accessKey: z.string().trim().min(8).optional(),
      callbackToken: z.string().trim().min(24).optional(),
    }).safeParse(req.body);
    if (!providerId.success || !parsed.success)
      return res.status(400).json({ error: "Invalid Onfon configuration." });
    try {
      const current = await prisma.notificationProvider.findUniqueOrThrow({ where: { providerId: providerId.data } });
      if (current.channel !== "SMS" || current.providerType !== "HTTP_API")
        return res.status(409).json({ error: "The selected provider is not an HTTP API SMS provider." });
      let existing: any = {};
      if (current.encryptedSecret) {
        try { existing = JSON.parse(decryptProviderSecret(current.encryptedSecret)); } catch { existing = {}; }
      }
      const secrets = {
        apiKey: parsed.data.apiKey || existing.apiKey,
        clientId: parsed.data.clientId || existing.clientId,
        accessKey: parsed.data.accessKey || existing.accessKey,
        callbackToken: parsed.data.callbackToken || existing.callbackToken,

        
      };
      const validSecrets = onfonSecretSchema.safeParse(secrets);
      if (!validSecrets.success)
        return res.status(400).json({ error: "All Onfon credentials and a callback token are required." });
      const { apiKey: _a, clientId: _c, accessKey: _k, callbackToken: _t, ...configuration } = parsed.data;
      const updated = await prisma.notificationProvider.update({
        where: { providerId: providerId.data },
        data: {
          endpointUrl: configuration.endpointUrl,
          configuration,
          encryptedSecret: encryptProviderSecret(JSON.stringify(validSecrets.data)),
          secretConfiguredAt: new Date(),
          updatedAt: new Date(),
        },
        select: providerPublicSelect,
      });
      res.json({ ...updated, secretConfigured: true });
    } catch (error) { next(error); }
  },
);

notificationsRouter.get(
  "/providers/:id/onfon/balance",
  administrators,
  async (req, res, next) => {
    const providerId = id.safeParse(req.params.id);
    if (!providerId.success) return res.status(400).json({ error: "Invalid provider." });
    try {
      const provider = await prisma.notificationProvider.findUniqueOrThrow({ where: { providerId: providerId.data } });
      const { secrets } = onfonSettings(provider);
      const url = new URL("https://api.onfonmedia.co.ke/v1/sms/Balance");
      url.searchParams.set("ApiKey", secrets.apiKey);
      url.searchParams.set("ClientId", secrets.clientId);
      let response: Response;
      try {
        response = await fetch(url, { headers: { "Content-Type": "application/json", AccessKey: secrets.accessKey }, signal: AbortSignal.timeout(20_000) });
      } catch (error) {
        return res.status(502).json({ error: onfonConnectionError(error) });
      }
      const result: any = await response.json().catch(() => ({}));
      if (!response.ok || Number(result.ErrorCode) !== 0) return res.status(502).json({ error: result.ErrorDescription || `Onfon returned HTTP ${response.status}.` });
      res.json({ message: "Onfon connection verified.", balance: result.Data?.[0]?.Credits ?? "Available" });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : "Onfon balance check failed." });
    }
  },
);

notificationsRouter.post(
  "/providers/:id/onfon/test",
  administrators,
  async (req, res, next) => {
    const providerId = id.safeParse(req.params.id);
    const parsed = z.object({ recipient: z.string().trim().min(9), message: z.string().trim().min(2).max(1000).default("AquaFlow Onfon SMS configuration test.") }).safeParse(req.body);
    if (!providerId.success || !parsed.success) return res.status(400).json({ error: "A valid test mobile number is required." });
    try {
      const provider = await prisma.notificationProvider.findUniqueOrThrow({ where: { providerId: providerId.data } });
      const accepted = await onfonRequest(provider, parsed.data.recipient, parsed.data.message);
      res.json({
        message: accepted.returnedMessageId
          ? "Test SMS accepted by Onfon."
          : "Test SMS accepted by Onfon (the gateway did not return a provider message ID).",
        reference: accepted.messageId,
      });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : "Onfon test failed." });
    }
  },
);

notificationsRouter.post(
  "/providers/:id/test",
  administrators,
  async (req, res, next) => {
    const providerId = id.safeParse(req.params.id);
    const parsed = z
      .object({ recipient: z.string().email() })
      .safeParse(req.body);
    if (!providerId.success || !parsed.success)
      return res.status(400).json({ error: "A valid test email is required." });
    try {
      const provider = await prisma.notificationProvider.findUniqueOrThrow({
        where: { providerId: providerId.data },
      });
      if (provider.channel !== "EMAIL" || provider.providerType !== "SMTP")
        return res.status(409).json({
          error: "The selected provider is not an SMTP email provider.",
        });
      const { configuration, transport } = await smtpTransport(provider);
      await transport.verify();
      const information = await transport.sendMail({
        from: {
          name: configuration.fromName,
          address: configuration.fromEmail,
        },
        to: parsed.data.recipient,
        replyTo: configuration.replyTo || undefined,
        subject: "AquaFlow SMTP configuration test",
        text: "Your AquaFlow SMTP email provider is configured correctly.",
        html: emailHtml(
          "SMTP configuration successful",
          "Your AquaFlow SMTP email provider is configured correctly.\n\nYou can now activate this provider and use it for customer notifications.",
        ),
      });
      res.json({
        message: "SMTP connection verified and test email accepted.",
        reference: String(information.messageId ?? ""),
      });
    } catch (error) {
      const rawMessage =
        error instanceof Error ? error.message : "SMTP verification failed.";
      const message = /ETIMEDOUT|timeout/i.test(rawMessage)
        ? "SMTP connection timed out. This computer or network is blocking the configured SMTP port. Allow outbound SMTP in the firewall/router, or try port 465 with Direct TLS enabled."
        : rawMessage;
      res.status(502).json({ error: message });
    }
  },
);

notificationsRouter.get("/", async (req, res, next) => {
  try {
    const status = String(req.query.status ?? "");
    const channel = String(req.query.channel ?? "");
    const search = String(req.query.search ?? "").trim();
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(1000, Math.max(10, Number(req.query.pageSize) || 1000));
    const where: any = {};
    if (status) where.deliveryStatus = status;
    if (channel) where.channel = channel;
    if (search)
      where.OR = [
        { recipient: { contains: search, mode: "insensitive" } },
        { subject: { contains: search, mode: "insensitive" } },
        {
          account: { accountNumber: { contains: search, mode: "insensitive" } },
        },
      ];
    const [items, total] = await prisma.$transaction([
      prisma.notification.findMany({
        where,
        include,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.notification.count({ where }),
    ]);
    res.json({ items, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.get("/audience", managers, async (req, res, next) => {
  const parsed = z
    .object({
      search: z.string().trim().max(100).default(""),
      minimumBalance: z.coerce.number().min(0).default(0.01),
      accountStatuses: z.string().trim().default("").transform((value) => value ? value.split(",").filter(Boolean) : []),
      zoneIds: z.string().trim().default("").transform((value, context) => {
        const values = value ? value.split(",").filter(Boolean) : [];
        if (values.some((item) => !/^\d+$/.test(item))) context.addIssue({ code: z.ZodIssueCode.custom, message: "Zone IDs must be numeric" });
        return values;
      }),
      categoryIds: z.string().trim().default("").transform((value, context) => {
        const values = value ? value.split(",").filter(Boolean) : [];
        if (values.some((item) => !/^\d+$/.test(item))) context.addIssue({ code: z.ZodIssueCode.custom, message: "Category IDs must be numeric" });
        return values;
      }),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(10).max(1000).default(1000),
    })
    .safeParse(req.query);
  if (!parsed.success)
    return res.status(400).json({ error: parsed.error.flatten() });
  try {
    const { search, minimumBalance, accountStatuses, zoneIds, categoryIds, page, pageSize } =
      parsed.data;
    const where: any = {
      currentBalance: { gte: minimumBalance },
      ...(accountStatuses.length ? { accountStatus: { in: accountStatuses } } : {}),
      ...(zoneIds.length ? { property: { zoneId: { in: zoneIds.map(BigInt) } } } : {}),
      ...(categoryIds.length ? { categoryId: { in: categoryIds.map(BigInt) } } : {}),
      ...(search
        ? {
            OR: [
              {
                accountNumber: {
                  contains: search,
                  mode: "insensitive",
                },
              },
              {
                customer: {
                  firstName: { contains: search, mode: "insensitive" },
                },
              },
              {
                customer: {
                  middleName: { contains: search, mode: "insensitive" },
                },
              },
              {
                customer: {
                  lastName: { contains: search, mode: "insensitive" },
                },
              },
              {
                customer: {
                  organizationName: {
                    contains: search,
                    mode: "insensitive",
                  },
                },
              },
              { customer: { phoneNumber: { contains: search } } },
              {
                customer: {
                  emailAddress: { contains: search, mode: "insensitive" },
                },
              },
            ],
          }
        : {}),
    };
    const [items, total, balance] = await Promise.all([
      prisma.customerAccount.findMany({
        where,
        include: { customer: true, category: true, property: { include: { zone: true } } },
        orderBy: [{ currentBalance: "desc" }, { accountNumber: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.customerAccount.count({ where }),
      prisma.customerAccount.aggregate({
        where,
        _sum: { currentBalance: true },
      }),
    ]);
    res.json({
      items: items.map((account) => ({
        ...account,
        customerName: customerName(account.customer),
        hasSms: Boolean(account.customer.phoneNumber) && !account.customer.smsOptOut,
        smsOptOut: account.customer.smsOptOut,
        hasEmail: Boolean(account.customer.emailAddress),
      })),
      total,
      page,
      pageSize,
      totalBalance: balance._sum.currentBalance ?? 0,
    });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.get("/broadcast-audience", managers, async (_req, res, next) => {
  try {
    const where = { status: "ACTIVE", phoneNumber: { not: "" }, smsOptOut: false };
    const [totalCustomers, smsReady, missingPhone, smsOptOut] = await Promise.all([
      prisma.customer.count({ where: { status: "ACTIVE" } }),
      prisma.customer.count({ where }),
      prisma.customer.count({ where: { status: "ACTIVE", phoneNumber: "" } }),
      prisma.customer.count({ where: { status: "ACTIVE", phoneNumber: { not: "" }, smsOptOut: true } }),
    ]);
    res.json({ totalCustomers, smsReady, missingPhone, smsOptOut });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.post("/send-general-broadcast", managers, async (req, res, next) => {
  const parsed = z.object({
    message: z.string().trim().min(1).max(1000),
    scheduledAt: z.coerce.date().optional().nullable(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  try {
    const customers = await prisma.customer.findMany({
      where: { status: "ACTIVE", phoneNumber: { not: "" }, smsOptOut: false },
      select: { customerId: true, customerNumber: true, customerType: true, organizationName: true, firstName: true, middleName: true, lastName: true, phoneNumber: true },
      orderBy: { customerNumber: "asc" },
    });
    const queued = customers.length ? await prisma.notification.findMany({
      where: {
        customerId: { in: customers.map((customer) => customer.customerId) },
        notificationType: "GENERAL",
        channel: "SMS",
        deliveryStatus: "QUEUED",
      },
      select: { customerId: true },
    }) : [];
    const queuedIds = new Set(queued.map((notification) => String(notification.customerId)));
    const data = customers.flatMap((customer) => {
      if (queuedIds.has(String(customer.customerId))) return [];
      const values = { customer_name: customerName(customer), customer_number: customer.customerNumber };
      return [{
        customerId: customer.customerId,
        notificationType: "GENERAL",
        channel: "SMS",
        recipient: customer.phoneNumber,
        messageBody: render(parsed.data.message, values),
        scheduledAt: parsed.data.scheduledAt,
        requestedBy: uid(req),
        metadata: { targetType: "ALL_ACTIVE_CUSTOMERS", campaignType: "GENERAL_SMS_BROADCAST" },
      }];
    });
    if (!data.length) return res.status(409).json({ error: "No SMS messages were queued. Equivalent messages may already be waiting in the delivery queue." });
    const created = await prisma.notification.createMany({ data });
    res.status(201).json({
      audience: customers.length,
      created: created.count,
      skippedDuplicate: customers.length - data.length,
      queued: true,
    });
  } catch (error) {
    next(error);
  }
});

const mobileAppCampaignCustomerSelect = {
  customerId: true,
  customerNumber: true,
  customerType: true,
  firstName: true,
  middleName: true,
  lastName: true,
  organizationName: true,
  phoneNumber: true,
  smsOptOut: true,
  accounts: {
    select: { accountId: true, accountNumber: true },
    orderBy: { accountNumber: "asc" as const },
  },
  notifications: {
    where: { notificationType: MOBILE_APP_LAUNCH_NOTIFICATION_TYPE },
    select: { notificationId: true },
    take: 1,
  },
  users: {
    where: { userType: "CUSTOMER" },
    select: { username: true },
    take: 1,
  },
} as const;

function mobileAppPasswordName(customer: { lastName: string | null; organizationName: string | null }) {
  return customer.lastName?.trim() || customer.organizationName?.trim() || "";
}

function mobileAppCampaignExclusion(customer: {
  phoneNumber: string;
  smsOptOut: boolean;
  lastName: string | null;
  organizationName: string | null;
  accounts: Array<{ accountNumber: string }>;
  notifications: Array<{ notificationId: bigint }>;
}) {
  if (!customer.phoneNumber.trim()) return "missingPhone";
  if (customer.smsOptOut) return "smsOptOut";
  if (!mobileAppPasswordName(customer)) return "missingPasswordName";
  if (!customer.accounts.length) return "missingAccount";
  try {
    mobileAppPasswordAccountPart(customer.accounts[0].accountNumber);
  } catch {
    return "invalidAccount";
  }
  if (customer.notifications.length) return "alreadyPrepared";
  return null;
}

notificationsRouter.get("/mobile-app-launch/audience", portalCampaignManagers, async (_req, res, next) => {
  try {
    const customers = await prisma.customer.findMany({
      where: { status: "ACTIVE" },
      select: mobileAppCampaignCustomerSelect,
      orderBy: { customerNumber: "asc" },
    });
    const counts: Record<string, number> = {
      activeCustomers: customers.length,
      eligible: 0,
      missingPhone: 0,
      smsOptOut: 0,
      missingPasswordName: 0,
      missingAccount: 0,
      invalidAccount: 0,
      alreadyPrepared: 0,
    };
    const eligibleCustomers = [];
    for (const customer of customers) {
      const exclusion = mobileAppCampaignExclusion(customer);
      counts[exclusion || "eligible"] += 1;
      if (!exclusion) {
        const accountNumber = customer.accounts[0].accountNumber;
        const passwordPreview = mobileAppInitialPassword(mobileAppPasswordName(customer), accountNumber);
        const usernamePreview = customer.users[0]?.username || preferredCustomerPortalUsername(customer.customerNumber);
        eligibleCustomers.push({
          customerId: customer.customerId.toString(),
          customerNumber: customer.customerNumber,
          customerName: customerName(customer),
          phoneNumber: customer.phoneNumber,
          accountNumber,
          passwordPreview,
          usernamePreview,
        });
      }
    }
    res.json({
      ...counts,
      eligibleCustomers,
      template: MOBILE_APP_LAUNCH_SMS_TEMPLATE,
      passwordRule: "Surname + numeric part of the primary account number with leading zeros removed. Example: OMENTA + ACC-08407 = OMENTA8407. Zeros inside the number are preserved.",
    });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.post("/mobile-app-launch/prepare", portalCampaignManagers, async (req, res, next) => {
  const parsed = z.object({
    confirmation: z.literal("GENERATE AND QUEUE"),
    selectionMode: z.enum(["SELECTED", "ALL"]).default("SELECTED"),
    customerIds: z.array(id).max(100).default([]),
    batchSize: z.coerce.number().int().min(1).max(100).default(100),
  }).superRefine((value, context) => {
    if (value.selectionMode === "SELECTED" && !value.customerIds.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["customerIds"], message: "Select at least one customer" });
    }
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Campaign confirmation is required" });

  try {
    const customers = await prisma.customer.findMany({
      where: { status: "ACTIVE" },
      select: mobileAppCampaignCustomerSelect,
      orderBy: { customerNumber: "asc" },
    });
    const allEligible = customers.filter((customer) => !mobileAppCampaignExclusion(customer));
    const selectedIds = new Set(parsed.data.customerIds.map(String));
    const selectedCustomers = customers.filter((customer) => selectedIds.has(customer.customerId.toString()));
    const skippedAlreadyPrepared = parsed.data.selectionMode === "SELECTED"
      ? selectedCustomers.filter((customer) => customer.notifications.length > 0).length
      : 0;
    const eligible = (parsed.data.selectionMode === "ALL"
      ? allEligible
      : selectedCustomers.filter((customer) => !mobileAppCampaignExclusion(customer)))
      .slice(0, parsed.data.batchSize);
    if (!eligible.length) return res.json({
      eligible: 0,
      created: 0,
      failed: 0,
      failures: [],
      sent: 0,
      deliveryFailed: 0,
      deliveryErrors: [],
      skippedAlreadyPrepared,
      remainingEligible: parsed.data.selectionMode === "ALL" ? allEligible.length : 0,
      queued: false,
    });

    let created = 0;
    const createdIds: bigint[] = [];
    const failures: Array<{ customerNumber: string; reason: string }> = [];
    const preparedCustomers = eligible.map((customer) => ({
      customer,
      password: mobileAppInitialPassword(mobileAppPasswordName(customer), customer.accounts[0].accountNumber),
    }));
    const passwordHashes = await hashPasswordBatch(preparedCustomers.map((item) => item.password), 10);
    for (const [preparedIndex, prepared] of preparedCustomers.entries()) {
      const customer = prepared.customer;
      const primaryAccount = customer.accounts[0];
      const password = prepared.password;
      const passwordHash = passwordHashes[preparedIndex];
      const displayName = customer.organizationName ||
        [customer.firstName, customer.middleName, customer.lastName].filter(Boolean).join(" ") ||
        customer.customerNumber;
      const nameParts = displayName.trim().split(/\s+/);

      try {
        const notificationId = await prisma.$transaction(async (tx) => {
          const duplicate = await tx.notification.findFirst({
            where: { customerId: customer.customerId, notificationType: MOBILE_APP_LAUNCH_NOTIFICATION_TYPE },
            select: { notificationId: true },
          });
          if (duplicate) throw new Error("Campaign credentials were already prepared");

          const portalUsername = await resolveCustomerPortalUsername(
            customer.customerNumber,
            customer.customerId,
            (username) => tx.user.findUnique({ where: { username }, select: { customerId: true } }),
          );
          const existing = await tx.user.findFirst({
            where: { OR: [{ username: customer.customerNumber }, { customerId: customer.customerId }] },
          });
          const phoneOwner = await tx.user.findUnique({
            where: { phoneNumber: customer.phoneNumber },
            select: { userId: true },
          });
          const portalPhoneNumber = !phoneOwner || phoneOwner.userId === existing?.userId
            ? customer.phoneNumber
            : null;
          const common = {
            username: portalUsername,
            firstName: nameParts[0] || "Customer",
            lastName: nameParts.slice(1).join(" ") || "Account",
            phoneNumber: portalPhoneNumber,
            passwordHash,
            userType: "CUSTOMER",
            customerId: customer.customerId,
            status: "ACTIVE",
          };
          const user = existing
            ? await tx.user.update({ where: { userId: existing.userId }, data: common })
            : await tx.user.create({
                data: {
                  ...common,
                  emailAddress: `${customer.customerNumber.toLowerCase()}@customer.samdamte.local`,
                },
              });

          await Promise.all(customer.accounts.map((account, index) =>
            tx.customerAccountAccess.upsert({
              where: { userId_accountId: { userId: user.userId, accountId: account.accountId } },
              update: { status: "ACTIVE", accessRole: "OWNER", verifiedAt: new Date(), isDefault: index === 0 },
              create: {
                userId: user.userId,
                accountId: account.accountId,
                status: "ACTIVE",
                accessRole: "OWNER",
                verifiedAt: new Date(),
                isDefault: index === 0,
              },
            }),
          ));
          const notification = await tx.notification.create({
            data: {
              customerId: customer.customerId,
              accountId: primaryAccount.accountId,
              notificationType: MOBILE_APP_LAUNCH_NOTIFICATION_TYPE,
              channel: "SMS",
              recipient: customer.phoneNumber,
              messageBody: renderMobileAppLaunchSms(user.username, password),
              requestedBy: uid(req),
              metadata: {
                targetType: "ALL_ACTIVE_CUSTOMERS",
                campaignType: MOBILE_APP_LAUNCH_NOTIFICATION_TYPE,
                accountNumber: primaryAccount.accountNumber,
                passwordRule: "SURNAME_PLUS_ACCOUNT_WITHOUT_LEADING_ZEROS",
              },
            },
            select: { notificationId: true },
          });
          return notification.notificationId;
        });
        createdIds.push(notificationId);
        created += 1;
      } catch (error) {
        failures.push({
          customerNumber: customer.customerNumber,
          reason: error instanceof Error ? error.message : "Portal credentials could not be prepared",
        });
      }
    }

    const processed: any[] = [];
    const deliveryErrors: Array<{ notificationId: string; reason: string }> = [];
    const concurrency = 10;
    for (let offset = 0; offset < createdIds.length; offset += concurrency) {
      processed.push(...(await Promise.all(
        createdIds.slice(offset, offset + concurrency).map(async (notificationId) => {
          try {
            return await processOne(notificationId);
          } catch (error) {
            deliveryErrors.push({
              notificationId: notificationId.toString(),
              reason: error instanceof Error ? error.message : "SMS delivery processing failed",
            });
            return null;
          }
        }),
      )));
    }
    const sent = processed.filter((notification) =>
      notification && ["SENT", "DELIVERED"].includes(notification.deliveryStatus),
    ).length;
    const deliveryFailed = processed.filter((notification) =>
      !notification || !["SENT", "DELIVERED"].includes(notification.deliveryStatus),
    ).length;
    for (const notification of processed) {
      if (notification && !["SENT", "DELIVERED"].includes(notification.deliveryStatus)) {
        deliveryErrors.push({
          notificationId: notification.notificationId.toString(),
          reason: notification.failureReason || `Delivery status is ${notification.deliveryStatus}`,
        });
      }
    }

    res.status(201).json({
      eligible: eligible.length,
      created,
      failed: failures.length,
      failures: failures.slice(0, 25),
      sent,
      deliveryFailed,
      deliveryErrors: deliveryErrors.slice(0, 25),
      skippedAlreadyPrepared,
      remainingEligible: parsed.data.selectionMode === "ALL"
        ? Math.max(0, allEligible.length - created)
        : 0,
      queued: deliveryFailed > 0,
    });
  } catch (error) {
    console.error("Mobile app launch batch failed", error);
    res.status(500).json({
      error: error instanceof Error ? `Mobile app launch batch failed: ${error.message}` : "Mobile app launch batch failed",
      code: "MOBILE_APP_LAUNCH_BATCH_FAILED",
    });
  }
});

notificationsRouter.post("/send-bulk", managers, async (req, res, next) => {
  const audienceFilters = z.object({
    search: z.string().trim().max(100).default(""),
    minimumBalance: z.coerce.number().min(0).default(0.01),
    accountStatuses: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
    zoneIds: z.array(id).max(100).default([]),
    categoryIds: z.array(id).max(100).default([]),
  });
  const parsed = z
    .object({
      selectionMode: z.enum(["SELECTED", "FILTER"]),
      accountIds: z.array(id).max(1000).default([]),
      filters: audienceFilters,
      notificationType: z.enum(["GENERAL", "BALANCE_REMINDER"]),
      channels,
      subject: z.string().optional(),
      message: z.string().optional(),
      scheduledAt: z.coerce.date().optional().nullable(),
    })
    .safeParse(req.body);
  if (!parsed.success)
    return res.status(400).json({ error: parsed.error.flatten() });
  if (
    parsed.data.notificationType === "GENERAL" &&
    !parsed.data.message?.trim()
  )
    return res.status(400).json({
      error: "A custom message is required for a general notification.",
    });
  if (
    parsed.data.selectionMode === "SELECTED" &&
    !parsed.data.accountIds.length
  )
    return res.status(400).json({ error: "Select at least one account." });
  try {
    const { filters } = parsed.data;
    const filteredWhere: any = {
      currentBalance: { gte: filters.minimumBalance },
      ...(filters.accountStatuses.length ? { accountStatus: { in: filters.accountStatuses } } : {}),
      ...(filters.zoneIds.length ? { property: { zoneId: { in: filters.zoneIds } } } : {}),
      ...(filters.categoryIds.length ? { categoryId: { in: filters.categoryIds } } : {}),
      ...(filters.search
        ? {
            OR: [
              {
                accountNumber: {
                  contains: filters.search,
                  mode: "insensitive",
                },
              },
              {
                customer: {
                  firstName: {
                    contains: filters.search,
                    mode: "insensitive",
                  },
                },
              },
              {
                customer: {
                  middleName: {
                    contains: filters.search,
                    mode: "insensitive",
                  },
                },
              },
              {
                customer: {
                  lastName: {
                    contains: filters.search,
                    mode: "insensitive",
                  },
                },
              },
              {
                customer: {
                  organizationName: {
                    contains: filters.search,
                    mode: "insensitive",
                  },
                },
              },
              { customer: { phoneNumber: { contains: filters.search } } },
              {
                customer: {
                  emailAddress: { contains: filters.search, mode: "insensitive" },
                },
              },
            ],
          }
        : {}),
    };
    const accounts = await prisma.customerAccount.findMany({
      where:
        parsed.data.selectionMode === "SELECTED"
          ? { accountId: { in: parsed.data.accountIds }, ...filteredWhere }
          : filteredWhere,
      include: { customer: true },
      orderBy: { accountNumber: "asc" },
    });
    const templateEntries = await Promise.all(
      parsed.data.channels.map(async (channel) => ({
        channel,
        template: await activeTemplate(
          parsed.data.notificationType,
          channel,
        ),
      })),
    );
    const unavailableChannels = templateEntries
      .filter(({ template }) => !template && !parsed.data.message)
      .map(({ channel }) => channel);
    const balanceReminderSettings =
      parsed.data.notificationType === "BALANCE_REMINDER" &&
      parsed.data.channels.includes("SMS")
        ? await prisma.systemSetting.findUnique({
            where: { settingId: 1n },
            select: { reconnectionFee: true },
          })
        : null;
    const queuedDuplicates = accounts.length
      ? await prisma.notification.findMany({
          where: {
            accountId: { in: accounts.map((account) => account.accountId) },
            notificationType: parsed.data.notificationType,
            channel: { in: parsed.data.channels },
            deliveryStatus: "QUEUED",
          },
          select: { accountId: true, channel: true },
        })
      : [];
    const queuedDuplicateKeys = new Set(
      queuedDuplicates.map((row) => `${String(row.accountId)}:${row.channel}`),
    );
    const data: any[] = [];
    const skipped = {
      missingSms: 0,
      smsOptOut: 0,
      missingEmail: 0,
      unavailableTemplate: 0,
      duplicateQueued: 0,
    };
    for (const account of accounts) {
      const values: Record<string, string> = {
        customer_name: customerName(account.customer),
        account_number: account.accountNumber,
        balance: money(account.currentBalance),
      };
      for (const { channel, template } of templateEntries) {
        if (channel === "SMS" && account.customer.smsOptOut) {
          skipped.smsOptOut += 1;
          continue;
        }
        if (queuedDuplicateKeys.has(`${String(account.accountId)}:${channel}`)) {
          skipped.duplicateQueued += 1;
          continue;
        }
        if (!template && !parsed.data.message) {
          skipped.unavailableTemplate += 1;
          continue;
        }
        const recipient =
          channel === "EMAIL"
            ? account.customer.emailAddress
            : channel === "SMS"
              ? account.customer.phoneNumber
              : account.accountNumber;
        if (!recipient) {
          if (channel === "EMAIL") skipped.missingEmail += 1;
          if (channel === "SMS") skipped.missingSms += 1;
          continue;
        }
        data.push({
          templateId: template?.templateId,
          customerId: account.customerId,
          accountId: account.accountId,
          notificationType: parsed.data.notificationType,
          channel,
          recipient,
          subject: render(parsed.data.subject ?? template?.subject, values),
          messageBody: withBalancePaymentLink(
            render(parsed.data.message ?? template?.messageBody ?? "", values),
            account.accountId,
            parsed.data.notificationType,
            channel,
            parsed.data.scheduledAt,
            {
              customerName: customerName(account.customer),
              accountNumber: account.accountNumber,
              balance: money(account.currentBalance),
              reconnectionFee: Number(
                balanceReminderSettings?.reconnectionFee ?? 1155,
              ),
            },
          ),
          scheduledAt: parsed.data.scheduledAt,
          requestedBy: uid(req),
          metadata: {
            targetType: "BULK_ACCOUNT",
            selectionMode: parsed.data.selectionMode,
          },
        });
      }
    }
    if (!data.length)
      return res.status(409).json({
        error:
          unavailableChannels.length
            ? `No notifications were queued because these channels have no active template: ${unavailableChannels.join(", ")}. Add a custom message or activate the required template.`
            : skipped.duplicateQueued > 0
              ? "No notifications were queued because equivalent notifications are already waiting in the delivery queue."
            : "No notifications were queued. Confirm that the selected accounts have contact details for the chosen channels.",
        skipped,
        unavailableChannels,
      });
    const created = await prisma.notification.createMany({ data });
    res.status(201).json({
      accounts: accounts.length,
      created: created.count,
      skipped,
      unavailableChannels,
      queued: true,
    });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.post("/send", managers, async (req, res, next) => {
  const parsed = z
    .object({
      targetType: z.enum(["ACCOUNT", "BILL", "PAYMENT"]),
      targetId: id,
      notificationType: z.enum([
        "GENERAL",
        "BILL_ISSUED",
        "DUE_DATE_REMINDER",
        "BALANCE_REMINDER",
        "PAYMENT_RECEIPT",
        "PAYMENT_REVERSAL",
      ]),
      channels,
      subject: z.string().optional(),
      message: z.string().optional(),
      scheduledAt: z.coerce.date().optional().nullable(),
      processNow: z.boolean().default(true),
    })
    .safeParse(req.body);
  if (!parsed.success)
    return res.status(400).json({ error: parsed.error.flatten() });
  if (
    parsed.data.notificationType === "GENERAL" &&
    !parsed.data.message?.trim()
  )
    return res.status(400).json({
      error: "A custom message is required for a general notification.",
    });
  try {
    let account: any = null;
    let bill: any = null;
    let payment: any = null;
    if (parsed.data.targetType === "ACCOUNT")
      account = await prisma.customerAccount.findUnique({
        where: { accountId: parsed.data.targetId },
        include: { customer: true },
      });
    if (parsed.data.targetType === "BILL") {
      bill = await prisma.bill.findUnique({
        where: { billId: parsed.data.targetId },
        include: {
          account: { include: { customer: true } },
          billingCycle: true,
        },
      });
      account = bill?.account;
    }
    if (parsed.data.targetType === "PAYMENT") {
      payment = await prisma.payment.findUnique({
        where: { paymentId: parsed.data.targetId },
        include: { account: { include: { customer: true } }, receipt: true },
      });
      account = payment?.account;
    }
    if (!account)
      return res.status(404).json({
        error: "The selected target does not have a customer account.",
      });
    if (
      notificationRequiresPostedBill(parsed.data.notificationType, Boolean(bill)) &&
      (!bill || !isFinalBillNotificationEligible(bill))
    ) {
      return res.status(409).json({
        error: "Final bill notifications can only be sent after the bill is posted.",
      });
    }
    const values: Record<string, string> = {
      customer_name: customerName(account.customer),
      account_number: account.accountNumber,
      balance: money(account.currentBalance),
      bill_number: bill?.billNumber ?? "",
      period: bill ? billingCycleLabel(bill.billingCycle, "") : "",
      amount_due: money(bill?.totalAmountDue),
      due_date: day(bill?.dueDate),
      payment_reference: payment?.transactionReference ?? "",
      amount: money(payment?.amount),
      receipt_number:
        payment?.receipt?.receiptNumber ?? payment?.transactionReference ?? "",
    };
    const created: any[] = [];
    const skipped: { channel: string; reason: string }[] = [];
    const balanceReminderSettings =
      parsed.data.notificationType === "BALANCE_REMINDER" &&
      parsed.data.channels.includes("SMS")
        ? await prisma.systemSetting.findUnique({
            where: { settingId: 1n },
            select: { reconnectionFee: true },
          })
        : null;
    for (const channel of parsed.data.channels) {
      if (channel === "SMS" && account.customer.smsOptOut) {
        skipped.push({
          channel,
          reason: "Customer has opted out of SMS notifications.",
        });
        continue;
      }
      const queuedDuplicate = await prisma.notification.findFirst({
        where: {
          accountId: account.accountId,
          notificationType: parsed.data.notificationType,
          channel,
          deliveryStatus: "QUEUED",
        },
        select: { notificationId: true },
      });
      if (queuedDuplicate) {
        skipped.push({
          channel,
          reason: `An equivalent ${channel} notification is already queued for this account.`,
        });
        continue;
      }
      const recipient =
        channel === "EMAIL"
          ? account.customer.emailAddress
          : channel === "SMS"
            ? account.customer.phoneNumber
            : account.accountNumber;
      if (!recipient) {
        skipped.push({
          channel,
          reason: `Customer has no ${channel === "EMAIL" ? "email address" : "phone number"}.`,
        });
        continue;
      }
      const template = await activeTemplate(
        parsed.data.notificationType,
        channel,
      );
      if (!template && !parsed.data.message) {
        skipped.push({
          channel,
          reason: `No active ${parsed.data.notificationType} ${channel} template exists.`,
        });
        continue;
      }
      const notification = await prisma.notification.create({
        data: {
          templateId: template?.templateId,
          customerId: account.customerId,
          accountId: account.accountId,
          billId: bill?.billId,
          notificationType: parsed.data.notificationType,
          channel,
          recipient,
          subject: render(parsed.data.subject ?? template?.subject, values),
          messageBody: withBalancePaymentLink(
            render(parsed.data.message ?? template?.messageBody ?? "", values),
            account.accountId,
            parsed.data.notificationType,
            channel,
            parsed.data.scheduledAt,
            {
              customerName: customerName(account.customer),
              accountNumber: account.accountNumber,
              balance: money(account.currentBalance),
              reconnectionFee: Number(
                balanceReminderSettings?.reconnectionFee ?? 1155,
              ),
            },
          ),
          scheduledAt: parsed.data.scheduledAt,
          requestedBy: uid(req),
          metadata: {
            targetType: parsed.data.targetType,
            targetId: parsed.data.targetId.toString(),
          },
        },
        include,
      });
      created.push(
        parsed.data.processNow && !parsed.data.scheduledAt
          ? await processOne(notification.notificationId)
          : notification,
      );
    }
    if (
      bill &&
      created.some((n) => ["SENT", "DELIVERED"].includes(n?.deliveryStatus))
    )
      await prisma.bill.update({
        where: { billId: bill.billId },
        data: { notificationStatus: "SENT", updatedAt: new Date() },
      });
    res.status(201).json({ created, skipped });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.post("/process", managers, async (req, res, next) => {
  const parsed = z
    .object({
      notificationIds: z.array(id).max(1000).optional(),
      batchSize: z.coerce.number().int().min(1).max(1000).default(200),
    })
    .safeParse(req.body);
  if (!parsed.success)
    return res.status(400).json({ error: parsed.error.flatten() });
  try {
    const queued = await prisma.notification.findMany({
      where: {
        notificationId: parsed.data.notificationIds
          ? { in: parsed.data.notificationIds }
          : undefined,
        deliveryStatus: { in: ["QUEUED", "FAILED"] },
        OR: [{ scheduledAt: null }, { scheduledAt: { lte: new Date() } }],
      },
      select: { notificationId: true },
      take: parsed.data.batchSize,
    });
    const processed: any[] = [];
    const concurrency = 10;
    for (let offset = 0; offset < queued.length; offset += concurrency) {
      const batch = queued.slice(offset, offset + concurrency);
      processed.push(
        ...(await Promise.all(
          batch.map((row) => processOne(row.notificationId)),
        )),
      );
    }
    const deliveredBillIds = [...new Set(processed
      .filter((notification) => notification?.billId && ["SENT", "DELIVERED"].includes(notification.deliveryStatus))
      .map((notification) => notification.billId as bigint))];
    if (deliveredBillIds.length) {
      await prisma.bill.updateMany({ where: { billId: { in: deliveredBillIds } }, data: { notificationStatus: "SENT", updatedAt: new Date() } });
    }
    res.json({ processed });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.delete("/queue", managers, async (req, res, next) => {
  const parsed = z.object({ notificationIds: z.array(id).min(1).max(1000) }).safeParse(req.body);
  if (!parsed.success)
    return res.status(400).json({ error: parsed.error.flatten() });
  try {
    const notificationIds = [...new Set(parsed.data.notificationIds.map(String))].map(BigInt);
    const notifications = await prisma.notification.findMany({
      where: { notificationId: { in: notificationIds } },
      select: {
        notificationId: true,
        accountId: true,
        billId: true,
        notificationType: true,
        deliveryStatus: true,
        metadata: true,
      },
    });
    if (notifications.length !== notificationIds.length)
      return res.status(404).json({ error: "One or more queued notifications were not found" });
    const locked = notifications.filter(
      (notification) => !["QUEUED", "FAILED"].includes(notification.deliveryStatus),
    );
    if (locked.length)
      return res.status(409).json({
        error: `${locked.length} notification(s) can no longer be removed because delivery has started`,
      });

    const debtNotices = notifications
      .map((notification) => {
        const value = (notification.metadata as any)?.debtNoticeId;
        return value && /^\d+$/.test(String(value))
          ? { noticeId: BigInt(String(value)), accountId: notification.accountId }
          : null;
      })
      .filter((value): value is { noticeId: bigint; accountId: bigint | null } => Boolean(value));
    const billIds = notifications
      .map((notification) => notification.billId)
      .filter((value): value is bigint => value !== null);

    await prisma.$transaction(async (tx) => {
      if (debtNotices.length) {
        await tx.debtNotice.updateMany({
          where: { noticeId: { in: debtNotices.map((notice) => notice.noticeId) } },
          data: { deliveryStatus: "PENDING", updatedAt: new Date() },
        });
        await tx.arrearsAction.createMany({
          data: debtNotices.map((notice) => ({
            accountId: notice.accountId,
            actionType: "DEBT_NOTICE_REMOVED_FROM_QUEUE",
            details: "Debt notice delivery removed from the notification queue",
            performedBy: uid(req),
            referenceType: "DEBT_NOTICE",
            referenceId: notice.noticeId,
          })),
        });
      }
      if (billIds.length)
        await tx.bill.updateMany({
          where: { billId: { in: billIds } },
          data: { notificationStatus: "NOT_SENT", updatedAt: new Date() },
        });
      await tx.notification.deleteMany({
        where: {
          notificationId: { in: notificationIds },
          deliveryStatus: { in: ["QUEUED", "FAILED"] },
        },
      });
    });
    res.json({ removed: notifications.length });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.post("/:id/retry", managers, async (req, res, next) => {
  const notificationId = id.safeParse(req.params.id);
  if (!notificationId.success)
    return res.status(400).json({ error: "Invalid notification" });
  try {
    res.json(await processOne(notificationId.data));
  } catch (error) {
    next(error);
  }
});

notificationsRouter.post("/:id/resend", managers, async (req, res, next) => {
  const notificationId = id.safeParse(req.params.id);
  if (!notificationId.success)
    return res.status(400).json({ error: "Invalid notification" });
  try {
    const source = await prisma.notification.findUnique({
      where: { notificationId: notificationId.data },
    });
    if (!source) return res.status(404).json({ error: "Notification not found" });
    if (source.deliveryStatus === "QUEUED") {
      return res.status(409).json({ error: "This notification is already queued. Process it from the delivery queue instead" });
    }
    const sourceMetadata =
      source.metadata && typeof source.metadata === "object" && !Array.isArray(source.metadata)
        ? source.metadata as Record<string, unknown>
        : {};
    const resent = await prisma.notification.create({
      data: {
        templateId: source.templateId,
        customerId: source.customerId,
        accountId: source.accountId,
        billId: source.billId,
        notificationType: source.notificationType,
        channel: source.channel,
        recipient: source.recipient,
        subject: source.subject,
        messageBody: source.messageBody,
        scheduledAt: null,
        deliveryStatus: "QUEUED",
        retryCount: 0,
        maxRetries: source.maxRetries,
        requestedBy: uid(req),
        metadata: {
          ...sourceMetadata,
          resend: true,
          resentFromNotificationId: source.notificationId.toString(),
        },
      },
    });
    const processed = await processOne(resent.notificationId);
    res.status(201).json({ notification: processed });
  } catch (error) {
    next(error);
  }
});
