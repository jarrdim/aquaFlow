import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, getSessionUser } from "../lib/api";
import { encodeId } from "../lib/hashids";
import { exportExcel } from "../lib/meterFiles";
import { showToast } from "../components/SweetAlertToast";

type AccountRow = {
  accountId: string;
  accountNumber: string;
  accountStatus: string;
  currentBalance: number;
  connectionDate?: string;
  closureDate?: string;
  customer: {
    customerId: string;
    customerNumber: string;
    customerType: string;
    firstName?: string;
    middleName?: string;
    lastName?: string;
    organizationName?: string;
    status: string;
  };
  category?: {
    categoryCode: string;
    categoryName: string;
  };
};

const PAGE_SIZE = 50;
const ACCOUNT_STATUSES = ["PENDING", "ACTIVE", "SUSPENDED", "DISCONNECTED", "CLOSED"] as const;
const field = "h-11 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-800 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100";

function customerName(customer: AccountRow["customer"]) {
  return customer.customerType === "ORGANIZATION"
    ? customer.organizationName || "Unnamed organization"
    : [customer.firstName, customer.middleName, customer.lastName].filter(Boolean).join(" ") || "Unnamed customer";
}

function normalizedStatus(value: string) {
  return String(value || "UNKNOWN").trim().toUpperCase();
}

function isActive(row: AccountRow) {
  return normalizedStatus(row.accountStatus) === "ACTIVE";
}

function StatusBadge({ status }: { status: string }) {
  const value = normalizedStatus(status);
  const styles: Record<string, string> = {
    ACTIVE: "border-emerald-200 bg-emerald-50 text-emerald-700",
    PENDING: "border-sky-200 bg-sky-50 text-sky-700",
    SUSPENDED: "border-amber-200 bg-amber-50 text-amber-700",
    DISCONNECTED: "border-orange-200 bg-orange-50 text-orange-700",
    CLOSED: "border-rose-200 bg-rose-50 text-rose-700",
  };
  return (
    <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-bold ${styles[value] ?? "border-slate-200 bg-slate-50 text-slate-600"}`}>
      {value.replace(/_/g, " ")}
    </span>
  );
}

function Metric({ label, value, tone }: { label: string; value: number; tone: "sky" | "green" | "slate" }) {
  const colors = tone === "green"
    ? "border-emerald-100 bg-emerald-50"
    : tone === "slate"
      ? "border-slate-200 bg-slate-50"
      : "border-sky-100 bg-sky-50";
  return (
    <div className={`rounded-2xl border p-4 ${colors}`}>
      <div className="text-xs font-bold uppercase tracking-wide text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-extrabold text-slate-900">{value.toLocaleString()}</div>
    </div>
  );
}

export default function AccountStatusReport() {
  const roles = getSessionUser()?.roles ?? [];
  const canManageStatus = roles.some((role) =>
    ["SYSTEM_ADMIN", "FINANCE_MANAGER", "CUSTOMER_CARE_OFFICER"].includes(role),
  );
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [activity, setActivity] = useState<"ALL" | "ACTIVE" | "INACTIVE">("ALL");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [statusTarget, setStatusTarget] = useState<AccountRow | null>(null);
  const [nextStatus, setNextStatus] = useState("");
  const [savingStatus, setSavingStatus] = useState(false);

  useEffect(() => {
    api.accountStatusReport()
      .then((rows) => setAccounts(rows as AccountRow[]))
      .catch((err) => setError(err instanceof Error ? err.message : "The account status report could not be loaded."))
      .finally(() => setLoading(false));
  }, []);

  const statuses = useMemo(
    () => [...new Set(accounts.map((row) => normalizedStatus(row.accountStatus)))].sort(),
    [accounts],
  );
  const filtered = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    return accounts.filter((row) => {
      const rowStatus = normalizedStatus(row.accountStatus);
      if (activity === "ACTIVE" && !isActive(row)) return false;
      if (activity === "INACTIVE" && isActive(row)) return false;
      if (status && rowStatus !== status) return false;
      if (!term) return true;
      return [row.accountNumber, row.customer.customerNumber, customerName(row.customer), row.category?.categoryName]
        .some((value) => String(value ?? "").toLocaleLowerCase().includes(term));
    });
  }, [accounts, activity, status, search]);

  useEffect(() => setPage(1), [activity, status, search]);

  const activeCount = accounts.filter(isActive).length;
  const inactiveCount = accounts.length - activeCount;
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const visible = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  function exportReport() {
    void exportExcel(
      "account-status-report.xlsx",
      "Account Statuses",
      filtered.map((row) => ({
        "Account Number": row.accountNumber,
        "Customer Number": row.customer.customerNumber,
        Customer: customerName(row.customer),
        Category: row.category?.categoryName ?? "",
        "Account Status": normalizedStatus(row.accountStatus),
        Classification: isActive(row) ? "ACTIVE" : "INACTIVE",
        "Customer Status": normalizedStatus(row.customer.status),
        "Current Balance": Number(row.currentBalance ?? 0),
        "Connection Date": row.connectionDate ? String(row.connectionDate).slice(0, 10) : "",
        "Closure Date": row.closureDate ? String(row.closureDate).slice(0, 10) : "",
      })),
    );
  }

  function openStatusModal(row: AccountRow) {
    setStatusTarget(row);
    setNextStatus(normalizedStatus(row.accountStatus));
    setError("");
  }

  async function saveStatus() {
    if (!statusTarget || !nextStatus || savingStatus) return;
    if (nextStatus === normalizedStatus(statusTarget.accountStatus)) {
      setStatusTarget(null);
      return;
    }

    setSavingStatus(true);
    setError("");
    try {
      const updated = await api.updateAccountStatus(statusTarget.accountId, nextStatus);
      setAccounts((current) => current.map((row) =>
        row.accountId === statusTarget.accountId
          ? { ...row, ...updated, accountStatus: nextStatus }
          : row,
      ));
      showToast(`${statusTarget.accountNumber} changed to ${nextStatus.toLowerCase().replace(/_/g, " ")}.`, "success");
      setStatusTarget(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : "The account status could not be updated.";
      setError(message);
      showToast(message, "error");
    } finally {
      setSavingStatus(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1600px] px-5 py-6 lg:px-8">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">Account Status Report</h1>
          <p className="mt-1 text-sm text-slate-500">Review active accounts and every non-active account status.</p>
        </div>
        <button
          type="button"
          onClick={exportReport}
          disabled={loading || !filtered.length}
          className="h-10 rounded-lg border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Export Excel
        </button>
      </div>

      {error && <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <Metric label="Total accounts" value={accounts.length} tone="sky" />
        <Metric label="Active accounts" value={activeCount} tone="green" />
        <Metric label="Inactive / non-active" value={inactiveCount} tone="slate" />
      </div>

      <div className="mb-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="grid gap-3 md:grid-cols-[minmax(260px,1fr)_220px_220px]">
          <input
            className={field}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search account or customer"
          />
          <select className={field} value={activity} onChange={(event) => setActivity(event.target.value as typeof activity)}>
            <option value="ALL">Active and inactive</option>
            <option value="ACTIVE">Active only</option>
            <option value="INACTIVE">Inactive / non-active only</option>
          </select>
          <select className={field} value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All exact statuses</option>
            {statuses.map((value) => <option key={value} value={value}>{value.replace(/_/g, " ")}</option>)}
          </select>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
          <div className="font-bold text-slate-800">Accounts ({filtered.length.toLocaleString()})</div>
          <div className="text-xs font-semibold text-slate-500">Page {currentPage} of {totalPages}</div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1050px]">
            <thead className="bg-slate-50 text-left text-xs font-bold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Account</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Customer no.</th>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3">Exact status</th>
                <th className="px-4 py-3">Classification</th>
                <th className="px-4 py-3 text-right">Balance</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map((row) => (
                <tr key={row.accountId} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 text-sm font-bold text-sky-700">{row.accountNumber}</td>
                  <td className="px-4 py-3 text-sm font-semibold text-slate-800">
                    <Link className="hover:underline" to={`/customers/${encodeId(row.customer.customerId)}`}>{customerName(row.customer)}</Link>
                  </td>
                  <td className="px-4 py-3 text-sm text-slate-600">{row.customer.customerNumber}</td>
                  <td className="px-4 py-3 text-sm text-slate-600">{row.category?.categoryName ?? "—"}</td>
                  <td className="px-4 py-3"><StatusBadge status={row.accountStatus} /></td>
                  <td className="px-4 py-3">
                    <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${isActive(row) ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>
                      {isActive(row) ? "ACTIVE" : "INACTIVE"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right text-sm font-semibold text-slate-700">KSh {Number(row.currentBalance ?? 0).toLocaleString("en-KE", { minimumFractionDigits: 2 })}</td>
                  <td className="px-4 py-3 text-right">
                    {canManageStatus ? (
                      <button
                        type="button"
                        onClick={() => openStatusModal(row)}
                        className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-bold text-sky-700 transition hover:bg-sky-700 hover:text-white"
                      >
                        Change status
                      </button>
                    ) : <span className="text-xs text-slate-400">View only</span>}
                  </td>
                </tr>
              ))}
              {!loading && !visible.length && <tr><td colSpan={8} className="px-4 py-16 text-center text-sm text-slate-400">No accounts match these filters.</td></tr>}
              {loading && <tr><td colSpan={8} className="px-4 py-16 text-center">
                <div className="inline-flex items-center gap-3 text-sm font-semibold text-sky-700">
                  <span className="h-5 w-5 animate-spin rounded-full border-2 border-sky-200 border-t-sky-700" aria-hidden="true" />
                  Loading account statuses...
                </div>
              </td></tr>}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between border-t px-4 py-3">
          <span className="text-xs text-slate-500">Showing {visible.length} of {filtered.length.toLocaleString()} accounts</span>
          <div className="flex gap-2">
            <button type="button" disabled={currentPage <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))} className="rounded-lg border px-3 py-1.5 text-sm font-semibold disabled:opacity-40">Previous</button>
            <button type="button" disabled={currentPage >= totalPages} onClick={() => setPage((value) => Math.min(totalPages, value + 1))} className="rounded-lg border px-3 py-1.5 text-sm font-semibold disabled:opacity-40">Next</button>
          </div>
        </div>
      </div>

      {statusTarget && (
        <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-slate-950/45 p-4" role="dialog" aria-modal="true" aria-labelledby="account-status-title">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b px-6 py-5">
              <div>
                <h2 id="account-status-title" className="text-lg font-extrabold text-slate-900">Change account status</h2>
                <p className="mt-1 text-sm text-slate-500">{statusTarget.accountNumber} · {customerName(statusTarget.customer)}</p>
              </div>
              <button
                type="button"
                disabled={savingStatus}
                onClick={() => setStatusTarget(null)}
                className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
                aria-label="Close status modal"
              >
                <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </div>
            <div className="space-y-4 px-6 py-5">
              <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 text-sm">
                <div><div className="text-xs font-bold uppercase text-slate-400">Current status</div><div className="mt-2"><StatusBadge status={statusTarget.accountStatus} /></div></div>
                <div><div className="text-xs font-bold uppercase text-slate-400">Classification</div><div className="mt-2 font-bold text-slate-700">{isActive(statusTarget) ? "Active" : "Inactive / non-active"}</div></div>
              </div>
              <label className="block text-sm font-bold text-slate-700">
                New operational status
                <select
                  className={`${field} mt-2`}
                  value={nextStatus}
                  disabled={savingStatus}
                  onChange={(event) => setNextStatus(event.target.value)}
                >
                  {ACCOUNT_STATUSES.map((value) => <option key={value} value={value}>{value.replace(/_/g, " ")}</option>)}
                </select>
              </label>
              <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-800">
                The report groups every status except Active as inactive/non-active. Select the exact operational state that explains why the account is not active.
              </p>
            </div>
            <div className="flex justify-end gap-3 border-t bg-slate-50 px-6 py-4">
              <button type="button" disabled={savingStatus} onClick={() => setStatusTarget(null)} className="h-10 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 disabled:opacity-50">Cancel</button>
              <button
                type="button"
                disabled={savingStatus || !nextStatus || nextStatus === normalizedStatus(statusTarget.accountStatus)}
                onClick={() => void saveStatus()}
                className="inline-flex h-10 min-w-32 items-center justify-center gap-2 rounded-lg bg-sky-700 px-5 text-sm font-bold text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {savingStatus && <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" />}
                {savingStatus ? "Saving..." : "Save status"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
