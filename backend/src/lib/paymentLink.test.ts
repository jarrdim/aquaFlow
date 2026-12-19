import assert from "node:assert/strict";
import test from "node:test";
import { createPaymentLinkToken, readPaymentLinkToken } from "./paymentLink";

process.env.PAYMENT_LINK_SECRET = "test-payment-link-secret-with-sufficient-entropy";

test("account payment links remain readable", () => {
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const token = createPaymentLinkToken({ accountId: "42", noticeId: "7", expiresAt });
  assert.deepEqual(readPaymentLinkToken(token), { accountId: "42", noticeId: "7", expiresAt });
});

test("new-connection payment links bind the application id and payment reference", () => {
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const token = createPaymentLinkToken({
    connectionApplicationId: "19",
    purposeReference: "NC-2026-714749503",
    recipientPhone: "+254745368674",
    expiresAt,
  });
  assert.deepEqual(readPaymentLinkToken(token), {
    connectionApplicationId: "19",
    purposeReference: "NC-2026-714749503",
    recipientPhone: "+254745368674",
    expiresAt,
  });
});

test("expired payment links are rejected", () => {
  const token = createPaymentLinkToken({
    connectionApplicationId: "19",
    purposeReference: "NC-2026-714749503",
    recipientPhone: "+254745368674",
    expiresAt: new Date(Date.now() - 1_000).toISOString(),
  });
  assert.throws(() => readPaymentLinkToken(token), /expired/i);
});
