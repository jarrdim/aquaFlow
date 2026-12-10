import { FormEvent, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, getSessionUser } from "../lib/api";
import { hasPermission } from "../lib/access";
import { encodeId } from "../lib/hashids";

type CustomerSummary = {
  customerId: string;
  customerNumber: string;
  customerType: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  organizationName?: string;
  phoneNumber?: string;
  status: string;
  accountCount?: number;
};

type LinkedAccount = {
  accountId: string;
  accountNumber: string;
  accountStatus: string;
  currentBalance: number;
  customerNumber: string;
  customerName: string;
  propertyAddress?: string;
  accessStatus: string;
  isDefault: boolean;
};

type CustomerDetail = CustomerSummary & {
  portalAccess?: {
    username: string;
    phoneNumber?: string;
    status: string;
    updatedAt: string;
    linkedAccounts: LinkedAccount[];
  } | null;
};

type AccountResult = {
  accountId: string;
  accountNumber: string;
  accountStatus: string;
  currentBalance: number;
  property?: { physicalAddress?: string };
  customer: {
    customerId: string;
    customerNumber: string;
    customerType: string;
    firstName?: string;
    middleName?: string;
    lastName?: string;
    organizationName?: string;
  };
};

type AccessAction = {
  accountId: string;
  accountNumber: string;
  action: "SET_DEFAULT" | "ACTIVATE" | "SUSPEND";
};

const FIELD = "w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-800 outline-none transition focus:border-violet-400 focus:ring-4 focus:ring-violet-100";

function fullName(customer: CustomerSummary | AccountResult["customer"]) {
  return customer.customerType === "ORGANIZATION"
    ? customer.organizationName || "Unnamed organization"
    : [customer.firstName, customer.middleName, customer.lastName].filter(Boolean).join(" ") || "Unnamed customer";
}

function money(value: number) {
  return `KSh ${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function Badge({ children, tone }: { children: React.ReactNode; tone: "green" | "violet" | "amber" | "slate" }) {
  const styles = {
    green: "bg-emerald-100 text-emerald-700",
    violet: "bg-violet-100 text-violet-700",
    amber: "bg-amber-100 text-amber-800",
    slate: "bg-slate-100 text-slate-600",
  };
  return <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${styles[tone]}`}>{children}</span>;
}

function Icon({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d={path} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function LinkedAccountManagement() {
  const sessionUser = getSessionUser();
  const canManage = hasPermission("CUSTOMER_MANAGE", sessionUser) || Boolean(sessionUser?.roles.includes("CUSTOMER_CARE_OFFICER"));
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerSearchSuppressed, setCustomerSearchSuppressed] = useState(false);
  const [customerResults, setCustomerResults] = useState<CustomerSummary[]>([]);
  const [customerSearching, setCustomerSearching] = useState(false);
  const [selected, setSelected] = useState<CustomerDetail | null>(null);
  const [loadingCustomer, setLoadingCustomer] = useState(false);
  const [accountSearch, setAccountSearch] = useState("");
  const [accountResults, setAccountResults] = useState<AccountResult[]>([]);
  const [accountSearching, setAccountSearching] = useState(false);
  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [linkReason, setLinkReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [conflict, setConflict] = useState<{ accountId: string; username: string } | null>(null);
  const [action, setAction] = useState<AccessAction | null>(null);
  const [actionReason, setActionReason] = useState("");

  useEffect(() => {
    const query = customerSearch.trim();
    if (customerSearchSuppressed || query.length < 2) {
      setCustomerResults([]);
      setCustomerSearching(false);
      return;
    }
    let current = true;
    const timer = window.setTimeout(async () => {
      setCustomerSearching(true);
      try {
        const response = await api.listCustomers(query, 1) as { items?: CustomerSummary[] };
        if (current) setCustomerResults((response.items ?? []).slice(0, 8));
      } catch (requestError: any) {
        if (current) setError(requestError.message ?? "Customers could not be searched.");
      } finally {
        if (current) setCustomerSearching(false);
      }
    }, 250);
    return () => { current = false; window.clearTimeout(timer); };
  }, [customerSearch, customerSearchSuppressed]);

  useEffect(() => {
    const query = accountSearch.trim();
    if (!selected?.portalAccess || query.length < 2) {
      setAccountResults([]);
      setAccountSearching(false);
      return;
    }
    let current = true;
    const timer = window.setTimeout(async () => {
      setAccountSearching(true);
      try {
        const response = await api.listAccounts(query, 10) as AccountResult[];
        const linked = new Set(selected.portalAccess?.linkedAccounts.map((item) => String(item.accountId)) ?? []);
        if (current) setAccountResults(response.filter((item) => !linked.has(String(item.accountId))));
      } catch (requestError: any) {
        if (current) setError(requestError.message ?? "Accounts could not be searched.");
      } finally {
        if (current) setAccountSearching(false);
      }
    }, 250);
    return () => { current = false; window.clearTimeout(timer); };
  }, [accountSearch, selected]);

  const activeLinks = useMemo(
    () => selected?.portalAccess?.linkedAccounts.filter((item) => item.accessStatus === "ACTIVE").length ?? 0,
    [selected],
  );

  async function chooseCustomer(customer: CustomerSummary) {
    setLoadingCustomer(true);
    setError("");
    setSuccess("");
    setCustomerResults([]);
    setCustomerSearchSuppressed(true);
    setCustomerSearch(`${customer.customerNumber} · ${fullName(customer)}`);
    setAccountSearch("");
    setAccountResults([]);
    setSelectedAccountId("");
    setLinkReason("");
    try {
      setSelected(await api.getCustomer(String(customer.customerId)) as CustomerDetail);
    } catch (requestError: any) {
      setError(requestError.message ?? "Customer portal access could not be loaded.");
    } finally {
      setLoadingCustomer(false);
    }
  }

  async function refreshCustomer(customerId = selected?.customerId) {
    if (!customerId) return;
    setSelected(await api.getCustomer(String(customerId)) as CustomerDetail);
  }

  async function linkAccount(event: FormEvent) {
    event.preventDefault();
    if (!selected || !selectedAccountId || linkReason.trim().length < 5) return;
    setSaving(true);
    setError("");
    setSuccess("");
    setConflict(null);
    try {
      const response = await api.linkCustomerPortalAccount(selected.customerId, selectedAccountId, linkReason.trim());
      await refreshCustomer(selected.customerId);
      setSuccess(response.message ?? "Account linked successfully.");
      setAccountSearch("");
      setAccountResults([]);
      setSelectedAccountId("");
      setLinkReason("");
    } catch (requestError: any) {
      if (requestError.code === "PORTAL_ACCOUNT_CONFLICT" && requestError.details) {
        setConflict({ accountId: String(requestError.details.accountId), username: String(requestError.details.username) });
      }
      setError(requestError.message ?? "The account could not be linked.");
    } finally {
      setSaving(false);
    }
  }

  async function releaseConflict() {
    if (!selected || !conflict || linkReason.trim().length < 5) return;
    setSaving(true);
    setError("");
    try {
      const response = await api.releaseCustomerPortalAccountConflict(selected.customerId, conflict.accountId, linkReason.trim());
      setConflict(null);
      setSuccess(response.message ?? "Existing portal access suspended. Confirm the link again.");
    } catch (requestError: any) {
      setError(requestError.message ?? "The conflicting portal access could not be suspended.");
    } finally {
      setSaving(false);
    }
  }

  async function saveAction(event: FormEvent) {
    event.preventDefault();
    if (!selected || !action || actionReason.trim().length < 5) return;
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      const response = await api.updateCustomerPortalAccount(selected.customerId, action.accountId, action.action, actionReason.trim());
      await refreshCustomer(selected.customerId);
      setSuccess(response.message ?? "Portal account access updated.");
      setAction(null);
      setActionReason("");
    } catch (requestError: any) {
      setError(requestError.message ?? "Portal account access could not be updated.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5 px-4 pb-10 pt-2 sm:px-5 lg:px-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-violet-100 text-violet-700">
              <Icon path="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m7-10a4 4 0 1 0 0-8 4 4 0 0 0 0 8m8-3v6m3-3h-6" />
            </span>
            <div>
              <h1 className="text-base font-extrabold text-slate-900">Find a portal customer</h1>
              <p className="mt-0.5 text-xs text-slate-500">Search and manage every water account available through one mobile-app login.</p>
            </div>
          </div>
          <div className="rounded-lg border border-violet-100 bg-violet-50 px-3 py-2 text-xs text-violet-800">
            <strong>Audited:</strong> every access change requires a reason.
          </div>
        </div>
        <div className="relative mt-4 max-w-4xl">
          <div className="pointer-events-none absolute inset-y-0 left-0 grid w-11 place-items-center text-slate-400">
            <Icon path="m21 21-4.35-4.35m2.35-5.65a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z" />
          </div>
          <input
            value={customerSearch}
            onChange={(event) => { setCustomerSearchSuppressed(false); setCustomerSearch(event.target.value); setSelected(null); setError(""); }}
            className={`${FIELD} pl-11 pr-28`}
            placeholder="Search customer number, name, account or phone number"
          />
          <span className="absolute inset-y-0 right-3 flex items-center text-xs font-semibold text-slate-400">
            {customerSearching ? "Searching…" : "Type 2+ characters"}
          </span>
          {customerResults.length > 0 && (
            <div className="absolute z-30 mt-2 max-h-80 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
              {customerResults.map((customer) => (
                <button key={customer.customerId} type="button" onClick={() => void chooseCustomer(customer)} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-violet-50">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-violet-100 text-xs font-extrabold text-violet-700">{fullName(customer).slice(0, 2).toUpperCase()}</span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold text-slate-900">{fullName(customer)}</span><span className="block truncate text-xs text-slate-500">{customer.customerNumber} · {customer.phoneNumber || "No phone"}</span></span>
                  <Badge tone={customer.status === "ACTIVE" ? "green" : "slate"}>{customer.status}</Badge>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {error && <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">{error}</div>}
      {success && <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700">{success}</div>}

      {loadingCustomer ? (
        <div className="grid min-h-72 place-items-center rounded-2xl border border-slate-200 bg-white text-sm font-semibold text-slate-500">Loading portal access…</div>
      ) : !selected ? (
        <div className="grid min-h-72 place-items-center rounded-2xl border border-dashed border-slate-300 bg-slate-50/60 p-8 text-center">
          <div><span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-violet-100 text-violet-700"><Icon path="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m7-10a4 4 0 1 0 0-8 4 4 0 0 0 0 8m8-3v6m3-3h-6" /></span><h2 className="mt-4 text-lg font-bold text-slate-800">Select a customer to begin</h2><p className="mt-1 max-w-md text-sm text-slate-500">Search above to review the portal login, linked accounts, default account and access status.</p></div>
        </div>
      ) : (
        <>
          <section className="grid overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm md:grid-cols-[1fr_1fr_1.35fr_1fr] md:divide-x md:divide-slate-100">
            <div className="p-4 md:col-span-1"><p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Customer</p><p className="mt-1 font-bold text-slate-900">{fullName(selected)}</p><p className="text-xs text-slate-500">{selected.customerNumber}</p></div>
            <div className="p-4"><p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Portal login</p><p className="mt-1 font-mono text-sm font-bold text-violet-700">{selected.portalAccess?.username || "Not created"}</p><p className="text-xs text-slate-500">{selected.portalAccess?.status || "Customer profile action required"}</p></div>
            <div className="p-4">
              <div className="flex items-center justify-between gap-2"><p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Linked accounts</p><strong className="text-lg font-extrabold text-slate-900">{selected.portalAccess?.linkedAccounts.length ?? 0}</strong></div>
              {selected.portalAccess?.linkedAccounts.length ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {selected.portalAccess.linkedAccounts.slice(0, 3).map((account) => <span key={account.accountId} className={`rounded-md px-2 py-1 font-mono text-[11px] font-bold ${account.isDefault ? "bg-violet-100 text-violet-700" : "bg-slate-100 text-slate-600"}`}>{account.accountNumber}</span>)}
                  {selected.portalAccess.linkedAccounts.length > 3 && <span className="rounded-md bg-slate-100 px-2 py-1 text-[11px] font-bold text-slate-500">+{selected.portalAccess.linkedAccounts.length - 3}</span>}
                </div>
              ) : <p className="mt-1 text-xs text-slate-500">No linked accounts</p>}
              <p className="mt-2 text-xs font-medium text-emerald-700">{activeLinks > 1 ? "Account switching enabled" : `${activeLinks} active access`}</p>
            </div>
            <div className="flex items-center justify-between gap-3 p-4"><div><p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Customer profile</p><p className="mt-1 text-xs text-slate-500">Password and full activity history</p></div><Link to={`/customers/${encodeId(selected.customerId)}`} className="shrink-0 rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50">Open profile</Link></div>
          </section>

          {!selected.portalAccess ? (
            <section className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
              <h2 className="font-bold text-amber-950">Create the portal login first</h2>
              <p className="mt-1 text-sm text-amber-800">Account linking becomes available after this customer has a mobile-app username and password.</p>
              <Link to={`/customers/${encodeId(selected.customerId)}`} className="mt-4 inline-flex rounded-lg bg-amber-900 px-4 py-2 text-sm font-bold text-white hover:bg-amber-800">Open customer profile</Link>
            </section>
          ) : (
            <div className="grid gap-5 xl:grid-cols-[1.35fr_.85fr]">
              <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4"><div><h2 className="font-bold text-slate-900">Accounts available in the app</h2><p className="mt-0.5 text-xs text-slate-500">{selected.portalAccess.linkedAccounts.length > 1 ? `This login can switch between ${selected.portalAccess.linkedAccounts.length} water accounts.` : "The default account opens first after login."}</p></div><Badge tone="violet">{selected.portalAccess.linkedAccounts.length} linked</Badge></div>
                <div className="divide-y divide-slate-100">
                  {selected.portalAccess.linkedAccounts.map((account) => (
                    <article key={account.accountId} className={`p-4 ${account.accessStatus === "ACTIVE" ? "" : "bg-slate-50/80"}`}>
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                        <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl ${account.isDefault ? "bg-violet-600 text-white" : "bg-slate-100 text-slate-500"}`}><Icon path="M4 5h16v14H4zM8 9h8M8 13h5" /></span>
                        <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><h3 className="font-bold text-slate-900">{account.accountNumber}</h3>{account.isDefault && <Badge tone="violet">Default</Badge>}<Badge tone={account.accessStatus === "ACTIVE" ? "green" : "slate"}>{account.accessStatus === "ACTIVE" ? "Active" : "Suspended"}</Badge></div><p className="mt-1 truncate text-xs text-slate-500">{account.customerName} · {account.propertyAddress || "Address not recorded"}</p></div>
                        <div className="sm:text-right"><p className="font-bold text-slate-800">{money(account.currentBalance)}</p><p className="text-xs text-slate-400">{account.accountStatus}</p></div>
                      </div>
                      {canManage && <div className="mt-3 flex flex-wrap justify-end gap-2">
                        {account.accessStatus === "ACTIVE" && !account.isDefault && <button type="button" onClick={() => { setAction({ accountId: account.accountId, accountNumber: account.accountNumber, action: "SET_DEFAULT" }); setActionReason(""); }} className="rounded-lg border border-violet-200 px-3 py-1.5 text-xs font-bold text-violet-700 hover:bg-violet-50">Set default</button>}
                        <button type="button" onClick={() => { setAction({ accountId: account.accountId, accountNumber: account.accountNumber, action: account.accessStatus === "ACTIVE" ? "SUSPEND" : "ACTIVATE" }); setActionReason(""); }} className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${account.accessStatus === "ACTIVE" ? "border-amber-200 text-amber-700 hover:bg-amber-50" : "border-emerald-200 text-emerald-700 hover:bg-emerald-50"}`}>{account.accessStatus === "ACTIVE" ? "Suspend access" : "Restore access"}</button>
                      </div>}
                    </article>
                  ))}
                </div>
              </section>

              <section className="h-fit rounded-2xl border border-violet-200 bg-white p-4 shadow-sm">
                <div className="flex items-start gap-3"><span className="grid h-9 w-9 place-items-center rounded-xl bg-violet-100 text-violet-700"><Icon path="M12 5v14M5 12h14" /></span><div><h2 className="font-bold text-slate-900">Link another water account</h2><p className="mt-0.5 text-xs text-slate-500">Verify ownership before granting access.</p></div></div>
                {!canManage ? <p className="mt-3 rounded-xl bg-slate-100 p-3 text-sm text-slate-600">You can review linked accounts, but CUSTOMER_MANAGE permission is required to change them.</p> : <form onSubmit={linkAccount} className="mt-3 space-y-2.5">
                  <div className="relative"><input value={accountSearch} onChange={(event) => { setAccountSearch(event.target.value); setSelectedAccountId(""); setConflict(null); }} className={FIELD} placeholder="Search account number or customer" />{accountSearching && <span className="absolute right-3 top-3 text-xs text-slate-400">Searching…</span>}</div>
                  {accountResults.length > 0 && <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-xl border border-slate-200 p-1.5">{accountResults.map((account) => <button key={account.accountId} type="button" onClick={() => { setSelectedAccountId(String(account.accountId)); setConflict(null); }} className={`w-full rounded-lg border px-3 py-2 text-left ${selectedAccountId === String(account.accountId) ? "border-violet-500 bg-violet-50 ring-2 ring-violet-100" : "border-slate-200 hover:border-violet-300"}`}><div className="flex items-center justify-between gap-3"><span className="text-sm font-bold text-slate-900">{account.accountNumber}</span><span className="text-[11px] font-bold text-slate-600">{money(account.currentBalance)}</span></div><p className="mt-0.5 truncate text-[11px] text-slate-500">{account.customer.customerNumber} · {fullName(account.customer)} · {account.property?.physicalAddress || "Address not recorded"}</p></button>)}</div>}
                  {accountSearch.trim().length >= 2 && !accountSearching && accountResults.length === 0 && <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-500">No unlinked accounts match this search.</p>}
                  <textarea value={linkReason} onChange={(event) => setLinkReason(event.target.value)} required minLength={5} className={`${FIELD} min-h-16 resize-y`} placeholder="Ownership verification and reason for linking" />
                  {conflict && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs leading-5 text-red-700"><strong>Already linked to {conflict.username}.</strong><br />Suspend the existing access before linking it here.<button type="button" disabled={saving || linkReason.trim().length < 5} onClick={() => void releaseConflict()} className="mt-2 w-full rounded-lg border border-red-300 bg-white px-3 py-2 font-bold text-red-700 hover:bg-red-100 disabled:opacity-50">{saving ? "Suspending…" : `Suspend access on ${conflict.username}`}</button></div>}
                  <button type="submit" disabled={saving || !selectedAccountId || linkReason.trim().length < 5} className="w-full rounded-xl bg-violet-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-violet-600 disabled:cursor-not-allowed disabled:opacity-40">{saving ? "Linking account…" : "Confirm account link"}</button>
                </form>}
              </section>
            </div>
          )}
        </>
      )}

      {action && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/45 p-4 backdrop-blur-sm">
          <form onSubmit={saveAction} className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
            <span className="grid h-11 w-11 place-items-center rounded-xl bg-violet-100 text-violet-700"><Icon path="M12 9v4m0 4h.01M10.3 3.7 2.4 17.4A2 2 0 0 0 4.1 20h15.8a2 2 0 0 0 1.7-2.6L13.7 3.7a2 2 0 0 0-3.4 0Z" /></span>
            <h3 className="mt-3 text-lg font-extrabold text-slate-900">{action.action === "SET_DEFAULT" ? "Change default account" : action.action === "SUSPEND" ? "Suspend portal access" : "Restore portal access"}</h3>
            <p className="mt-1 text-sm text-slate-500">Account <strong>{action.accountNumber}</strong>. The reason will be saved in the customer activity history.</p>
            {error && <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
            <textarea autoFocus required minLength={5} value={actionReason} onChange={(event) => setActionReason(event.target.value)} className={`${FIELD} mt-4 min-h-24`} placeholder="Reason for this access change" />
            <div className="mt-4 flex justify-end gap-2"><button type="button" onClick={() => { setAction(null); setActionReason(""); }} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">Cancel</button><button type="submit" disabled={saving || actionReason.trim().length < 5} className="rounded-lg bg-violet-700 px-4 py-2 text-sm font-bold text-white hover:bg-violet-600 disabled:opacity-40">{saving ? "Saving…" : "Confirm change"}</button></div>
          </form>
        </div>
      )}
    </div>
  );
}
