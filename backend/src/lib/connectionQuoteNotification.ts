import { prisma } from "./prisma";
import { processOne } from "../routes/notifications";
import { createPaymentLinkToken, publicAppUrl } from "./paymentLink";

const CONNECTION_PAYMENT_LINK_DAYS = 90;

type ConnectionPaymentSmsInput = {
  applicationId: bigint;
  applicationNumber: string;
  applicantName: string;
  customerId: bigint | null;
  recipient: string;
  quotationTotal: number;
  amountPaid: number;
  requestedBy: bigint;
};

function connectionPaymentDetails(input: ConnectionPaymentSmsInput) {
  const expiresAt = new Date(Date.now() + CONNECTION_PAYMENT_LINK_DAYS * 86_400_000);
  const token = createPaymentLinkToken({
    connectionApplicationId: input.applicationId.toString(),
    purposeReference: input.applicationNumber,
    recipientPhone: input.recipient,
    expiresAt: expiresAt.toISOString(),
  });
  const paymentUrl = `${publicAppUrl()}/pay/${token}`;
  const paybill = (process.env.MPESA_C2B_SHORTCODE ?? process.env.MPESA_SHORTCODE ?? process.env.MPESA_SHORT_CODE ?? "823496").trim();
  const outstanding = Math.max(0, input.quotationTotal - input.amountPaid);
  return { expiresAt, paymentUrl, paybill, outstanding };
}

async function deliverConnectionSms(
  input: ConnectionPaymentSmsInput,
  message: string,
  source: string,
  queuedActivity: string,
  sentActivity: string,
  failedActivity: string,
) {
  const notification = await prisma.notification.create({
    data: {
      customerId: input.customerId,
      notificationType: "GENERAL",
      channel: "SMS",
      recipient: input.recipient,
      messageBody: message,
      deliveryStatus: "QUEUED",
      requestedBy: input.requestedBy,
      metadata: {
        source,
        connectionApplicationId: String(input.applicationId),
        applicationNumber: input.applicationNumber,
      },
    },
  });
  await prisma.newConnectionActivity.create({
    data: {
      connectionApplicationId: input.applicationId,
      activityType: queuedActivity,
      notes: `Payment SMS queued to ${input.recipient}`,
      performedBy: input.requestedBy,
    },
  });
  setImmediate(async () => {
    try {
      const delivered = await processOne(notification.notificationId);
      const sent = ["SENT", "DELIVERED"].includes(delivered?.deliveryStatus ?? "");
      await prisma.newConnectionActivity.create({
        data: {
          connectionApplicationId: input.applicationId,
          activityType: sent ? sentActivity : failedActivity,
          notes: sent
            ? `Payment SMS sent to ${input.recipient}`
            : `Payment SMS delivery requires attention: ${delivered?.failureReason || "provider did not accept the message"}`,
          performedBy: input.requestedBy,
        },
      });
    } catch (error) {
      console.error("Connection payment SMS delivery failed", error);
    }
  });
  return notification;
}

export async function queueConnectionPaymentSms(input: ConnectionPaymentSmsInput) {
  try {
    const { expiresAt, paymentUrl, paybill, outstanding } = connectionPaymentDetails(input);
    if (outstanding <= 0) return null;
    const message = `Dear ${input.applicantName}, your Samdamte connection quotation is KSh ${input.quotationTotal.toFixed(2)}. Balance: KSh ${outstanding.toFixed(2)}. Reference: ${input.applicationNumber}. Pay via PayBill ${paybill} using ${input.applicationNumber} as the account number, or pay and follow your connection progress here: ${paymentUrl}. Payment closes once fully paid; progress tracking is available until ${expiresAt.toLocaleDateString("en-GB", { timeZone: "Africa/Nairobi" })}.`;
    const notification = await deliverConnectionSms(
      input,
      message,
      "NEW_CONNECTION_QUOTE_PAYMENT",
      "PAYMENT_SMS_QUEUED",
      "PAYMENT_SMS_SENT",
      "PAYMENT_SMS_FAILED",
    );
    return { notification, paymentUrl, expiresAt };
  } catch (error) {
    console.error("Could not queue connection payment SMS", error);
    return null;
  }
}

type QuoteRevisionSmsInput = {
  applicationId: bigint;
  applicationNumber: string;
  customerId: bigint | null;
  recipient: string;
  oldTotal: number;
  newTotal: number;
  requestedBy: bigint;
};

export async function queueQuoteRevisionSms(input: QuoteRevisionSmsInput) {
  try {
    const details = connectionPaymentDetails({
      ...input,
      applicantName: "Customer",
      quotationTotal: input.newTotal,
      amountPaid: 0,
    });
    const message = `Your Samdamte connection quotation ${input.applicationNumber} has changed from KSh ${input.oldTotal.toFixed(2)} to KSh ${input.newTotal.toFixed(2)}. New balance to pay: KSh ${details.outstanding.toFixed(2)}. Pay via PayBill ${details.paybill} using ${input.applicationNumber} as the account number, or pay and follow progress at ${details.paymentUrl}. Payment closes once fully paid; progress tracking remains available for 90 days.`;
    const notification = await prisma.notification.create({
      data: {
        customerId: input.customerId,
        notificationType: "GENERAL",
        channel: "SMS",
        recipient: input.recipient,
        messageBody: message,
        deliveryStatus: "QUEUED",
        requestedBy: input.requestedBy,
        metadata: {
          source: "NEW_CONNECTION_QUOTE_REVISION",
          connectionApplicationId: String(input.applicationId),
          applicationNumber: input.applicationNumber,
          oldTotal: input.oldTotal,
          newTotal: input.newTotal,
        },
      },
    });

    await prisma.newConnectionActivity.create({
      data: {
        connectionApplicationId: input.applicationId,
        activityType: "QUOTE_REVISION_SMS_QUEUED",
        notes: `Revised quotation SMS queued to ${input.recipient}`,
        performedBy: input.requestedBy,
      },
    });

    setImmediate(async () => {
      try {
        const delivered = await processOne(notification.notificationId);
        const sent = ["SENT", "DELIVERED"].includes(delivered?.deliveryStatus ?? "");
        await prisma.newConnectionActivity.create({
          data: {
            connectionApplicationId: input.applicationId,
            activityType: sent ? "QUOTE_REVISION_SMS_SENT" : "QUOTE_REVISION_SMS_FAILED",
            notes: sent
              ? `Revised quotation SMS sent to ${input.recipient}`
              : `Revised quotation SMS delivery requires attention: ${delivered?.failureReason || "provider did not accept the message"}`,
            performedBy: input.requestedBy,
          },
        });
      } catch (error) {
        console.error("Connection quotation revision SMS delivery failed", error);
      }
    });

    return notification;
  } catch (error) {
    // A messaging failure must not undo an otherwise valid quotation revision.
    console.error("Could not queue connection quotation revision SMS", error);
    return null;
  }
}
