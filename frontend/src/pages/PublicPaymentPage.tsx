import { FormEvent, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../lib/api";

type PaymentDetails = {
  paymentKind?: "ACCOUNT" | "NEW_CONNECTION";
  paymentOpen?: boolean;
  accountNumber: string;
  purposeReference?: string;
  customerName: string;
  phoneNumber: string;
  outstandingBalance: number;
  quotationTotal?: number;
  amountPaid?: number;
  paybillNumber?: string;
  connectionStatus?: string;
  noticeNumber: string;
  paymentDeadline?: string;
};

const money = (value: unknown) =>
  `KSh ${Number(value ?? 0).toLocaleString("en-KE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const CONNECTION_STAGES = [
  { label: "Application submitted", rank: 0 },
  { label: "Inspection scheduled", rank: 1 },
  { label: "Inspection completed", rank: 2 },
  { label: "Quotation issued", rank: 3 },
  { label: "Payment completed", rank: 4 },
  { label: "Application approved", rank: 5 },
  { label: "Customer account created", rank: 6 },
  { label: "Installation ordered", rank: 7 },
  { label: "Installation completed", rank: 8 },
  { label: "Connection active", rank: 9 },
] as const;

const CONNECTION_STATUS_RANK: Record<string, number> = {
  SUBMITTED: 0,
  INSPECTION_SCHEDULED: 1,
  INSPECTED: 2,
  QUOTED: 3,
  PARTIALLY_PAID: 3,
  PAID: 4,
  APPROVED: 5,
  CUSTOMER_CREATED: 6,
  INSTALLATION_ORDERED: 7,
  INSTALLATION_COMPLETED: 8,
  ACTIVE: 9,
};

function statusLabel(value?: string) {
  return String(value || "Pending")
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

type PaymentErrorStage = "load" | "pay" | "status";

function customerSafeError(reason: unknown, stage: PaymentErrorStage) {
  const message = reason instanceof Error ? reason.message : "";

  if (/expired/i.test(message))
    return "This payment link has expired. Please request a new payment link from Samdamte.";
  if (/invalid payment link/i.test(message))
    return "This payment link is invalid. Please use the latest link sent to you by Samdamte.";
  if (/account has no outstanding balance/i.test(message))
    return "This account has no outstanding balance. No payment is required.";
  if (/fully paid/i.test(message))
    return "This connection quotation has been fully paid. Thank you.";
  if (/contact phone changed|payment link was replaced/i.test(message))
    return "This payment link has been replaced. Please use the latest link sent by Samdamte.";
  if (/amount cannot exceed/i.test(message)) return message;
  if (/active customer account not found|payable customer account not found|approved payment notice not found/i.test(message))
    return "This payment link is no longer available. Please contact Samdamte for assistance.";

  if (stage === "pay")
    return "We could not start the M-Pesa payment right now. Please try again shortly.";
  if (stage === "status")
    return "We could not confirm the payment status right now. If you paid, please keep your M-Pesa message and try again shortly.";
  return "We could not load your payment details right now. Please try again shortly or contact Samdamte for assistance.";
}

export default function PublicPaymentPage() {
  const { token = "" } = useParams();
  const [details, setDetails] = useState<PaymentDetails>();
  const [phoneNumber, setPhoneNumber] = useState("");
  const [amount, setAmount] = useState("");
  const [requestId, setRequestId] = useState("");
  const [status, setStatus] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    api
      .getPublicPaymentLink(token)
      .then((row) => {
        setDetails(row);
        setPhoneNumber(String(row.phoneNumber ?? ""));
        setAmount(String(Math.max(0, Math.ceil(Number(row.outstandingBalance ?? 0)))));
      })
      .catch((reason) => setError(customerSafeError(reason, "load")))
      .finally(() => setLoading(false));
  }, [token]);

  useEffect(() => {
    if (details?.paymentKind !== "NEW_CONNECTION") return;
    const timer = window.setInterval(() => {
      api
        .getPublicPaymentLink(token)
        .then((row) => setDetails(row))
        .catch(() => undefined);
    }, 30000);
    return () => window.clearInterval(timer);
  }, [details?.paymentKind, token]);

  useEffect(() => {
    if (!requestId || !["PENDING"].includes(status)) return;
    const timer = window.setInterval(() => {
      api
        .getPublicPaymentStatus(token, requestId)
        .then((row) => {
          setStatus(row.status);
          if (row.status === "COMPLETED") {
            setMessage(
              `Payment confirmed${row.mpesaReceiptNumber ? ` · M-Pesa receipt ${row.mpesaReceiptNumber}` : ""}. Thank you.`,
            );
            void api.getPublicPaymentLink(token).then((fresh) => setDetails(fresh)).catch(() => undefined);
          } else if (["FAILED", "CANCELLED", "TIMED_OUT"].includes(row.status))
            setError(row.resultDescription || "The M-Pesa payment was not completed.");
        })
        .catch((reason) => setError(customerSafeError(reason, "status")));
    }, 3000);
    return () => window.clearInterval(timer);
  }, [requestId, status, token]);

  async function pay(event: FormEvent) {
    event.preventDefault();
    setError("");
    setMessage("");
    setSending(true);
    try {
      const row = await api.initiatePublicPayment(token, {
        phoneNumber,
        amount: Number(amount),
      });
      setRequestId(String(row.stkRequestId));
      setStatus(row.status);
      setMessage(row.customerMessage || "Check your phone and enter your M-Pesa PIN.");
    } catch (reason: unknown) {
      setError(customerSafeError(reason, "pay"));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="fixed inset-0 min-h-[100dvh] overflow-x-hidden overflow-y-auto overscroll-y-contain bg-slate-100 px-3 py-3 text-slate-900 sm:px-4 sm:py-12">
      <main className="mx-auto mb-6 max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl shadow-slate-300/30 sm:rounded-3xl">
        <header className="border-b border-slate-100 bg-gradient-to-r from-white to-cyan-50 px-5 py-3 sm:px-8 sm:py-5">
          <Link to="/" aria-label="Samdamte home">
            <img src="/samdamte-water-logo-print.png" alt="Samdamte Water Utility Management" className="h-12 w-auto sm:h-16" />
          </Link>
        </header>
        <section className="px-5 py-5 sm:px-8 sm:py-7">
          <div className="mb-4 sm:mb-6">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-aqua-700">{details?.paymentKind === "NEW_CONNECTION" ? "Connection application" : "Secure M-Pesa payment"}</p>
            <h1 className="mt-2 text-2xl font-extrabold">{details?.paymentKind === "NEW_CONNECTION" ? "Payment and connection progress" : "Pay your water account"}</h1>
            <p className="mt-1 text-sm text-slate-500">{details?.paymentKind === "NEW_CONNECTION" ? "Pay your quotation and follow every stage of your connection here." : "Confirm the details below, then approve the prompt sent to your phone."}</p>
          </div>

          {loading && <div className="rounded-2xl bg-slate-50 p-8 text-center text-slate-500">Loading secure payment details…</div>}
          {error && <div className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-700">{error}</div>}
          {message && <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-700">{message}</div>}

          {details && (
            <>
              <div className="mb-6 space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm">
                <div className="flex justify-between gap-4"><span className="text-slate-500">Customer</span><strong className="text-right">{details.customerName}</strong></div>
                <div className="flex justify-between gap-4"><span className="text-slate-500">{details.paymentKind === "NEW_CONNECTION" ? "Payment reference" : "Account number"}</span><strong>{details.purposeReference || details.accountNumber}</strong></div>
                {details.paymentKind === "NEW_CONNECTION" && details.quotationTotal != null && (
                  <div className="flex justify-between gap-4"><span className="text-slate-500">Quotation total</span><strong>{money(details.quotationTotal)}</strong></div>
                )}
                <div className="flex justify-between gap-4 border-t border-slate-200 pt-3"><span className="text-slate-500">Outstanding balance</span><strong className="text-lg text-rose-600">{money(details.outstandingBalance)}</strong></div>
              </div>

              {details.paymentKind === "NEW_CONNECTION" && details.paymentOpen !== false && details.paybillNumber && (
                <div className="mb-5 rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">
                  <strong className="block">Prefer PayBill / C2B?</strong>
                  <span className="mt-1 block">Use PayBill <strong>{details.paybillNumber}</strong> and enter <strong>{details.purposeReference || details.accountNumber}</strong> as the account number. The payment will be matched to this quotation automatically.</span>
                </div>
              )}

              {details.paymentKind === "NEW_CONNECTION" && (
                <div className="mb-5 rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-extrabold text-slate-900">Connection progress</h2>
                      <p className="mt-0.5 text-xs text-slate-500">This status refreshes automatically.</p>
                    </div>
                    <span className="rounded-full bg-cyan-100 px-3 py-1 text-xs font-extrabold text-cyan-800">
                      {statusLabel(details.connectionStatus)}
                    </span>
                  </div>

                  {details.connectionStatus === "REJECTED" ? (
                    <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-700">
                      This application was not approved. Please contact Samdamte for assistance.
                    </div>
                  ) : (
                    <ol className="grid gap-2 sm:grid-cols-2">
                      {CONNECTION_STAGES.map((stage, index) => {
                        const currentRank = CONNECTION_STATUS_RANK[details.connectionStatus || ""] ?? 0;
                        const complete = currentRank >= stage.rank;
                        const current = currentRank === stage.rank;
                        return (
                          <li key={stage.label} className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 text-sm ${complete ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-slate-200 bg-slate-50 text-slate-500"}`}>
                            <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-extrabold ${complete ? "bg-emerald-500 text-white" : "bg-slate-200 text-slate-500"}`}>
                              {complete ? "✓" : index + 1}
                            </span>
                            <span className="font-semibold">{stage.label}{current ? <span className="ml-1 text-xs font-bold text-emerald-700">Current</span> : null}</span>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </div>
              )}

              {details.paymentKind === "NEW_CONNECTION" && details.paymentOpen === false ? (
                <div className={`rounded-xl border p-4 text-sm ${details.connectionStatus === "REJECTED" ? "border-red-200 bg-red-50 text-red-800" : "border-emerald-200 bg-emerald-50 text-emerald-900"}`}>
                  <strong className="block">{details.connectionStatus === "REJECTED" ? "Payment unavailable" : "Payment complete"}</strong>
                  <span className="mt-1 block">{details.connectionStatus === "REJECTED" ? "No payment can be made for this application. Please contact Samdamte for assistance." : "Keep this link to follow your application through approval, installation and activation."}</span>
                </div>
              ) : (
              <form onSubmit={pay} className="space-y-4">
                <label className="block">
                  <span className="mb-1.5 block text-sm font-bold text-slate-700">Amount (whole KSh)</span>
                  <input required type="number" min="1" max={Math.max(1, Math.ceil(details.outstandingBalance))} step="1" value={amount} onChange={(event) => setAmount(event.target.value)} className="w-full rounded-xl border border-slate-300 px-4 py-3 text-lg font-bold outline-none focus:border-aqua-500 focus:ring-2 focus:ring-aqua-500/20" />
                  <span className="mt-1 block text-xs text-slate-500">You may make a full or partial payment.</span>
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-sm font-bold text-slate-700">Safaricom phone number</span>
                  <input required inputMode="tel" value={phoneNumber} onChange={(event) => setPhoneNumber(event.target.value)} placeholder="07XXXXXXXX" className="w-full rounded-xl border border-slate-300 px-4 py-3 text-base outline-none focus:border-aqua-500 focus:ring-2 focus:ring-aqua-500/20" />
                </label>
                <button disabled={sending || status === "PENDING" || status === "COMPLETED"} className="w-full rounded-xl bg-emerald-600 px-5 py-3.5 text-base font-extrabold text-white shadow-lg shadow-emerald-600/20 transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50">
                  {sending ? "Sending M-Pesa prompt…" : status === "PENDING" ? "Waiting for M-Pesa confirmation…" : status === "COMPLETED" ? "Payment confirmed" : "Pay Now"}
                </button>
              </form>
              )}
              <p className="mt-5 text-center text-xs leading-5 text-slate-400">Samdamte will never ask you to enter your M-Pesa PIN on this website. Enter it only in the secure prompt on your phone.</p>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
