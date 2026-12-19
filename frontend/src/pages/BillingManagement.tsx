import { FormEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, getSessionUser } from "../lib/api";
import { exportExcel } from "../lib/meterFiles";
import { SearchableSelect } from "../components/SearchableSelect";
import { Pagination } from "../components/Pagination";
import { CheckboxMultiSelect } from "../components/CheckboxMultiSelect";
import { SweetAlertToast } from "../components/SweetAlertToast";
import { maskAddress, maskEmail, maskIdentifier, maskName, maskPhone, usePrivacyMode } from "../lib/privacyMode";
import Swal from "sweetalert2";
import { DateInput } from "../components/DateInput";
import { DeliveryQueueLink } from "../components/DeliveryQueueLink";
import { billingCycleLabel } from "../lib/billingPeriod";
import { nextCycleIdentity } from "../lib/cycleIdentity";

type Row = Record<string, any>;
const INPUT =
  "w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-[15px] leading-5 text-slate-700 outline-none transition duration-200 placeholder:text-sm placeholder:text-slate-400 hover:border-slate-300 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-400";
const TH =
  "px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-slate-500";
const TD = "px-4 py-3 text-[15px] text-slate-600";

function Page({
  title,
  subtitle,
  actions,
  children,
  className = "",
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`mx-auto max-w-[1600px] p-4 lg:px-6 lg:py-5 ${className}`}>
      <div className="page-screen-header mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 lg:text-[26px]">
            {title}
          </h1>
          {subtitle && (
            <p className="mt-1 text-[15px] text-slate-500">{subtitle}</p>
          )}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}
function Card({
  title,
  children,
  className = "",
}: {
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm shadow-slate-200/60 ${className}`}
    >
      {title && (
        <div className="border-b border-slate-100 bg-gradient-to-r from-slate-50/90 to-white px-5 py-4">
          <h2 className="text-[17px] font-bold text-slate-900">{title}</h2>
        </div>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}
function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium leading-5 text-slate-600">
        {label}
        {required && <span className="text-red-500"> *</span>}
      </span>
      {children}
    </label>
  );
}
function Button({
  tone = "blue",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: "blue" | "green" | "red" | "slate" | "orange";
}) {
  const colors = {
    blue: "bg-aqua-700 hover:bg-aqua-600",
    green: "bg-emerald-600 hover:bg-emerald-500",
    red: "bg-red-600 hover:bg-red-500",
    slate: "bg-slate-600 hover:bg-slate-500",
    orange: "bg-orange-500 hover:bg-orange-400",
  };
  return (
    <button
      {...props}
      className={`rounded-xl px-4 py-2.5 text-[15px] font-semibold text-white shadow-sm transition duration-200 hover:-translate-y-0.5 hover:brightness-105 hover:shadow-md active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0 ${colors[tone]} ${className}`}
    />
  );
}
function LinkButton({
  to,
  children,
  tone = "blue",
}: {
  to: string;
  children: ReactNode;
  tone?: "blue" | "green" | "slate" | "orange";
}) {
  const colors = {
    blue: "bg-aqua-700",
    green: "bg-emerald-600",
    slate: "bg-slate-600",
    orange: "bg-orange-500",
  };
  return (
    <Link
      to={to}
      className={`inline-flex items-center justify-center rounded-xl px-4 py-2.5 text-[15px] font-semibold text-white shadow-sm transition duration-200 hover:-translate-y-0.5 hover:brightness-105 hover:shadow-md ${colors[tone]}`}
    >
      {children}
    </Link>
  );
}
function Notice({
  children,
  tone = "red",
}: {
  children: ReactNode;
  tone?: "red" | "blue" | "green";
}) {
  if (tone !== "blue")
    return (
      <SweetAlertToast
        message={children}
        type={tone === "green" ? "success" : "error"}
      />
    );
  const colors = {
    red: "border-red-200 bg-red-50 text-red-700",
    blue: "border-blue-200 bg-blue-50 text-blue-700",
    green: "border-emerald-200 bg-emerald-50 text-emerald-700",
  };
  return (
    <div
      className={`mb-3 whitespace-pre-line rounded-lg border px-3 py-2 text-sm ${colors[tone]}`}
    >
      {children}
    </div>
  );
}
const badges: Record<string, string> = {
  ACTIVE: "bg-emerald-50 text-emerald-700",
  OPEN: "bg-emerald-50 text-emerald-700",
  POSTED: "bg-emerald-50 text-emerald-700",
  PARTIALLY_POSTED: "bg-sky-50 text-sky-700",
  PARTIALLY_PAID: "bg-sky-50 text-sky-700",
  PAID: "bg-emerald-50 text-emerald-700",
  APPROVED: "bg-cyan-50 text-cyan-700",
  PENDING_APPROVAL: "bg-amber-50 text-amber-700",
  PENDING: "bg-amber-50 text-amber-700",
  DRAFT: "bg-slate-100 text-slate-600",
  CLOSED: "bg-slate-100 text-slate-600",
  RETURNED: "bg-orange-50 text-orange-700",
  REJECTED: "bg-red-50 text-red-700",
  CANCELLED: "bg-red-50 text-red-700",
  NOT_REQUIRED: "bg-slate-100 text-slate-600",
  NONE: "bg-slate-100 text-slate-600",
};
function pretty(value?: string | null) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
function Badge({ value }: { value?: string | null }) {
  const key = value ?? "NONE";
  return (
    <span
      className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${badges[key] ?? "bg-violet-50 text-violet-700"}`}
    >
      {pretty(key)}
    </span>
  );
}
function money(value: any) {
  return `KSh ${Number(value ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function date(value?: string) {
  return value
    ? new Date(value).toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        timeZone: "Africa/Nairobi",
      })
    : "—";
}
function dateTime(value?: string) {
  return value ? new Date(value).toLocaleString() : "—";
}
function person(value?: Row) {
  return value
    ? `${value.firstName ?? ""} ${value.lastName ?? ""}`.trim() ||
        value.username
    : "System";
}
function Spinner() {
  return (
    <div className="flex min-h-40 items-center justify-center text-slate-400">
      <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-aqua-600 border-t-transparent" />
      Loading…
    </div>
  );
}
function Kpi({
  label,
  value,
  tone = "text-slate-900",
  to,
}: {
  label: string;
  value: ReactNode;
  tone?: string;
  to?: string;
}) {
  const content = (
    <>
      <div className="text-sm text-slate-500">{label}</div>
      <div className="mt-1 flex items-center justify-between gap-3">
        <div className={`text-2xl font-bold ${tone}`}>{value}</div>
        {to && <span className="text-lg text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-aqua-600" aria-hidden>→</span>}
      </div>
    </>
  );
  const className = `rounded-xl border border-slate-200 bg-white p-4 shadow-sm ${to ? "group cursor-pointer transition hover:-translate-y-0.5 hover:border-aqua-300 hover:shadow-md focus:outline-none focus:ring-4 focus:ring-aqua-500/10" : ""}`;
  return to
    ? <Link to={to} className={className} aria-label={`${label}: ${String(value)}. Open details`}>{content}</Link>
    : <div className={className}>{content}</div>;
}

function BillingStatusChart({
  generated,
  pending,
  approvedAwaitingPosting,
  posted,
  cancelled,
  postingInconsistencies,
}: {
  generated: number;
  pending: number;
  approvedAwaitingPosting: number;
  posted: number;
  cancelled: number;
  postingInconsistencies: number;
}) {
  const accounted = pending + approvedAwaitingPosting + posted + cancelled + postingInconsistencies;
  const other = Math.max(0, generated - accounted);
  const segments = [
    { label: "Posted", value: posted, color: "#10b981" },
    { label: "Approved — awaiting posting", value: approvedAwaitingPosting, color: "#0891b2" },
    { label: "Pending approval", value: pending, color: "#f59e0b" },
    { label: "Cancelled", value: cancelled, color: "#ef4444" },
    { label: "Posting inconsistency", value: postingInconsistencies, color: "#be123c" },
    { label: "Other", value: other, color: "#94a3b8" },
  ];
  const total = Math.max(0, generated);
  let cursor = 0;
  const gradient = total
    ? segments
        .filter((segment) => segment.value > 0)
        .map((segment) => {
          const start = cursor;
          cursor += (segment.value / total) * 100;
          return `${segment.color} ${start}% ${cursor}%`;
        })
        .join(", ")
    : "#e2e8f0 0 100%";
  return (
    <Card title="Bill status distribution" className="h-full">
      <div className="flex flex-col items-center gap-6 sm:flex-row sm:justify-center">
        <div
          role="img"
          aria-label={`Status distribution for ${total} bills`}
          className="relative h-44 w-44 shrink-0 rounded-full shadow-inner transition duration-300 hover:scale-[1.03]"
          style={{ background: `conic-gradient(${gradient})` }}
        >
          <div className="absolute inset-[22px] grid place-items-center rounded-full bg-white shadow-sm">
            <div className="text-center">
              <div className="text-3xl font-extrabold text-slate-900">
                {total.toLocaleString()}
              </div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Total bills
              </div>
            </div>
          </div>
        </div>
        <div className="grid w-full grid-cols-2 gap-3">
          {segments.map((segment) => (
            <div
              key={segment.label}
              className="rounded-xl border border-slate-100 bg-slate-50/60 p-3 transition hover:bg-white hover:shadow-sm"
            >
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: segment.color }}
                />
                {segment.label}
              </div>
              <div className="mt-1.5 flex items-end justify-between gap-2">
                <strong className="text-xl text-slate-900">
                  {segment.value.toLocaleString()}
                </strong>
                <span className="text-xs font-semibold text-slate-400">
                  {total ? Math.round((segment.value / total) * 100) : 0}%
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

function BillingWorkflowChart({
  generated,
  approvedAwaitingPosting,
  posted,
  notified,
  totalBilling,
}: {
  generated: number;
  approvedAwaitingPosting: number;
  posted: number;
  notified: number;
  totalBilling: number;
}) {
  const stages = [
    {
      label: "Generated",
      value: generated,
      color: "from-sky-600 to-cyan-400",
      icon: "01",
    },
    {
      label: "Approved — awaiting posting",
      value: approvedAwaitingPosting,
      color: "from-cyan-600 to-sky-400",
      icon: "02",
    },
    {
      label: "Posted",
      value: posted,
      color: "from-emerald-600 to-teal-400",
      icon: "03",
    },
    {
      label: "Notified after posting",
      value: notified,
      color: "from-violet-600 to-fuchsia-400",
      icon: "04",
    },
  ];
  const average = generated ? totalBilling / generated : 0;
  return (
    <Card title="Billing workflow" className="h-full">
      <div className="mb-5 grid grid-cols-2 gap-3">
        <div className="rounded-xl bg-slate-900 p-4 text-white">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Current billing
          </div>
          <div className="mt-1 text-2xl font-extrabold">
            {money(totalBilling)}
          </div>
        </div>
        <div className="rounded-xl border border-emerald-100 bg-emerald-50 p-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-emerald-700">
            Average bill
          </div>
          <div className="mt-1 text-2xl font-extrabold text-slate-900">
            {money(average)}
          </div>
        </div>
      </div>
      <div className="space-y-5">
        {stages.map((stage) => {
          const pct = generated
            ? Math.min(100, Math.round((stage.value / generated) * 100))
            : 0;
          return (
            <div key={stage.label} className="group">
              <div className="mb-2 flex items-center justify-between">
                <span className="flex items-center gap-2.5 text-sm font-bold text-slate-700">
                  <span className="grid h-7 w-7 place-items-center rounded-lg bg-slate-100 text-[10px] font-extrabold text-slate-500 transition group-hover:bg-emerald-50 group-hover:text-emerald-700">
                    {stage.icon}
                  </span>
                  {stage.label}
                </span>
                <span className="text-sm">
                  <strong className="text-slate-900">
                    {stage.value.toLocaleString()}
                  </strong>
                  <span className="ml-2 text-xs font-semibold text-slate-400">
                    {pct}%
                  </span>
                </span>
              </div>
              <div className="h-3 overflow-hidden rounded-full bg-slate-100">
                <div
                  className={`h-full rounded-full bg-gradient-to-r ${stage.color} shadow-sm transition-all duration-700`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function CycleSelect({
  cycles,
  value,
  onChange,
  includeBlank = true,
  blankLabel = "Select billing period",
  disabled = false,
}: {
  cycles: Row[];
  value: string;
  onChange: (value: string) => void;
  includeBlank?: boolean;
  blankLabel?: string;
  disabled?: boolean;
}) {
  return (
    <SearchableSelect
      className={INPUT}
      menuMinWidth={600}
      wrapOptions
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    >
      {includeBlank && <option value="">{blankLabel}</option>}
      {cycles.map((cycle) => {
        const operationalStatus = cycle.operationalStatus ?? cycle.status;
        const completionStatus = cycle.completionStatus;
        return (
          <option key={cycle.billingCycleId} value={cycle.billingCycleId}>
            {billingCycleLabel(cycle)} · Period: {pretty(operationalStatus)}
            {completionStatus && completionStatus !== operationalStatus
              ? ` · Bills: ${pretty(completionStatus)}`
              : ""}
          </option>
        );
      })}
    </SearchableSelect>
  );
}

function BillingPeriodGroupSelect({
  groups,
  value,
  onChange,
  disabled = false,
}: {
  groups: Row[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <SearchableSelect className={INPUT} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="">Select billing group</option>
      {groups.map((group) => (
        <option key={group.billingPeriodGroupId} value={group.billingPeriodGroupId}>
          {group.groupName} · {pretty(group.status)} · {Number(group.totals?.bills ?? 0).toLocaleString()} bills
          {Number(group.replacementCount ?? 0) ? ` (${Number(group.replacementCount).toLocaleString()} replacements)` : ""}
        </option>
      ))}
    </SearchableSelect>
  );
}

function billingCycleFitsPeriodGroup(cycle: Row, group: Row | undefined) {
  if (!group || String(cycle.billingPeriodGroupId) !== String(group.billingPeriodGroupId)) {
    return false;
  }
  const cycleStart = new Date(cycle.periodStart).getTime();
  const cycleEnd = new Date(cycle.periodEnd).getTime();
  const groupStart = new Date(group.periodStart).getTime();
  const groupEnd = new Date(group.periodEnd).getTime();
  return [cycleStart, cycleEnd, groupStart, groupEnd].every(Number.isFinite) &&
    cycleStart >= groupStart && cycleEnd <= groupEnd;
}

export function BillingDashboard() {
  const [groups, setGroups] = useState<Row[]>([]);
  const [groupId, setGroupId] = useState("");
  const [data, setData] = useState<Row | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api
      .listBillingPeriodGroups()
      .then((rows) => {
        setGroups(rows);
        if (rows[0]) setGroupId(String(rows[0].billingPeriodGroupId));
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    api
      .billingDashboard("", groupId)
      .then((row) => {
        setData(row);
        setError("");
      })
      .catch((e) => setError(e.message));
  }, [groupId]);
  const generated = Number(data?.billsGenerated ?? 0);
  const approvedAwaitingPosting = Number(data?.approvedAwaitingPosting ?? 0);
  const posted = Number(data?.posted ?? 0);
  const readyToPost = Number(data?.readyToPost ?? 0);
  const notified = Number(data?.notified ?? 0);
  const postingInconsistencies = Number(data?.postingInconsistencies ?? 0);
  const unpostedNotifications = Number(data?.unpostedNotifications ?? 0);
  const eligibleNotBilled = Number(data?.eligibleNotBilled ?? 0);
  const eligibleNotNotifiedMeterReplacement = Number(data?.eligibleNotNotifiedMeterReplacement ?? 0);
  const eligibleNotNotifiedOther = Number(data?.eligibleNotNotifiedOther ?? 0);
  return (
    <Page
      title="Billing management dashboard"
      subtitle="Billing progress, approvals, posting, notifications and exceptions"
      actions={
        <>
          <LinkButton to="/billing/periods" tone="green">
            Create billing period
          </LinkButton>
          <LinkButton to="/billing/generate">Generate bills ({eligibleNotBilled.toLocaleString()})</LinkButton>
          <LinkButton to={`/billing/approvals?billingPeriodGroupId=${groupId}`} tone="orange">
            Post approved batch ({readyToPost.toLocaleString()})
          </LinkButton>
        </>
      }
    >
      {error && <Notice>{error}</Notice>}
      <Card className="mb-4">
        <Field label="Billing period">
          <BillingPeriodGroupSelect groups={groups} value={groupId} onChange={setGroupId} />
        </Field>
      </Card>
      {!data ? (
        <Spinner />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="Bills generated" value={generated} to={`/billing/invoices?billingPeriodGroupId=${groupId}`} />
            <Kpi
              label="Pending approval"
              value={data.pending}
              tone="text-amber-600"
              to={`/billing/approvals?billingPeriodGroupId=${groupId}`}
            />
            <Kpi
              label="Approved — awaiting posting"
              value={approvedAwaitingPosting}
              tone="text-cyan-700"
              to={`/billing/invoices?billingPeriodGroupId=${groupId}&status=APPROVED`}
            />
            <Kpi
              label="Posted"
              value={posted}
              tone="text-emerald-700"
              to={`/billing/invoices?billingPeriodGroupId=${groupId}&status=POSTED_GROUP`}
            />
            <Kpi
              label="Total current billing"
              value={money(data.totalBilling)}
              tone="text-aqua-700"
              to={`/billing/periods?view=register&billingPeriodGroupId=${groupId}`}
            />
            <Kpi label="Notifications sent" value={notified} to="/billing/notifications" />
            {unpostedNotifications > 0 && (
              <Kpi
                label="Unposted bills notified"
                value={unpostedNotifications}
                tone="text-red-600"
                to={`/billing/invoices?billingPeriodGroupId=${groupId}&status=APPROVED`}
              />
            )}
            <Kpi
              label="Eligible readings not billed"
              value={eligibleNotBilled}
              tone="text-amber-600"
              to="/billing/generate"
            />
            <Kpi
              label="MR bills not notified"
              value={eligibleNotNotifiedMeterReplacement}
              tone="text-orange-600"
              to={`/billing/notifications?billingPeriodGroupId=${groupId}&billingCategory=MR&notificationStatus=NOT_NOTIFIED`}
            />
            <Kpi
              label="Other bills not notified"
              value={eligibleNotNotifiedOther}
              tone="text-orange-600"
              to={`/billing/notifications?billingPeriodGroupId=${groupId}&billingCategory=OTHER&notificationStatus=NOT_NOTIFIED`}
            />
            <Kpi
              label="Pending adjustments"
              value={data.adjustments}
              tone="text-orange-600"
              to="/billing/adjustments/approvals"
            />
            <Kpi
              label="Security alerts"
              value={data.alerts}
              tone="text-red-600"
              to="/billing/alerts"
            />
            {postingInconsistencies > 0 && (
              <Kpi
                label="Posting inconsistencies"
                value={postingInconsistencies}
                tone="text-red-600"
                to={`/billing/invoices?billingPeriodGroupId=${groupId}&status=APPROVED`}
              />
            )}
            <Kpi label="Cancelled bills" value={data.cancelled} to={`/billing/invoices?billingPeriodGroupId=${groupId}&status=CANCELLED`} />
          </div>
          <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
            <BillingStatusChart
              generated={generated}
              pending={Number(data.pending ?? 0)}
              approvedAwaitingPosting={approvedAwaitingPosting}
              posted={posted}
              cancelled={Number(data.cancelled ?? 0)}
              postingInconsistencies={postingInconsistencies}
            />
            <BillingWorkflowChart
              generated={generated}
              approvedAwaitingPosting={approvedAwaitingPosting}
              posted={posted}
              notified={notified}
              totalBilling={Number(data.totalBilling ?? 0)}
            />
          </div>
          <Card title="Recent billing activity" className="mt-4">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className={TH}>Date</th>
                    <th className={TH}>Bill</th>
                    <th className={TH}>Customer</th>
                    <th className={TH}>Action</th>
                    <th className={TH}>User</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.recent ?? []).map((event: Row) => (
                    <tr key={event.billingEventId} className="border-t">
                      <td className={TD}>{dateTime(event.createdAt)}</td>
                      <td className={TD}>
                        {event.bill?.billNumber ?? "Period"}
                      </td>
                      <td className={TD}>{event.customerName ?? "—"}</td>
                      <td className={TD}>{pretty(event.eventType)}</td>
                      <td className={TD}>{person(event.performer)}</td>
                    </tr>
                  ))}
                  {!data.recent?.length && (
                    <tr>
                      <td
                        colSpan={5}
                        className="p-8 text-center text-slate-400"
                      >
                        Billing activity will appear here.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </Page>
  );
}

export function IndividualBillingWorkspace() {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const dueDate = new Date(now.getFullYear(), now.getMonth() + 1, 10);
  const penaltyDate = new Date(now.getFullYear(), now.getMonth() + 1, 15);
  const iso = (value: Date) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  const cycleSuffix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const [savedSelection] = useState<{
    accountIds: string[];
    readingCycleId: string;
    billingCycleId: string;
  }>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem("aquaflow_individual_billing_selection") ?? "{}");
      return {
        accountIds: Array.isArray(stored.accountIds) ? stored.accountIds.map(String) : [],
        readingCycleId: String(stored.readingCycleId ?? ""),
        billingCycleId: String(stored.billingCycleId ?? ""),
      };
    } catch {
      return { accountIds: [], readingCycleId: "", billingCycleId: "" };
    }
  });
  const [accounts, setAccounts] = useState<Row[]>([]);
  const [readingCycles, setReadingCycles] = useState<Row[]>([]);
  const [billingCycles, setBillingCycles] = useState<Row[]>([]);
  const [periodGroups, setPeriodGroups] = useState<Row[]>([]);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>(savedSelection.accountIds);
  const [readingCycleId, setReadingCycleId] = useState(savedSelection.readingCycleId);
  const [billingCycleId, setBillingCycleId] = useState(savedSelection.billingCycleId);
  const restorePreviewPending = useRef(Boolean(
    savedSelection.accountIds.length && savedSelection.billingCycleId,
  ));
  const [worklist, setWorklist] = useState<Row[]>([]);
  const [readingValues, setReadingValues] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Row | null>(null);
  const [bills, setBills] = useState<Row[]>([]);
  const [showSetup, setShowSetup] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMeters, setLoadingMeters] = useState(false);
  const [loadingBills, setLoadingBills] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [readingForm, setReadingForm] = useState<Row>({
    cycleCode: `RC-${cycleSuffix}`,
    cycleName: `Meter readings · ${now.toLocaleString(undefined, { month: "long", year: "numeric" })}`,
    startDate: iso(monthStart), endDate: iso(monthEnd), status: "OPEN", remarks: "Individual billing workspace",
  });
  const [billingForm, setBillingForm] = useState<Row>({
    cycleCode: `BC-${cycleSuffix}`,
    cycleName: now.toLocaleString(undefined, { month: "long", year: "numeric" }),
    periodStart: iso(monthStart), periodEnd: iso(monthEnd), dueDate: iso(dueDate), penaltyDate: iso(penaltyDate),
    frequency: "MONTHLY", status: "OPEN", defaultNotification: "SMS", remarks: "Individual billing workspace",
  });

  const actor = getSessionUser();
  const roles = actor?.roles ?? [];
  const hasRole = (...allowed: string[]) => roles.some((role) => allowed.includes(role));
  const canCapture = hasRole("SYSTEM_ADMIN", "METER_READER", "METER_SUPERVISOR", "SUPERVISOR");
  const canManageReadingCycles = hasRole("SYSTEM_ADMIN", "SUPERVISOR", "METER_SUPERVISOR");
  const canManageBillingPeriods = hasRole("SYSTEM_ADMIN", "BILLING_OFFICER", "BILLING_SUPERVISOR");
  const canApproveReadings = hasRole("SYSTEM_ADMIN", "SUPERVISOR", "METER_SUPERVISOR", "BILLING_SUPERVISOR");
  const canGenerate = hasRole("SYSTEM_ADMIN", "BILLING_OFFICER");
  const canApproveBills = hasRole("SYSTEM_ADMIN", "BILLING_SUPERVISOR", "FINANCE_MANAGER");
  const canPost = hasRole("SYSTEM_ADMIN", "FINANCE_MANAGER");
  const canNotify = hasRole("SYSTEM_ADMIN", "BILLING_OFFICER", "BILLING_SUPERVISOR");

  async function loadReferenceData(preferredReadingCycleId = readingCycleId, preferredBillingCycleId = billingCycleId) {
    const [accountRows, readingRows, billingRows, groupRows] = await Promise.all([
      api.listReadingAccounts(), api.listReadingCycles(), api.listBillingCycles(), api.listReadingPeriodGroups(),
    ]);
    setAccounts(accountRows);
    setReadingCycles(readingRows);
    setBillingCycles(billingRows);
    setPeriodGroups(groupRows);
    const today = iso(new Date());
    const matchingGroup = groupRows.find((group: Row) => {
      const groupStart = String(group.periodStart).slice(0, 10);
      const groupEnd = String(group.periodEnd).slice(0, 10);
      return billingForm.periodStart >= groupStart && billingForm.periodEnd <= groupEnd;
    }) ?? groupRows.find((group: Row) => {
      const groupStart = String(group.periodStart).slice(0, 10);
      const groupEnd = String(group.periodEnd).slice(0, 10);
      return today >= groupStart && today <= groupEnd;
    });
    if (matchingGroup) {
      const groupId = String(matchingGroup.billingPeriodGroupId);
      setReadingForm((current: Row) => current.billingPeriodGroupId ? current : { ...current, billingPeriodGroupId: groupId });
      setBillingForm((current: Row) => current.billingPeriodGroupId ? current : { ...current, billingPeriodGroupId: groupId });
    }
    const validAccountIds = selectedAccountIds.filter((accountId) =>
      accountRows.some((account: Row) => String(account.accountId) === accountId),
    );
    setSelectedAccountIds(validAccountIds);
    const preferredReadingCycle = readingRows.find((cycle: Row) => String(cycle.readingCycleId) === preferredReadingCycleId);
    const linkedBillingCycleId = preferredReadingCycle?.billingCycleId
      ? String(preferredReadingCycle.billingCycleId)
      : "";
    const preferredPeriod = billingRows.find((cycle: Row) =>
      String(cycle.billingCycleId) === preferredBillingCycleId ||
      (linkedBillingCycleId && String(cycle.billingCycleId) === linkedBillingCycleId),
    );
    if (preferredPeriod) {
      setBillingCycleId(String(preferredPeriod.billingCycleId));
      const linkedReadingCycle = preferredPeriod.readingCycles?.[0];
      setReadingCycleId(linkedReadingCycle ? String(linkedReadingCycle.readingCycleId) : preferredReadingCycle ? String(preferredReadingCycle.readingCycleId) : "");
    } else {
      setBillingCycleId("");
      setReadingCycleId(preferredReadingCycle ? String(preferredReadingCycle.readingCycleId) : "");
    }
  }
  async function loadBills(cycleId = billingCycleId) {
    if (!cycleId) {
      setBills([]);
      setLoadingBills(false);
      return;
    }
    setLoadingBills(true);
    try {
      const rows = await api.listBills({ billingCycleId: cycleId, limit: "10000" });
      setBills(rows.filter((bill: Row) => selectedAccountIds.includes(String(bill.accountId))));
    } finally {
      setLoadingBills(false);
    }
  }
  useEffect(() => {
    loadReferenceData().catch((e) => setError(e.message)).finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    localStorage.setItem("aquaflow_individual_billing_selection", JSON.stringify({
      accountIds: selectedAccountIds,
      readingCycleId,
      billingCycleId,
    }));
  }, [selectedAccountIds.join(","), readingCycleId, billingCycleId]);
  useEffect(() => {
    let active = true;
    setPreview(null);
    setBills([]);
    if (!readingCycleId || !selectedAccountIds.length) {
      setWorklist([]);
      return () => { active = false; };
    }
    setLoadingMeters(true);
    api.readingWorklist({ cycleId: readingCycleId, accountIds: selectedAccountIds.join(",") })
      .then((rows) => {
        if (!active) return;
        setWorklist(rows);
        setReadingValues((current) => Object.fromEntries(rows.map((row: Row) => [
          String(row.meterId), row.cycleReading?.currentReading == null ? current[String(row.meterId)] ?? "" : String(row.cycleReading.currentReading),
        ])));
      })
      .catch((e) => active && setError(e.message))
      .finally(() => active && setLoadingMeters(false));
    return () => { active = false; };
  }, [readingCycleId, selectedAccountIds.join(",")]);
  useEffect(() => {
    loadBills().catch((e) => setError(e.message));
  }, [billingCycleId, selectedAccountIds.join(",")]);
  useEffect(() => {
    if (loading || !restorePreviewPending.current) return;
    restorePreviewPending.current = false;
    if (!billingCycleId || !selectedAccountIds.length) return;
    const linkedReadingCycle = readingCycles.find((cycle) =>
      String(cycle.readingCycleId) === readingCycleId,
    );
    // Previewing bills is only valid after readings are closed. A saved open
    // workspace should return to reading capture without raising a load error.
    if (linkedReadingCycle?.status !== "CLOSED") return;
    api.previewBills({
      billingCycleId,
      accountIds: selectedAccountIds.join(","),
      includePreviousBalance: true,
    }).then(setPreview).catch((e) => setError(e.message));
  }, [loading, billingCycleId, selectedAccountIds.join(",")]);

  const selectedReadingCycle = readingCycles.find((cycle) => String(cycle.readingCycleId) === readingCycleId);
  const selectedBillingCycle = billingCycles.find((cycle) => String(cycle.billingCycleId) === billingCycleId);
  const readingSetupGroup = periodGroups.find((group) =>
    String(group.billingPeriodGroupId) === String(readingForm.billingPeriodGroupId ?? ""),
  );
  const billingSetupGroup = periodGroups.find((group) =>
    String(group.billingPeriodGroupId) === String(selectedReadingCycle?.billingPeriodGroupId ?? billingForm.billingPeriodGroupId ?? ""),
  );
  const automaticReadingIdentity = useMemo(
    () => nextCycleIdentity("reading", readingSetupGroup, readingCycles),
    [readingSetupGroup, readingCycles],
  );
  const automaticBillingIdentity = useMemo(
    () => nextCycleIdentity("billing", billingSetupGroup, billingCycles),
    [billingSetupGroup, billingCycles],
  );
  useEffect(() => {
    if (!readingSetupGroup) return;
    setReadingForm((current: Row) => current.cycleCode === automaticReadingIdentity.code && current.cycleName === automaticReadingIdentity.name
      ? current
      : { ...current, cycleCode: automaticReadingIdentity.code, cycleName: automaticReadingIdentity.name });
  }, [readingSetupGroup, automaticReadingIdentity.code, automaticReadingIdentity.name]);
  useEffect(() => {
    if (!billingSetupGroup) return;
    setBillingForm((current: Row) => current.cycleCode === automaticBillingIdentity.code && current.cycleName === automaticBillingIdentity.name
      ? current
      : {
          ...current,
          billingPeriodGroupId: String(billingSetupGroup.billingPeriodGroupId),
          cycleCode: automaticBillingIdentity.code,
          cycleName: automaticBillingIdentity.name,
        });
  }, [billingSetupGroup, automaticBillingIdentity.code, automaticBillingIdentity.name]);
  const accountOptions = accounts.filter((account) => ["ACTIVE", "SUSPENDED"].includes(account.accountStatus)).map((account) => ({
    value: String(account.accountId), label: `${account.accountNumber} · ${accountCustomerName(account)}`,
  }));
  const selectedAccounts = accounts.filter((account) => selectedAccountIds.includes(String(account.accountId)));
  const worklistAccountIds = new Set(worklist.map((row) => String(row.accountId)));
  const missingMeterAccounts = selectedAccounts.filter((account) => !worklistAccountIds.has(String(account.accountId)));
  const previousReading = (row: Row) => Number(row.cycleReading?.previousReading ?? row.meter?.readings?.[0]?.currentReading ?? row.meter?.openingReading ?? 0);
  const invalidReadingRows = worklist.filter((row) => {
    if (row.cycleReading || readingValues[String(row.meterId)] === "") return false;
    const current = Number(readingValues[String(row.meterId)]);
    return !Number.isFinite(current) || current < previousReading(row);
  });
  const pendingReadingIds = worklist.filter((row) => row.cycleReading?.approvalStatus === "PENDING").map((row) => String(row.cycleReading.readingId));
  const approvedReadingCount = worklist.filter((row) => row.cycleReading?.approvalStatus === "APPROVED").length;
  const approvedReadingAccountIds = Array.from(new Set(worklist
    .filter((row) => row.cycleReading?.approvalStatus === "APPROVED")
    .map((row) => String(row.accountId))));
  const uncapturedReadingAccountIds = Array.from(new Set(worklist
    .filter((row) => !row.cycleReading)
    .map((row) => String(row.accountId))));
  const noOpenReadingCycle = !readingCycles.some((cycle) => cycle.status === "OPEN");
  const closedCycleHasUncapturedReadings = selectedReadingCycle?.status === "CLOSED" && worklist.some((row) => !row.cycleReading);
  const mixedReadingReadiness = selectedReadingCycle?.status === "CLOSED" && approvedReadingAccountIds.length > 0 && uncapturedReadingAccountIds.length > 0;
  const needsReadingCycle = selectedAccountIds.length > 0 && (
    (!readingCycleId && noOpenReadingCycle) || (closedCycleHasUncapturedReadings && !approvedReadingAccountIds.length)
  );
  const readingsReadyForBilling = worklist.length > 0 && worklist.every((row) => row.cycleReading?.approvalStatus === "APPROVED");
  const needsBillingPeriod = !needsReadingCycle && selectedReadingCycle?.status === "CLOSED" && readingsReadyForBilling && !billingCycleId && !selectedReadingCycle?.billingCycleId;
  const cyclesAwaitingBilling = readingCycles.filter((cycle) => {
    if (cycle.status !== "CLOSED") return false;
    if (!cycle.billingCycleId) return true;
    const linkedPeriod = billingCycles.find((period) => String(period.billingCycleId) === String(cycle.billingCycleId));
    return !linkedPeriod || linkedPeriod.status !== "POSTED";
  });
  const earlierCyclesAwaitingBilling = cyclesAwaitingBilling.filter((cycle) =>
    String(cycle.readingCycleId) !== readingCycleId &&
    (!selectedReadingCycle || new Date(cycle.endDate) < new Date(selectedReadingCycle.startDate)),
  );
  const previewByAccount = new Map((preview?.rows ?? []).map((row: Row) => [String(row.accountId), row]));
  const selectedBills = billingCycleId
    ? bills.filter((bill) => selectedAccountIds.includes(String(bill.accountId)))
    : [];
  const pendingBillIds = selectedBills.filter((bill) => bill.status === "PENDING_APPROVAL").map((bill) => String(bill.billId));
  const approvedBillIds = selectedBills.filter((bill) => bill.status === "APPROVED").map((bill) => String(bill.billId));
  const billHasExistingSms = (bill: Row) =>
    ["QUEUED", "SENT", "DELIVERED"].includes(String(bill.notificationStatus ?? "")) ||
    (bill.generalNotifications ?? []).some((notification: Row) =>
      ["QUEUED", "SENT", "DELIVERED"].includes(String(notification.deliveryStatus ?? "")),
    );
  const notifiablePostedBills = selectedBills.filter((bill) =>
    ["POSTED", "PARTIALLY_PAID", "PAID"].includes(bill.status) &&
    Boolean(bill.readingId ?? bill.reading),
  );
  const notifiableBillIds = notifiablePostedBills
    .filter((bill) => !billHasExistingSms(bill))
    .map((bill) => String(bill.billId));
  const smsAlreadyRequestedCount = notifiablePostedBills.filter(billHasExistingSms).length;
  const smsActionLabel = notifiableBillIds.length
    ? `Send ${notifiableBillIds.length} bill SMS`
    : smsAlreadyRequestedCount
      ? "Bill SMS already sent"
      : "No bill SMS due";

  async function operation(label: string, action: () => Promise<void>) {
    setBusy(label); setError(""); setMessage("");
    try { await action(); } catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }
  async function createReadingCycle() {
    if (cyclesAwaitingBilling.length) {
      const confirmation = await Swal.fire({
        icon: "warning",
        title: `${cyclesAwaitingBilling.length} closed cycle(s) still await billing`,
        text: `${cyclesAwaitingBilling.slice(0, 4).map((cycle) => cycle.cycleCode).join(", ")}${cyclesAwaitingBilling.length > 4 ? " and others" : ""} must be billed before newer bills can be posted. You may create the next reading cycle and capture readings in parallel.`,
        showCancelButton: true,
        confirmButtonText: "Create next cycle",
        confirmButtonColor: "#0369a1",
      });
      if (!confirmation.isConfirmed) return;
    }
    await operation("creating-reading-cycle", async () => {
      const created = await api.createReadingCycle(readingForm);
      await loadReferenceData(String(created.readingCycleId), billingCycleId);
      setReadingCycleId(String(created.readingCycleId));
      setBillingCycleId("");
      setShowSetup(false);
      setMessage("Reading cycle created and selected. Enter the current meter readings to continue.");
    });
  }
  async function createBillingPeriod() {
    if (!readingCycleId) return;
    await operation("creating-billing-period", async () => {
      const created = await api.createBillingCycle({
        ...billingForm,
        billingPeriodGroupId: selectedReadingCycle?.billingPeriodGroupId ?? billingForm.billingPeriodGroupId,
        readingCycleId,
      });
      await loadReferenceData(readingCycleId, String(created.billingCycleId));
      setBillingCycleId(String(created.billingCycleId));
      setShowSetup(false);
      setMessage("Billing period created, linked and selected. You can now preview the selected bills.");
    });
  }
  async function saveReadings() {
    const rows = worklist.filter((row) => !row.cycleReading && readingValues[String(row.meterId)] !== "");
    if (!rows.length) return setError("Enter at least one current reading that has not already been captured.");
    if (invalidReadingRows.length) {
      return setError("A current reading cannot be lower than its previous reading. Correct the highlighted meter reading before saving.");
    }
    await operation("saving-readings", async () => {
      const result = await api.syncReadings(rows.map((row) => ({
        meterId: String(row.meterId), readingCycleId, previousReading: previousReading(row),
        currentReading: Number(readingValues[String(row.meterId)]), readingType: "ACTUAL",
        readingDate: new Date().toISOString(), meterCondition: "GOOD", evidence: [],
        remarks: "Captured in individual billing workspace",
      })));
      if (result.failed) throw new Error(result.results?.find((item: Row) => !item.ok)?.error ?? `${result.failed} reading(s) failed.`);
      setMessage(`${result.succeeded} meter reading(s) captured.`);
      const rowsAfter = await api.readingWorklist({ cycleId: readingCycleId, accountIds: selectedAccountIds.join(",") }); setWorklist(rowsAfter);
    });
  }
  async function approveReadings() {
    await operation("approving-readings", async () => {
      const result = await api.bulkDecideReadings(pendingReadingIds, "APPROVED", "Approved in individual billing workspace");
      setMessage(`${result.updated} reading(s) approved.`);
      const rows = await api.readingWorklist({ cycleId: readingCycleId, accountIds: selectedAccountIds.join(",") }); setWorklist(rows);
    });
  }
  async function closeReadingCycle() {
    const confirmation = await Swal.fire({ icon: "warning", title: "Close the reading cycle?", text: "This closes the entire reading cycle, not only the selected accounts. No more readings can be captured in it.", showCancelButton: true, confirmButtonText: "Close cycle", confirmButtonColor: "#475569" });
    if (!confirmation.isConfirmed) return;
    await operation("closing-reading-cycle", async () => {
      await api.updateReadingCycleStatus(readingCycleId, "CLOSED");
      await loadReferenceData(readingCycleId, billingCycleId); setMessage("Reading cycle closed and ready for billing.");
    });
  }
  async function previewSelectedBills() {
    await operation("previewing", async () => {
      const result = await api.previewBills({ billingCycleId, accountIds: selectedAccountIds.join(","), includePreviousBalance: true });
      setPreview(result); setMessage(`${result.summary.eligible} of ${result.summary.accounts} selected account(s) are ready to bill.`);
    });
  }
  async function generateSelectedBills() {
    await operation("generating", async () => {
      const result = await api.generateBills({ billingCycleId, accountIds: selectedAccountIds, includePreviousBalance: true, includePenalties: true, sendForApproval: true });
      await loadBills(); setPreview(null); setMessage(`${result.generated} bill(s) generated and sent for approval.`);
    });
  }
  async function approveBills() {
    await operation("approving-bills", async () => {
      const result = await api.decideBills(pendingBillIds, "APPROVE", "Approved in individual billing workspace");
      await loadBills(); setMessage(`${result.updated} bill(s) approved.`);
    });
  }
  async function postBills() {
    const confirmation = await Swal.fire({ icon: "warning", title: `Post ${approvedBillIds.length} bill(s)?`, text: "Posting immediately updates the selected customer account balances.", showCancelButton: true, confirmButtonText: "Post approved bills", confirmButtonColor: "#ea580c" });
    if (!confirmation.isConfirmed) return;
    await operation("posting-bills", async () => {
      const result = await api.postBills(approvedBillIds, "Posted from individual billing workspace");
      await loadBills(); setMessage(`${result.posted} bill(s) posted to customer accounts.`);
    });
  }
  async function sendSms() {
    const confirmation = await Swal.fire({ icon: "question", title: `Send ${notifiableBillIds.length} bill SMS?`, text: "Messages will be queued and immediately processed through the active SMS provider.", showCancelButton: true, confirmButtonText: "Send bill SMS", confirmButtonColor: "#059669" });
    if (!confirmation.isConfirmed) return;
    await operation("sending-sms", async () => {
      const queued = await api.sendBillNotifications({ billingCycleId, billIds: notifiableBillIds, channels: ["SMS"] });
      const processed = queued.notificationIds?.length ? await api.processNotifications(queued.notificationIds) : null;
      const delivered = (processed?.processed ?? []).filter((item: Row) => ["SENT", "DELIVERED"].includes(item?.deliveryStatus)).length;
      await loadBills();
      setMessage(`${queued.notifications} SMS notification(s) queued${processed ? `; ${delivered} processed successfully` : ""}.`);
    });
  }

  const actionButton = (label: string, busyKey: string, disabled: boolean, onClick: () => void, tone: "blue" | "green" | "slate" | "orange" = "blue") => (
    <Button className="flex w-full items-center justify-center" tone={tone} disabled={disabled || Boolean(busy)} onClick={onClick}>
      {busy === busyKey ? <span className="inline-flex items-center"><span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />Working…</span> : label}
    </Button>
  );
  const meterStepDone = selectedReadingCycle?.status === "CLOSED" && readingsReadyForBilling;
  const billsStepDone = selectedBills.length > 0 && selectedBills.every((bill) => ["APPROVED", "POSTED", "PARTIALLY_PAID", "PAID"].includes(bill.status));
  const postStepDone = selectedBills.length > 0 && selectedBills.every((bill) => ["POSTED", "PARTIALLY_PAID", "PAID"].includes(bill.status)) && notifiableBillIds.length === 0;
  const currentWorkflowStep = !meterStepDone ? 1 : !billsStepDone ? 2 : 3;
  const workflowStep = (number: number, title: string, done: boolean, content: ReactNode, last = false) => {
    const current = currentWorkflowStep === number && !done;
    return <div className={`relative pl-10 ${last ? "" : "pb-5"}`}>
      {!last && <div className={`absolute left-[15px] top-8 h-[calc(100%-1rem)] w-0.5 ${done ? "bg-emerald-300" : "bg-slate-200"}`} />}
      <div className={`absolute left-0 top-0 grid h-8 w-8 place-items-center rounded-full border-2 text-xs font-extrabold ${done ? "border-emerald-500 bg-emerald-500 text-white" : current ? "border-aqua-600 bg-white text-aqua-700 ring-4 ring-aqua-50" : "border-slate-300 bg-white text-slate-400"}`}>{done ? <svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><path d="m5 10 3 3 7-7" /></svg> : number}</div>
      <div className="mb-2 flex items-center justify-between gap-2"><div className={`text-xs font-bold uppercase tracking-wide ${current ? "text-aqua-700" : done ? "text-emerald-700" : "text-slate-400"}`}>{title}</div>{current && <span className="rounded-full bg-aqua-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-aqua-700">Current</span>}{done && <span className="text-[10px] font-bold uppercase tracking-wide text-emerald-600">Complete</span>}</div>
      <div className="space-y-2">{content}</div>
    </div>;
  };

  return (
    <Page title="Individual billing workspace" subtitle="Capture readings, prepare selected bills, post and notify customers from one screen" className="[&_.page-screen-header]:mb-3">
      {error && <Notice>{error}</Notice>}{message && <Notice tone="green">{message}</Notice>}
      {selectedReadingCycle?.status === "OPEN" && earlierCyclesAwaitingBilling.length > 0 && <div className="mb-3 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700"><svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M10 6v4m0 3h.01" /><circle cx="10" cy="10" r="8" /></svg></div>
        <div><div className="font-bold">Earlier closed cycle{earlierCyclesAwaitingBilling.length === 1 ? "" : "s"} awaiting billing</div><div className="mt-0.5">{earlierCyclesAwaitingBilling.map((cycle) => cycle.cycleCode).join(", ")} can remain open operationally while readings are captured here, but this cycle's bills cannot be posted until the same customers' older readings are billed.</div></div>
      </div>}
      <section className="mb-4 rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="grid gap-3 p-4 lg:grid-cols-[minmax(280px,1.3fr)_minmax(220px,1fr)_minmax(220px,1fr)_auto]">
          <Field label="Accounts / customers" required><CheckboxMultiSelect className={INPUT} loading={loading} maxSelected={500} options={accountOptions} emptyMessage="No matching active or suspended accounts" placeholder={loading ? "Loading active and suspended accounts…" : "Select one or more accounts"} value={selectedAccountIds} onChange={setSelectedAccountIds} /></Field>
          <Field label="Reading cycle" required><SearchableSelect className={INPUT} value={readingCycleId} onChange={(event) => { const value = event.target.value; setReadingCycleId(value); const readingCycle = readingCycles.find((cycle) => String(cycle.readingCycleId) === value); const linked = readingCycle?.billingCycleId ? billingCycles.find((cycle) => String(cycle.billingCycleId) === String(readingCycle.billingCycleId)) : billingCycles.find((cycle) => cycle.readingCycles?.some((item: Row) => String(item.readingCycleId) === value)); setBillingCycleId(linked ? String(linked.billingCycleId) : ""); }}><option value="">Select reading cycle</option>{readingCycles.filter((cycle) => !["CANCELLED"].includes(cycle.status)).map((cycle) => <option key={cycle.readingCycleId} value={cycle.readingCycleId}>{cycle.cycleCode} · {pretty(cycle.status)}</option>)}</SearchableSelect></Field>
          <Field label="Billing period"><SearchableSelect className={INPUT} value={billingCycleId} onChange={(event) => { const value = event.target.value; setBillingCycleId(value); const cycle = billingCycles.find((item) => String(item.billingCycleId) === value); if (cycle?.readingCycles?.[0]) setReadingCycleId(String(cycle.readingCycles[0].readingCycleId)); }}><option value="">Select or create period</option>{billingCycles.filter((cycle) => cycle.status !== "CANCELLED").map((cycle) => <option key={cycle.billingCycleId} value={cycle.billingCycleId}>{billingCycleLabel(cycle)} · {pretty(cycle.completionStatus ?? cycle.status)}</option>)}</SearchableSelect></Field>
          <div className="flex items-end">{!mixedReadingReadiness && <button type="button" onClick={() => setShowSetup((value) => !value)} className="whitespace-nowrap rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">{showSetup ? "Hide setup" : needsReadingCycle ? "Create reading cycle" : needsBillingPeriod ? "Create billing period" : "Create cycles"}</button>}</div>
        </div>
        {mixedReadingReadiness && !showSetup && <div className="border-t border-violet-200 bg-violet-50 px-4 py-3">
          <div className="flex items-start gap-3"><div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-100 text-violet-700"><svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M5 5h4v4H5zM11 11h4v4h-4zM9 7h3a2 2 0 0 1 2 2v2M11 13H8a2 2 0 0 1-2-2V9" /></svg></div><div><div className="font-bold text-violet-900">The selected accounts are at different billing stages</div><div className="mt-0.5 text-sm text-violet-800">{approvedReadingAccountIds.length} account(s) have approved readings and are ready for a billing period. {uncapturedReadingAccountIds.length} account(s) have no reading in this closed cycle and need a new open reading cycle.</div></div></div>
          <div className="mt-3 flex flex-wrap gap-2 pl-11">
            <button type="button" onClick={() => { setSelectedAccountIds(approvedReadingAccountIds); setShowSetup(true); }} className="rounded-lg bg-violet-700 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-violet-800">Continue with {approvedReadingAccountIds.length} ready account(s)</button>
            <button type="button" onClick={() => { setSelectedAccountIds(uncapturedReadingAccountIds); setBillingCycleId(""); setShowSetup(true); }} className="rounded-lg border border-violet-300 bg-white px-4 py-2 text-sm font-bold text-violet-800 hover:bg-violet-100">Move {uncapturedReadingAccountIds.length} account(s) to a new cycle</button>
          </div>
        </div>}
        {needsReadingCycle && !showSetup && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-blue-200 bg-blue-50 px-4 py-3">
          <div className="flex items-start gap-3"><div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-100 text-blue-700"><svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M10 5v10M5 10h10" /><circle cx="10" cy="10" r="8" /></svg></div><div><div className="font-bold text-blue-900">Create an open reading cycle to continue</div><div className="mt-0.5 text-sm text-blue-800">This customer has no reading in {selectedReadingCycle?.cycleCode ?? "an open cycle"}. A closed cycle cannot accept new readings.</div></div></div>
          <button type="button" onClick={() => setShowSetup(true)} className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-blue-800">Create reading cycle</button>
        </div>}
        {needsBillingPeriod && !showSetup && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-amber-200 bg-amber-50 px-4 py-3">
          <div className="flex items-start gap-3"><div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700"><svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M10 6v4m0 3h.01" /><circle cx="10" cy="10" r="8" /></svg></div><div><div className="font-bold text-amber-900">Create a billing period to continue</div><div className="mt-0.5 text-sm text-amber-800">The readings in {selectedReadingCycle?.cycleCode} are approved and closed. Link a billing period before previewing or generating bills.</div></div></div>
          <button type="button" onClick={() => setShowSetup(true)} className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-amber-700">Create billing period</button>
        </div>}
        {showSetup && <div className={`grid gap-4 border-t border-slate-100 bg-slate-50/60 p-4 ${needsBillingPeriod || needsReadingCycle ? "" : "xl:grid-cols-2"}`}>
          {!needsBillingPeriod && <div><div className="mb-3 flex items-center justify-between"><div><h3 className="font-bold text-slate-900">New reading cycle</h3><p className="text-xs text-slate-500">Create it open so readings can be captured</p></div><Badge value={readingForm.status} /></div><div className="grid gap-3 sm:grid-cols-2"><Field label="Period group" required><SearchableSelect className={INPUT} value={readingForm.billingPeriodGroupId ?? ""} onChange={(e) => { const billingPeriodGroupId = e.target.value; setReadingForm({ ...readingForm, billingPeriodGroupId }); setBillingForm({ ...billingForm, billingPeriodGroupId }); }}><option value="">Select period group</option>{periodGroups.map((group) => <option key={group.billingPeriodGroupId} value={group.billingPeriodGroupId}>{group.groupCode} — {group.groupName}</option>)}</SearchableSelect></Field><Field label="Cycle code"><div className={`${INPUT} cursor-default bg-slate-50 font-mono font-semibold`}>{readingForm.cycleCode || "Select a period group"}</div><span className="mt-1 block text-[11px] text-slate-400">Generated and incremented automatically.</span></Field><Field label="Cycle name"><div className={`${INPUT} cursor-default bg-slate-50`}>{readingForm.cycleName || "Select a period group"}</div></Field><Field label="Start date" required><DateInput className={INPUT} value={readingForm.startDate} onChange={(e) => setReadingForm({ ...readingForm, startDate: e.target.value })} /></Field><Field label="End date" required><DateInput className={INPUT} value={readingForm.endDate} onChange={(e) => setReadingForm({ ...readingForm, endDate: e.target.value })} /></Field></div>{!periodGroups.length && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Create a period group from Meter Readings → Reading Cycles first.</p>}<div className="mt-3">{actionButton("Create and select reading cycle", "creating-reading-cycle", !canManageReadingCycles || !readingForm.billingPeriodGroupId || !readingForm.cycleCode || !readingForm.cycleName, createReadingCycle, "slate")}</div></div>}
          {!needsReadingCycle && <div>
            <div className="mb-3 flex items-center justify-between"><div><h3 className="font-bold text-slate-900">New billing period</h3><p className="text-xs text-slate-500">Links to the selected closed reading cycle</p></div><Badge value={billingForm.status} /></div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Period code"><div className={`${INPUT} cursor-default bg-slate-50 font-mono font-semibold`}>{billingForm.cycleCode || "Select a period group"}</div><span className="mt-1 block text-[11px] text-slate-400">Generated and incremented automatically.</span></Field>
              <Field label="Period name"><div className={`${INPUT} cursor-default bg-slate-50`}>{billingForm.cycleName || "Select a period group"}</div></Field>
              <Field label="Period start" required><DateInput className={INPUT} value={billingForm.periodStart} onChange={(e) => setBillingForm({ ...billingForm, periodStart: e.target.value })} /></Field>
              <Field label="Period end" required><DateInput min={billingForm.periodStart} className={INPUT} value={billingForm.periodEnd} onChange={(e) => setBillingForm({ ...billingForm, periodEnd: e.target.value })} /></Field>
              <Field label="Due date" required><DateInput min={billingForm.periodEnd} className={INPUT} value={billingForm.dueDate} onChange={(e) => setBillingForm({ ...billingForm, dueDate: e.target.value })} /></Field>
              <Field label="Penalty date"><DateInput min={billingForm.dueDate} className={INPUT} value={billingForm.penaltyDate} onChange={(e) => setBillingForm({ ...billingForm, penaltyDate: e.target.value })} /></Field>
            </div>
            <p className="mt-2 text-xs text-slate-500">The due date must be on or after the period end. Penalties begin on the optional penalty date, which cannot be before the due date.</p>
            <div className="mt-3">{actionButton("Create and link billing period", "creating-billing-period", !canManageBillingPeriods || selectedReadingCycle?.status !== "CLOSED" || Boolean(selectedReadingCycle?.billingCycleId) || !billingForm.periodStart || !billingForm.periodEnd || !billingForm.dueDate || billingForm.periodEnd < billingForm.periodStart || billingForm.dueDate < billingForm.periodEnd || Boolean(billingForm.penaltyDate && billingForm.penaltyDate < billingForm.dueDate), createBillingPeriod, "slate")}</div>
          </div>}
        </div>}
      </section>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_330px]">
        <section className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3"><div><div className="flex items-center gap-2"><h2 className="font-bold text-slate-900">Meter readings and bill preview</h2><span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">{selectedAccountIds.length}</span></div><p className="text-xs text-slate-500">Previous readings are pulled automatically from active meters</p></div><div className="flex gap-3 text-xs text-slate-500"><span>{approvedReadingCount} approved</span><span>{selectedBills.length} bills</span></div></div>
          {loadingMeters ? <Spinner /> : <div className="overflow-x-auto"><table className="w-full min-w-[900px]"><thead><tr><th className={TH}>Account / Customer</th><th className={TH}>Meter</th><th className={TH}>Previous</th><th className={TH}>Current reading</th><th className={TH}>Usage</th><th className={TH}>Reading</th><th className={TH}>Bill / Amount</th></tr></thead><tbody>
            {worklist.map((row) => {
              const previous = previousReading(row);
              const rawCurrent = readingValues[String(row.meterId)] ?? "";
              const current = Number(rawCurrent);
              const invalid = rawCurrent !== "" && (!Number.isFinite(current) || current < previous);
              const usage = !invalid && rawCurrent !== "" ? current - previous : null;
              const billPreview = previewByAccount.get(String(row.accountId)) as Row | undefined;
              const bill = selectedBills.find((item) => String(item.accountId) === String(row.accountId));
              return <tr key={row.assignmentId} className={`border-t ${invalid ? "border-red-200 bg-red-50/40" : "border-slate-100"}`}>
                <td className={TD}><div className="font-semibold text-slate-800">{row.account.accountNumber}</div><div className="text-xs text-slate-400">{row.customerName}</div><div className="mt-1"><Badge value={row.account.accountStatus} /></div></td>
                <td className={TD}><div className="font-medium">{row.meter.meterNumber}</div><div className="text-xs text-slate-400">{pretty(row.meter.technology)}</div>{row.eligibilityWarning && <div className="mt-1 text-xs font-bold text-amber-700">{row.eligibilityWarning}</div>}</td>
                <td className={`${TD} font-semibold text-slate-700`}>{previous.toLocaleString()}</td>
                <td className={TD}>
                  <input type="number" min={previous} step="0.001" disabled={Boolean(row.cycleReading) || selectedReadingCycle?.status !== "OPEN"} aria-invalid={invalid} className={`${INPUT} w-40 py-2 ${invalid ? "border-red-400 bg-red-50 text-red-700 focus:border-red-500 focus:ring-red-100" : ""}`} value={rawCurrent} onChange={(e) => setReadingValues({ ...readingValues, [String(row.meterId)]: e.target.value })} placeholder={`Minimum ${previous}`} />
                  {invalid && <div className="mt-1 text-xs font-semibold text-red-600">Must be {previous.toLocaleString()} or higher</div>}
                </td>
                <td className={`${TD} font-bold ${invalid ? "text-red-600" : "text-slate-800"}`}>{invalid ? "Invalid" : usage == null ? "—" : usage.toLocaleString()}</td>
                <td className={TD}>{row.cycleReading ? <Badge value={row.cycleReading.approvalStatus} /> : <span className="text-xs text-slate-400">Not captured</span>}</td>
                <td className={TD}>{loadingBills && billingCycleId ? <div className="space-y-2" aria-label="Loading bill amount"><div className="h-4 w-24 animate-pulse rounded bg-slate-200" /><div className="h-5 w-16 animate-pulse rounded-full bg-slate-100" /></div> : bill ? <><div className="font-bold text-slate-800">{money(bill.totalAmountDue)}</div><Badge value={bill.status} /></> : billPreview ? <><div className="font-bold text-slate-800">{money(billPreview.totalAmountDue)}</div><span className={`text-xs font-semibold ${billPreview.eligible ? "text-emerald-600" : "text-red-600"}`}>{pretty(billPreview.issue)}</span></> : <span className="text-xs text-slate-400">Not prepared</span>}</td>
              </tr>;
            })}
            {missingMeterAccounts.map((account) => <tr key={`missing-${account.accountId}`} className="border-t border-slate-100 bg-red-50/30"><td className={TD}><div className="font-semibold text-slate-800">{account.accountNumber}</div><div className="text-xs text-slate-400">{accountCustomerName(account)}</div><div className="mt-1"><Badge value={account.accountStatus} /></div></td><td colSpan={6} className={`${TD} text-red-600`}>No readable current customer meter assignment was found.</td></tr>)}
            {!selectedAccountIds.length && <tr><td colSpan={7} className="px-6 py-12 text-center text-slate-400">Select one or more customer accounts to begin.</td></tr>}
          </tbody></table></div>}
        </section>

        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm xl:sticky xl:top-4">
          <div className="border-b border-slate-100 px-4 py-3"><h2 className="font-bold text-slate-900">Workflow actions</h2><p className="text-xs text-slate-500">Complete each available step in order</p></div>
          <div className="p-4">
            <div className="mb-5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs"><div className="flex justify-between"><span className="text-slate-500">Reading cycle</span><Badge value={selectedReadingCycle?.status} /></div><div className="mt-2 flex justify-between"><span className="text-slate-500">Billing period</span><Badge value={selectedBillingCycle?.completionStatus ?? selectedBillingCycle?.status} /></div></div>
            {workflowStep(1, "Meter readings", meterStepDone, <>
              {actionButton("Save current readings", "saving-readings", !canCapture || selectedReadingCycle?.status !== "OPEN" || invalidReadingRows.length > 0 || !worklist.some((row) => !row.cycleReading && readingValues[String(row.meterId)] !== ""), saveReadings)}
              {actionButton(`Approve ${pendingReadingIds.length} reading(s)`, "approving-readings", !canApproveReadings || !pendingReadingIds.length, approveReadings, "green")}
              {actionButton("Close reading cycle", "closing-reading-cycle", !canApproveReadings || selectedReadingCycle?.status !== "OPEN" || !worklist.length || pendingReadingIds.length > 0 || approvedReadingCount < worklist.length, closeReadingCycle, "slate")}
            </>)}
            {workflowStep(2, "Prepare bills", billsStepDone, <>
              {needsBillingPeriod && <Button className="flex w-full items-center justify-center" onClick={() => setShowSetup(true)}>Create billing period</Button>}
              {actionButton("Preview selected bills", "previewing", !billingCycleId || selectedReadingCycle?.status !== "CLOSED" || !selectedAccountIds.length, previewSelectedBills, "slate")}
              {actionButton(`Generate ${preview?.summary?.eligible ?? 0} eligible bill(s)`, "generating", !canGenerate || !preview?.summary?.eligible, generateSelectedBills)}
              {actionButton(`Approve ${pendingBillIds.length} bill(s)`, "approving-bills", !canApproveBills || !pendingBillIds.length, approveBills, "green")}
            </>)}
            {workflowStep(3, "Post and notify", postStepDone, <>
              {actionButton(`Post ${approvedBillIds.length} approved bill(s)`, "posting-bills", !canPost || !approvedBillIds.length, postBills, "orange")}
              {actionButton(smsActionLabel, "sending-sms", !canNotify || !notifiableBillIds.length || selectedReadingCycle?.status !== "CLOSED", sendSms, "green")}
            </>, true)}
            <p className="text-xs leading-5 text-slate-400">Permissions and maker-checker rules still apply. A non-admin generator cannot approve their own bills.</p>
          </div>
        </section>
      </div>
    </Page>
  );
}

export function BillingPeriods() {
  const [searchParams] = useSearchParams();
  const registerOnly = searchParams.get("view") === "register";
  const selectedGroupId = searchParams.get("billingPeriodGroupId") ?? "";
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const due = new Date(now.getFullYear(), now.getMonth() + 1, 10);
  const penalty = new Date(now.getFullYear(), now.getMonth() + 1, 15);
  const iso = (value: Date) =>
    `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  const todayIso = iso(now);
  const currentGroupResolvedRef = useRef(false);
  const [cycles, setCycles] = useState<Row[]>([]);
  const [readingCycles, setReadingCycles] = useState<Row[]>([]);
  const [periodGroups, setPeriodGroups] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [savingGroup, setSavingGroup] = useState(false);
  const groupStart = new Date(start.getFullYear(), start.getMonth(), 1);
  const groupEnd = new Date(start.getFullYear(), start.getMonth() + 1, 0);
  const [groupForm, setGroupForm] = useState<Row>({
    groupCode: `BPG-${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}`,
    groupName: start.toLocaleString(undefined, { month: "long", year: "numeric" }),
    periodStart: iso(groupStart),
    periodEnd: iso(groupEnd),
  });
  const [form, setForm] = useState<Row>({
    billingPeriodGroupId: "",
    cycleCode: `BC-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`,
    cycleName: now.toLocaleString(undefined, {
      month: "long",
      year: "numeric",
    }),
    readingCycleId: "",
    periodStart: iso(start),
    periodEnd: iso(end),
    dueDate: iso(due),
    penaltyDate: iso(penalty),
    frequency: "MONTHLY",
    status: "OPEN",
    defaultNotification: "SMS_APP",
    remarks: "",
  });
  const load = () =>
    Promise.all([api.listBillingCycles(), api.listReadingCycles(), api.listBillingPeriodGroups()]).then(
      ([b, r, groups]) => {
        setCycles(b);
        setReadingCycles(r);
        setPeriodGroups(groups);
        setError("");
      },
    );
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (form.billingPeriodGroupId || !form.periodStart || !form.periodEnd || !periodGroups.length) return;
    const dateMatchingGroup = periodGroups.find((group) => {
      const groupStart = String(group.periodStart).slice(0, 10);
      const groupEnd = String(group.periodEnd).slice(0, 10);
      return form.periodStart >= groupStart && form.periodEnd <= groupEnd;
    });
    const currentGroup = !currentGroupResolvedRef.current
      ? periodGroups.find((group) => {
          const groupStart = String(group.periodStart).slice(0, 10);
          const groupEnd = String(group.periodEnd).slice(0, 10);
          return todayIso >= groupStart && todayIso <= groupEnd;
        })
      : undefined;
    currentGroupResolvedRef.current = true;
    const matchingGroup = currentGroup ?? dateMatchingGroup;
    if (!matchingGroup) return;
    setForm((current: Row) => {
      const groupStart = String(matchingGroup.periodStart).slice(0, 10);
      const groupEnd = String(matchingGroup.periodEnd).slice(0, 10);
      const nextEnd = currentGroup ? groupEnd : current.periodEnd;
      const nextDue = String(current.dueDate) < nextEnd ? nextEnd : String(current.dueDate);
      return {
        ...current,
        billingPeriodGroupId: String(matchingGroup.billingPeriodGroupId),
        ...(currentGroup ? { periodStart: groupStart, periodEnd: groupEnd } : {}),
        dueDate: nextDue,
        penaltyDate: current.penaltyDate && String(current.penaltyDate) >= nextDue ? current.penaltyDate : nextDue,
      };
    });
  }, [periodGroups, form.billingPeriodGroupId, form.periodStart, form.periodEnd, todayIso]);
  const selectedPeriodGroup = periodGroups.find(
    (group) => String(group.billingPeriodGroupId) === String(form.billingPeriodGroupId),
  );
  const selectedGroupStart = selectedPeriodGroup
    ? String(selectedPeriodGroup.periodStart).slice(0, 10)
    : undefined;
  const selectedGroupEnd = selectedPeriodGroup
    ? String(selectedPeriodGroup.periodEnd).slice(0, 10)
    : undefined;
  const automaticPeriodIdentity = useMemo(
    () => nextCycleIdentity("billing", selectedPeriodGroup, cycles),
    [selectedPeriodGroup, cycles],
  );
  useEffect(() => {
    if (!selectedPeriodGroup) return;
    setForm((current: Row) => current.cycleCode === automaticPeriodIdentity.code && current.cycleName === automaticPeriodIdentity.name
      ? current
      : { ...current, cycleCode: automaticPeriodIdentity.code, cycleName: automaticPeriodIdentity.name });
  }, [selectedPeriodGroup, automaticPeriodIdentity.code, automaticPeriodIdentity.name]);
  function selectBillingPeriodGroup(billingPeriodGroupId: string) {
    const group = periodGroups.find(
      (item) => String(item.billingPeriodGroupId) === billingPeriodGroupId,
    );
    setForm((current: Row) => {
      if (!group) return { ...current, billingPeriodGroupId };
      const groupStart = String(group.periodStart).slice(0, 10);
      const groupEnd = String(group.periodEnd).slice(0, 10);
      const dueDate = String(current.dueDate) < groupEnd ? groupEnd : String(current.dueDate);
      const selectedCycle = readingCycles.find(
        (cycle) => String(cycle.readingCycleId) === String(current.readingCycleId),
      );
      return {
        ...current,
        billingPeriodGroupId,
        periodStart: groupStart,
        periodEnd: groupEnd,
        dueDate,
        penaltyDate: current.penaltyDate && String(current.penaltyDate) >= dueDate ? current.penaltyDate : dueDate,
        readingCycleId: selectedCycle && String(selectedCycle.billingPeriodGroupId) !== billingPeriodGroupId
          ? ""
          : current.readingCycleId,
      };
    });
  }
  function updateBillingPeriodDate(field: "periodStart" | "periodEnd", value: string) {
    setForm((current: Row) => {
      const matchingGroup = periodGroups.find((group) => {
        const groupStart = String(group.periodStart).slice(0, 10);
        const groupEnd = String(group.periodEnd).slice(0, 10);
        return value >= groupStart && value <= groupEnd;
      });
      if (!matchingGroup) return { ...current, [field]: value, billingPeriodGroupId: "", readingCycleId: "" };
      const groupStart = String(matchingGroup.periodStart).slice(0, 10);
      const groupEnd = String(matchingGroup.periodEnd).slice(0, 10);
      const billingPeriodGroupId = String(matchingGroup.billingPeriodGroupId);
      const next: Row = { ...current, [field]: value, billingPeriodGroupId };
      if (field === "periodStart" && (String(next.periodEnd) < value || String(next.periodEnd) > groupEnd)) next.periodEnd = groupEnd;
      if (field === "periodEnd" && (String(next.periodStart) > value || String(next.periodStart) < groupStart)) next.periodStart = groupStart;
      if (String(next.dueDate) < String(next.periodEnd)) next.dueDate = next.periodEnd;
      if (next.penaltyDate && String(next.penaltyDate) < String(next.dueDate)) next.penaltyDate = next.dueDate;
      const selectedCycle = readingCycles.find(
        (cycle) => String(cycle.readingCycleId) === String(next.readingCycleId),
      );
      if (selectedCycle && String(selectedCycle.billingPeriodGroupId) !== billingPeriodGroupId) next.readingCycleId = "";
      return next;
    });
  }
  const activeRegisterGroupId = selectedGroupId || String(form.billingPeriodGroupId || "");
  const registerPeriodGroup = periodGroups.find(
    (group) => String(group.billingPeriodGroupId) === activeRegisterGroupId,
  );
  const visibleCycles = useMemo(
    () => activeRegisterGroupId
      ? cycles.filter((cycle) => String(cycle.billingPeriodGroupId) === activeRegisterGroupId)
      : periodGroups.length
        ? []
        : cycles,
    [cycles, activeRegisterGroupId, periodGroups.length],
  );
  const registerRows = useMemo(() => {
    const rows: Row[] = [];
    const replacementGroups = new Map<string, Row[]>();
    for (const cycle of visibleCycles) {
      if (cycle.cycleType !== "METER_REPLACEMENT") {
        rows.push({ ...cycle, registerKey: `cycle-${cycle.billingCycleId}` });
        continue;
      }
      const key = String(cycle.billingPeriodGroupId ?? `due-${String(cycle.dueDate).slice(0, 7)}`);
      replacementGroups.set(key, [...(replacementGroups.get(key) ?? []), cycle]);
    }
    for (const [key, members] of replacementGroups) {
      const starts = members.map((cycle) => String(cycle.periodStart)).sort();
      const ends = members.map((cycle) => String(cycle.periodEnd)).sort();
      const dueDates = [...new Set(members.map((cycle) => String(cycle.dueDate)))].sort();
      const statuses = [...new Set(members.map((cycle) => String(cycle.completionStatus ?? cycle.status)))];
      const activeStatuses = statuses.filter((value) => !["EMPTY", "CANCELLED"].includes(value));
      const postedMembers = activeStatuses.filter((value) => value === "POSTED").length;
      const statusPriority = ["RETURNED", "PENDING_APPROVAL", "PROCESSING", "OPEN", "DRAFT", "APPROVED", "REJECTED"];
      const combinedStatus = statuses.includes("PARTIALLY_POSTED") || (postedMembers > 0 && postedMembers < activeStatuses.length)
        ? "PARTIALLY_POSTED"
        : activeStatuses.length > 0 && postedMembers === activeStatuses.length
          ? "POSTED"
          : statusPriority.find((value) => activeStatuses.includes(value)) ?? (statuses.every((value) => value === "EMPTY") ? "EMPTY" : "CANCELLED");
      const dueLabel = new Date(dueDates[dueDates.length - 1]).toLocaleString(undefined, { month: "long", year: "numeric" });
      rows.push({
        registerKey: `replacement-${key}`,
        billingPeriodGroupId: members[0].billingPeriodGroupId,
        cycleName: `Meter replacements · ${dueLabel}`,
        cycleCode: `${members.length} replacement period${members.length === 1 ? "" : "s"}`,
        cycleType: "METER_REPLACEMENT_GROUP",
        periodStart: starts[0],
        periodEnd: ends[ends.length - 1],
        dueDate: dueDates[dueDates.length - 1],
        status: combinedStatus,
        readingCycles: members.flatMap((cycle) => cycle.readingCycles ?? []),
        _count: { bills: members.reduce((sum, cycle) => sum + Number(cycle._count?.bills ?? 0), 0) },
        totals: { amount: members.reduce((sum, cycle) => sum + Number(cycle.totals?.amount ?? 0), 0) },
      });
    }
    return rows.sort((left, right) => String(right.periodStart).localeCompare(String(left.periodStart)));
  }, [visibleCycles]);
  const registerTotals = useMemo(() => ({
    periods: visibleCycles.length,
    displayedRows: registerRows.length,
    readingCycles: visibleCycles.reduce((sum, cycle) => sum + Number(cycle.readingCycles?.length ?? 0), 0),
    bills: visibleCycles.reduce((sum, cycle) => sum + Number(cycle._count?.bills ?? 0), 0),
    amount: visibleCycles.reduce((sum, cycle) => sum + Number(cycle.totals?.amount ?? 0), 0),
    statuses: visibleCycles.reduce((counts: Record<string, number>, cycle) => {
      const value = String(cycle.completionStatus ?? cycle.status);
      counts[value] = (counts[value] ?? 0) + 1;
      return counts;
    }, {}),
  }), [visibleCycles, registerRows.length]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      await api.createBillingCycle(form);
      setMessage("Billing period created and linked to the reading cycle.");
      await load();
      setForm({
        ...form,
        readingCycleId: "",
        remarks: "",
      });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }
  async function createGroup(e: FormEvent) {
    e.preventDefault();
    setSavingGroup(true);
    setError("");
    try {
      const created = await api.createBillingPeriodGroup(groupForm);
      const groups = await api.listBillingPeriodGroups();
      setPeriodGroups(groups);
      setForm((current: Row) => ({ ...current, billingPeriodGroupId: String(created.billingPeriodGroupId) }));
      setGroupModalOpen(false);
      setMessage(`Billing period group ${created.groupName} created and selected.`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSavingGroup(false);
    }
  }
  function openGroupModal() {
    const periodStart = new Date(`${form.periodStart}T00:00:00`);
    const base = Number.isNaN(periodStart.getTime()) ? new Date() : periodStart;
    const firstDay = new Date(base.getFullYear(), base.getMonth(), 1);
    const lastDay = new Date(base.getFullYear(), base.getMonth() + 1, 0);
    setGroupForm({
      groupCode: `BPG-${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, "0")}`,
      groupName: base.toLocaleString(undefined, { month: "long", year: "numeric" }),
      periodStart: iso(firstDay),
      periodEnd: iso(lastDay),
    });
    setGroupModalOpen(true);
  }
  async function status(cycle: Row, next: string) {
    const reason = window.prompt(
      `Reason for changing ${cycle.cycleCode} to ${next.toLowerCase()}:`,
    );
    if (!reason) return;
    try {
      await api.updateBillingCycleStatus(
        String(cycle.billingCycleId),
        next,
        reason,
      );
      await load();
    } catch (e: any) {
      setError(e.message);
    }
  }
  return (
    <Page
      title="Billing periods"
      subtitle={registerOnly ? "Review billing periods and their consolidated totals" : "Create, link and control billing periods"}
      actions={registerOnly
        ? <LinkButton to="/billing/periods" tone="slate">Manage billing periods</LinkButton>
        : <><LinkButton to="/period-groups" tone="slate">Manage period groups</LinkButton><LinkButton to="/billing/generate">Generate bills</LinkButton></>}
    >
      {error && <Notice>{error}</Notice>}
      {message && <Notice tone="green">{message}</Notice>}
      <div className={registerOnly ? "grid gap-5" : "grid gap-5 xl:grid-cols-[430px_1fr] xl:items-start"}>
        {!registerOnly && <Card
          title="Create billing period"
          className="shadow-md shadow-slate-200/50 xl:sticky xl:top-24"
        >
          <form onSubmit={submit} className="space-y-4">
            <Field label="Billing period group" required>
              <div className="flex gap-2">
                <SearchableSelect
                  required
                  className={INPUT}
                  value={form.billingPeriodGroupId}
                  onChange={(e) => selectBillingPeriodGroup(e.target.value)}
                >
                  <option value="">Select billing period group</option>
                  {periodGroups.map((group) => (
                    <option key={group.billingPeriodGroupId} value={group.billingPeriodGroupId}>
                      {group.groupName} · {group.groupCode}
                      {todayIso >= String(group.periodStart).slice(0, 10) && todayIso <= String(group.periodEnd).slice(0, 10) ? " — Current" : ""}
                    </option>
                  ))}
                </SearchableSelect>
                <Link
                  to="/period-groups"
                  className="shrink-0 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-bold text-slate-700 transition hover:border-sky-300 hover:bg-sky-50 hover:text-sky-800"
                >
                  Manage groups
                </Link>
              </div>
              <span className="mt-1 block text-[11px] text-slate-400">
                Automatically selected from today and the billing period dates. The group controls the allowed date range.
              </span>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Period code">
                <div className={`${INPUT} cursor-default bg-slate-50 font-mono font-semibold text-slate-700`}>
                  {form.cycleCode || "Select a billing period group"}
                </div>
                <span className="mt-1 block text-[11px] text-slate-400">Generated automatically and incremented for additional periods.</span>
              </Field>
              <Field label="Frequency">
                <SearchableSelect
                  className={INPUT}
                  value={form.frequency}
                  onChange={(e) =>
                    setForm({ ...form, frequency: e.target.value })
                  }
                >
                  <option>MONTHLY</option>
                  <option>WEEKLY</option>
                  <option>CUSTOM</option>
                </SearchableSelect>
              </Field>
            </div>
            <Field label="Period name">
              <div className={`${INPUT} cursor-default bg-slate-50 text-slate-700`}>
                {form.cycleName || "Select a billing period group"}
              </div>
            </Field>
            <Field label="Closed reading cycle" required>
              <SearchableSelect
                required
                className={INPUT}
                value={form.readingCycleId}
                onChange={(e) =>
                  setForm({ ...form, readingCycleId: e.target.value })
                }
              >
                <option value="">Select closed cycle</option>
                {readingCycles
                  .filter((r) =>
                    r.status === "CLOSED" &&
                    !r.billingCycleId &&
                    (!form.billingPeriodGroupId || String(r.billingPeriodGroupId) === String(form.billingPeriodGroupId)),
                  )
                  .map((r) => (
                    <option key={r.readingCycleId} value={r.readingCycleId}>
                      {r.cycleName} · {r.cycleCode}
                    </option>
                  ))}
              </SearchableSelect>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Start date" required>
                <DateInput
                  required
                  className={INPUT}
                  value={form.periodStart}
                  min={selectedGroupStart}
                  max={selectedGroupEnd && form.periodEnd
                    ? (form.periodEnd < selectedGroupEnd ? form.periodEnd : selectedGroupEnd)
                    : selectedGroupEnd}
                  onChange={(e) => updateBillingPeriodDate("periodStart", e.target.value)}
                />
              </Field>
              <Field label="End date" required>
                <DateInput
                  required
                  className={INPUT}
                  value={form.periodEnd}
                  min={selectedGroupStart && form.periodStart
                    ? (form.periodStart > selectedGroupStart ? form.periodStart : selectedGroupStart)
                    : selectedGroupStart}
                  max={selectedGroupEnd}
                  onChange={(e) => updateBillingPeriodDate("periodEnd", e.target.value)}
                />
              </Field>
              <Field label="Due date" required>
                <DateInput
                  required
                  className={INPUT}
                  value={form.dueDate}
                  min={form.periodEnd}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      dueDate: e.target.value,
                      penaltyDate: form.penaltyDate && form.penaltyDate >= e.target.value ? form.penaltyDate : e.target.value,
                    })
                  }
                />
              </Field>
              <Field label="Penalty date">
                <DateInput
                  className={INPUT}
                  value={form.penaltyDate}
                  min={form.dueDate}
                  onChange={(e) =>
                    setForm({ ...form, penaltyDate: e.target.value })
                  }
                />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Initial status">
                <SearchableSelect
                  className={INPUT}
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value })}
                >
                  <option value="DRAFT">Draft</option>
                  <option value="OPEN">Open</option>
                </SearchableSelect>
              </Field>
              <Field label="Notifications">
                <SearchableSelect
                  className={INPUT}
                  value={form.defaultNotification}
                  onChange={(e) =>
                    setForm({ ...form, defaultNotification: e.target.value })
                  }
                >
                  <option value="SMS_APP">SMS + App</option>
                  <option value="SMS">SMS</option>
                  <option value="APP">App</option>
                  <option value="EMAIL">Email</option>
                </SearchableSelect>
              </Field>
            </div>
            <Field label="Remarks">
              <textarea
                rows={2}
                className={INPUT}
                value={form.remarks}
                onChange={(e) => setForm({ ...form, remarks: e.target.value })}
              />
            </Field>
            <Button
              disabled={saving || !form.billingPeriodGroupId || !form.readingCycleId}
              className="w-full bg-emerald-600 py-3 hover:bg-emerald-700"
            >
              {saving ? "Creating…" : "Create period"}
            </Button>
          </form>
        </Card>}
        <Card
          title={`Billing period register${registerPeriodGroup ? ` · ${registerPeriodGroup.groupName}` : ""}`}
          className="min-w-0 shadow-md shadow-slate-200/50"
        >
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[760px]">
              <thead>
                <tr className="bg-slate-50/90">
                  <th className={TH}>Period</th>
                  <th className={TH}>Dates</th>
                  <th className={TH}>Reading cycle</th>
                  <th className={TH}>Bills</th>
                  <th className={TH}>Amount</th>
                  <th className={TH}>Status</th>
                  <th className={TH}>Action</th>
                </tr>
              </thead>
              <tbody>
                {registerRows.map((c) => (
                  <tr
                    key={c.registerKey}
                    className="border-t border-slate-100 transition hover:bg-emerald-50/30"
                  >
                    <td className={TD}>
                      <div className="flex items-center gap-3">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-100">
                          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4"><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16" /></svg>
                        </span>
                        <strong className="text-slate-800">{c.cycleType === "METER_REPLACEMENT_GROUP" ? `${c.cycleName} · ${c.cycleCode}` : billingCycleLabel(c)}</strong>
                      </div>
                    </td>
                    <td className={TD}>
                      {date(c.periodStart)} – {date(c.periodEnd)}
                      <div className="text-xs">Due {date(c.dueDate)}</div>
                    </td>
                    <td className={TD}>
                      {c.cycleType === "METER_REPLACEMENT_GROUP"
                        ? <Link className="font-semibold text-sky-700 hover:text-sky-900 hover:underline" to={`/billing/period-records?billingPeriodGroupId=${c.billingPeriodGroupId}&billingCategory=MR`}>
                            {c.readingCycles?.length ?? 0} replacement reading cycles
                          </Link>
                        : c.readingCycles?.[0]?.cycleCode ?? "—"}
                    </td>
                    <td className={TD}>
                      <Link
                        aria-label={`View ${Number(c._count?.bills ?? 0).toLocaleString()} bills for ${c.cycleName}`}
                        title="View bills"
                        className="inline-flex rounded-full bg-sky-50 px-2.5 py-1 text-xs font-bold text-sky-700 ring-1 ring-sky-100 transition hover:bg-sky-600 hover:text-white hover:ring-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:ring-offset-2"
                        to={c.cycleType === "METER_REPLACEMENT_GROUP" && c.billingPeriodGroupId
                          ? `/billing/period-records?billingPeriodGroupId=${c.billingPeriodGroupId}&billingCategory=MR`
                          : `/billing/period-records?billingCycleId=${c.billingCycleId}`}
                      >
                        {Number(c._count?.bills ?? 0).toLocaleString()}
                      </Link>
                    </td>
                    <td className={`${TD} font-bold text-slate-900`}>{money(c.totals?.amount)}</td>
                    <td className={TD}>
                      <Badge value={c.completionStatus ?? c.status} />
                    </td>
                    <td className={TD}>
                      <div className="flex flex-wrap gap-2">
                        {c.cycleType === "METER_REPLACEMENT_GROUP" && c.billingPeriodGroupId && (
                          <Link
                            className="rounded-lg bg-sky-50 px-2.5 py-1.5 text-sm font-bold text-sky-700 transition hover:bg-sky-600 hover:text-white"
                            to={`/billing/period-records?billingPeriodGroupId=${c.billingPeriodGroupId}&billingCategory=MR`}
                          >
                            View bills
                          </Link>
                        )}
                        {c.cycleType !== "METER_REPLACEMENT_GROUP" && c.status === "DRAFT" && (
                          <button
                            className="rounded-lg bg-emerald-50 px-2.5 py-1.5 text-sm font-bold text-emerald-700 transition hover:bg-emerald-600 hover:text-white"
                            onClick={() => status(c, "OPEN")}
                          >
                            Open
                          </button>
                        )}
                        {c.cycleType !== "METER_REPLACEMENT_GROUP" && c.status === "POSTED" && (
                          <button
                            className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-sm font-bold text-slate-700 transition hover:bg-slate-700 hover:text-white"
                            onClick={() => status(c, "CLOSED")}
                          >
                            Close
                          </button>
                        )}
                        {c.cycleType !== "METER_REPLACEMENT_GROUP" && ["DRAFT", "OPEN"].includes(c.status) &&
                          !c._count?.bills && (
                            <button
                              className="rounded-lg bg-red-50 px-2.5 py-1.5 text-sm font-bold text-red-600 transition hover:bg-red-600 hover:text-white"
                              onClick={() => status(c, "CANCELLED")}
                            >
                              Cancel
                            </button>
                          )}
                      </div>
                    </td>
                  </tr>
                ))}
                {!registerRows.length && (
                  <tr>
                    <td colSpan={7} className="p-14 text-center text-slate-400">
                      <div className="font-semibold text-slate-600">{registerPeriodGroup ? `No billing periods in ${registerPeriodGroup.groupName}` : "No billing periods created"}</div><div className="mt-1 text-sm">{registerPeriodGroup ? "Select another period group to view its billing periods." : "New billing periods will appear here."}</div>
                    </td>
                  </tr>
                )}
              </tbody>
              {!!registerRows.length && (
                <tfoot>
                  <tr className="border-t-2 border-slate-300 bg-slate-50/90">
                    <td className={`${TD} font-extrabold text-slate-900`}>
                      Register totals
                      <div className="mt-0.5 text-xs font-semibold text-slate-500">
                        {registerTotals.periods.toLocaleString()} periods grouped into {registerTotals.displayedRows.toLocaleString()} rows
                      </div>
                    </td>
                    <td className={TD}>All displayed periods</td>
                    <td className={`${TD} font-bold text-slate-700`}>{registerTotals.readingCycles.toLocaleString()}</td>
                    <td className={TD}>
                      <Link
                        aria-label={`View all ${registerTotals.bills.toLocaleString()} displayed bills`}
                        title="View all displayed bills"
                        className="inline-flex rounded-full bg-sky-100 px-2.5 py-1 text-xs font-extrabold text-sky-800 ring-1 ring-sky-200 transition hover:bg-sky-700 hover:text-white focus:outline-none focus:ring-2 focus:ring-sky-500 focus:ring-offset-2"
                        to={activeRegisterGroupId
                          ? `/billing/period-records?billingPeriodGroupId=${activeRegisterGroupId}`
                          : "/billing/period-records"}
                      >
                        {registerTotals.bills.toLocaleString()}
                      </Link>
                    </td>
                    <td className={`${TD} text-base font-extrabold text-slate-950`}>{money(registerTotals.amount)}</td>
                    <td className={`${TD} text-xs font-semibold text-slate-600`}>
                      {Object.entries(registerTotals.statuses).map(([value, count]) => `${count} ${pretty(value)}`).join(" · ")}
                    </td>
                    <td className={TD}>—</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </Card>
      </div>
      {groupModalOpen && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-billing-group-title"
          onMouseDown={(event) => { if (event.target === event.currentTarget && !savingGroup) setGroupModalOpen(false); }}
        >
          <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <div><h2 id="create-billing-group-title" className="text-lg font-bold text-slate-900">Create billing period group</h2><p className="mt-0.5 text-sm text-slate-500">Group related billing periods under one billing month.</p></div>
              <button type="button" disabled={savingGroup} onClick={() => setGroupModalOpen(false)} className="rounded-lg px-2 py-1 text-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Close">×</button>
            </div>
            <form onSubmit={createGroup} className="space-y-4 p-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Group code" required><input required maxLength={40} className={INPUT} value={groupForm.groupCode} onChange={(e) => setGroupForm({ ...groupForm, groupCode: e.target.value })} /></Field>
                <Field label="Group name" required><input required maxLength={150} className={INPUT} value={groupForm.groupName} onChange={(e) => setGroupForm({ ...groupForm, groupName: e.target.value })} /></Field>
                <Field label="Start date" required><DateInput required max={groupForm.periodEnd} className={INPUT} value={groupForm.periodStart} onChange={(e) => setGroupForm({ ...groupForm, periodStart: e.target.value })} /></Field>
                <Field label="End date" required><DateInput required min={groupForm.periodStart} className={INPUT} value={groupForm.periodEnd} onChange={(e) => setGroupForm({ ...groupForm, periodEnd: e.target.value })} /></Field>
              </div>
              <p className="rounded-xl bg-sky-50 px-3.5 py-3 text-sm text-sky-700">A billing period can join this group only when its start and end dates fall inside this range.</p>
              <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
                <Button type="button" tone="slate" disabled={savingGroup} onClick={() => setGroupModalOpen(false)}>Cancel</Button>
                <Button disabled={savingGroup}>{savingGroup ? "Creating…" : "Create and select"}</Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </Page>
  );
}

export function BillingPeriodGroups() {
  const now = new Date();
  const localIso = (value: Date) =>
    `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  const today = localIso(now);
  const groupFormForStart = (startDate: Date): Row => ({
    groupCode: `BPG-${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, "0")}`,
    groupName: startDate.toLocaleString(undefined, { month: "long", year: "numeric" }),
    periodStart: localIso(startDate),
    periodEnd: localIso(new Date(startDate.getFullYear(), startDate.getMonth() + 1, 0)),
  });
  const newGroupForm = (existingGroups: Row[] = []): Row => {
    const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const sortedEnds = existingGroups
      .map((group) => String(group.periodEnd).slice(0, 10))
      .filter(Boolean)
      .sort();
    const latestEnd = sortedEnds[sortedEnds.length - 1];
    if (!latestEnd) return groupFormForStart(currentMonthStart);
    const firstAvailable = new Date(`${latestEnd}T00:00:00`);
    firstAvailable.setDate(firstAvailable.getDate() + 1);
    return groupFormForStart(firstAvailable > currentMonthStart ? firstAvailable : currentMonthStart);
  };
  const [groups, setGroups] = useState<Row[]>([]);
  const [form, setForm] = useState<Row>(newGroupForm);
  const [editingId, setEditingId] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const pageSize = 10;

  async function loadGroups(): Promise<Row[]> {
    setLoading(true);
    try {
      const rows = await api.listBillingPeriodGroups();
      setGroups(rows);
      setError("");
      return rows;
    } catch (e: any) {
      setError(e.message);
      return [];
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void loadGroups().then((rows) => setForm(newGroupForm(rows)));
  }, []);

  const filteredGroups = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return groups;
    return groups.filter((group) =>
      [group.groupCode, group.groupName, date(group.periodStart), date(group.periodEnd), group.status]
        .some((value) => String(value ?? "").toLowerCase().includes(query)),
    );
  }, [groups, search]);
  const totalPages = Math.max(1, Math.ceil(filteredGroups.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const visibleGroups = filteredGroups.slice((safePage - 1) * pageSize, safePage * pageSize);
  const currentGroup = groups.find((group) => {
    const start = String(group.periodStart).slice(0, 10);
    const end = String(group.periodEnd).slice(0, 10);
    return today >= start && today <= end;
  });
  const totals = groups.reduce((summary, group) => ({
    readingCycles: summary.readingCycles + Number(group.readingCycleCount ?? 0),
    billingPeriods: summary.billingPeriods + Number(group.memberCount ?? 0),
    bills: summary.bills + Number(group.totals?.bills ?? 0),
  }), { readingCycles: 0, billingPeriods: 0, bills: 0 });
  const nextAvailableStart = editingId ? undefined : String(newGroupForm(groups).periodStart);

  function resetForm(sourceGroups: Row[] = groups) {
    setEditingId("");
    setForm(newGroupForm(sourceGroups));
    setError("");
  }
  function updateGroupStart(periodStart: string) {
    if (editingId) {
      setForm((current: Row) => ({ ...current, periodStart }));
      return;
    }
    const parsed = new Date(`${periodStart}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) {
      setForm((current: Row) => ({ ...current, periodStart }));
      return;
    }
    setForm(groupFormForStart(parsed));
  }
  function editGroup(group: Row) {
    setEditingId(String(group.billingPeriodGroupId));
    setForm({
      groupCode: group.groupCode,
      groupName: group.groupName,
      periodStart: String(group.periodStart).slice(0, 10),
      periodEnd: String(group.periodEnd).slice(0, 10),
    });
    setMessage("");
    setError("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  async function submitGroup(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setMessage("");
    try {
      if (editingId) {
        await api.updateBillingPeriodGroup(editingId, form);
        setMessage("Period group updated successfully.");
      } else {
        await api.createBillingPeriodGroup(form);
        setMessage("Period group created successfully.");
      }
      const rows = await loadGroups();
      resetForm(rows);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Page
      title="Reading & billing period groups"
      subtitle="Manage the shared date windows that connect reading cycles with their billing periods"
      actions={<><LinkButton to="/readings/cycles" tone="slate">Reading cycles</LinkButton><LinkButton to="/billing/periods">Billing periods</LinkButton></>}
    >
      {error && <Notice>{error}</Notice>}
      {message && <Notice tone="green">{message}</Notice>}

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Period groups" value={groups.length.toLocaleString()} />
        <Kpi label="Reading cycles" value={totals.readingCycles.toLocaleString()} />
        <Kpi label="Billing periods" value={totals.billingPeriods.toLocaleString()} />
        <Kpi label="Bills grouped" value={totals.bills.toLocaleString()} />
      </div>

      <div className="grid gap-5 xl:grid-cols-[390px_minmax(0,1fr)] xl:items-start">
        <Card title={editingId ? "Edit period group" : "Create period group"} className="xl:sticky xl:top-24">
          <form onSubmit={submitGroup} className="space-y-4">
            <div className="rounded-xl border border-sky-100 bg-sky-50 px-3.5 py-3 text-sm leading-5 text-sky-800">
              One group represents one billing window. Reading and billing cycles must stay inside its start and end dates.
            </div>
            <Field label="Group code" required>
              <input required maxLength={40} className={INPUT} value={form.groupCode} onChange={(event) => setForm({ ...form, groupCode: event.target.value })} />
            </Field>
            <Field label="Group name" required>
              <input required maxLength={150} className={INPUT} value={form.groupName} onChange={(event) => setForm({ ...form, groupName: event.target.value })} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Start date" required>
                <DateInput required min={nextAvailableStart} max={editingId ? form.periodEnd : undefined} className={INPUT} value={form.periodStart} onChange={(event) => updateGroupStart(event.target.value)} />
              </Field>
              <Field label="End date" required>
                <DateInput required min={form.periodStart} className={INPUT} value={form.periodEnd} onChange={(event) => setForm({ ...form, periodEnd: event.target.value })} />
              </Field>
            </div>
            {!editingId && nextAvailableStart && (
              <p className="text-xs leading-5 text-slate-500">
                Next available start: <strong className="text-slate-700">{date(nextAvailableStart)}</strong>. Earlier dates are already covered by an existing period group.
              </p>
            )}
            {editingId && (
              <p className="rounded-xl bg-amber-50 px-3.5 py-3 text-xs leading-5 text-amber-800">
                You can rename this group. Its date range can change only if every linked cycle still fits inside it.
              </p>
            )}
            <div className="flex gap-2">
              <Button disabled={saving || !form.groupCode || !form.groupName || !form.periodStart || !form.periodEnd || form.periodEnd < form.periodStart} className="flex-1">
                {saving ? "Saving…" : editingId ? "Save changes" : "Create group"}
              </Button>
              {editingId && <Button type="button" tone="slate" disabled={saving} onClick={() => resetForm()}>Cancel</Button>}
            </div>
          </form>
        </Card>

        <Card title="Period group register" className="min-w-0">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <Field label="Search groups">
              <input className={`${INPUT} min-w-[280px]`} value={search} placeholder="Code, name, date or status" onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
            </Field>
            <div className="text-right">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Current group</p>
              <p className="mt-1 text-sm font-bold text-slate-800">{currentGroup ? currentGroup.groupName : "No group covers today"}</p>
            </div>
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[860px]">
              <thead><tr className="bg-slate-50/90"><th className={TH}>Group</th><th className={TH}>Date window</th><th className={TH}>Reading cycles</th><th className={TH}>Billing periods</th><th className={TH}>Bills</th><th className={TH}>Status</th><th className={TH}>Action</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {visibleGroups.map((group) => {
                  const isCurrent = today >= String(group.periodStart).slice(0, 10) && today <= String(group.periodEnd).slice(0, 10);
                  return <tr key={group.billingPeriodGroupId} className={isCurrent ? "bg-emerald-50/45" : "hover:bg-slate-50/60"}>
                    <td className={TD}><div className="flex items-center gap-2"><strong className="text-slate-900">{group.groupName}</strong>{isCurrent && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700">Current</span>}</div><div className="mt-1 font-mono text-xs text-violet-700">{group.groupCode}</div></td>
                    <td className={TD}><div className="font-medium text-slate-700">{date(group.periodStart)} – {date(group.periodEnd)}</div></td>
                    <td className={TD}><span className="rounded-full bg-sky-50 px-2.5 py-1 text-xs font-bold text-sky-700">{Number(group.readingCycleCount ?? 0).toLocaleString()}</span></td>
                    <td className={TD}><span className="rounded-full bg-violet-50 px-2.5 py-1 text-xs font-bold text-violet-700">{Number(group.memberCount ?? 0).toLocaleString()}</span></td>
                    <td className={TD}><div className="font-bold text-slate-800">{Number(group.totals?.bills ?? 0).toLocaleString()}</div><div className="mt-0.5 text-xs text-slate-400">{money(group.totals?.amount)}</div></td>
                    <td className={TD}><Badge value={group.status} /></td>
                    <td className={TD}><button type="button" onClick={() => editGroup(group)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-800">Edit</button></td>
                  </tr>;
                })}
                {!loading && !visibleGroups.length && <tr><td colSpan={7} className="px-4 py-12 text-center text-sm text-slate-400">No period groups match your search.</td></tr>}
                {loading && <tr><td colSpan={7} className="px-4 py-12 text-center text-sm text-slate-400">Loading period groups…</td></tr>}
              </tbody>
            </table>
          </div>
          <Pagination page={safePage} totalPages={totalPages} total={filteredGroups.length} pageSize={pageSize} onPageChange={setPage} disabled={loading} label="groups" />
        </Card>
      </div>
    </Page>
  );
}

export function BillingPeriodRecords() {
  const [searchParams] = useSearchParams();
  const billingCycleId = searchParams.get("billingCycleId") ?? "";
  const billingPeriodGroupId = searchParams.get("billingPeriodGroupId") ?? "";
  const billingCategory = searchParams.get("billingCategory") ?? "";
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [totals, setTotals] = useState({ currentCharges: 0, amountDue: 0 });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const pageSize = 50;
  useEffect(() => {
    let active = true;
    setLoading(true);
    api.listBillingPeriodRecords({ billingCycleId, billingPeriodGroupId, billingCategory, status, search: appliedSearch, page: String(page), pageSize: String(pageSize) })
      .then((result) => {
        if (!active) return;
        setRows(result.items ?? []);
        setTotal(Number(result.total ?? 0));
        setTotals({ currentCharges: Number(result.totals?.currentCharges ?? 0), amountDue: Number(result.totals?.amountDue ?? 0) });
        setError("");
      })
      .catch((e) => active && setError(e.message))
      .finally(() => active && setLoading(false));
    return () => { active = false; };
  }, [billingCycleId, billingPeriodGroupId, billingCategory, status, appliedSearch, page]);
  useEffect(() => setPage(1), [billingCycleId, billingPeriodGroupId, billingCategory, status, appliedSearch]);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const scopeLabel = billingCategory === "MR" ? "Meter replacement records" : billingCycleId ? "Selected billing period" : billingPeriodGroupId ? "Billing group records" : "All billing records";
  const backQuery = billingPeriodGroupId
    ? `?view=register&billingPeriodGroupId=${billingPeriodGroupId}`
    : "?view=register";
  return (
    <Page
      title="Billing period records"
      subtitle="Records included in the selected billing-period count"
      actions={<LinkButton to={`/billing/periods${backQuery}`} tone="slate">Back to period register</LinkButton>}
    >
      {error && <Notice>{error}</Notice>}
      <div className="mb-4 overflow-hidden rounded-2xl border border-sky-100 bg-gradient-to-r from-sky-50 via-white to-emerald-50 p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 place-items-center rounded-xl bg-sky-600 text-white shadow-sm"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5"><path d="M4 5h16v14H4zM4 10h16M9 10v9" /></svg></span>
            <div><div className="font-bold text-slate-900">{scopeLabel}</div><p className="mt-0.5 text-sm text-slate-500">Fast server-side results · 50 records per page</p></div>
          </div>
          {billingCategory === "MR" && <span className="rounded-full bg-orange-100 px-3 py-1.5 text-xs font-bold text-orange-700">MR only</span>}
        </div>
      </div>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Kpi label="Records" value={loading && !total ? "…" : total.toLocaleString()} />
        <Kpi label="Current charges" value={loading && !total ? "…" : money(totals.currentCharges)} />
        <Kpi label="Amount due" value={loading && !total ? "…" : money(totals.amountDue)} />
      </div>
      <Card className="overflow-hidden shadow-md shadow-slate-200/50">
        <div className="mb-4 grid gap-3 md:grid-cols-2">
          <Field label="Status">
            <SearchableSelect className={INPUT} disabled={loading} value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">All statuses</option>
              <option value="POSTED_GROUP">Posted (including paid)</option>
              {["DRAFT", "PENDING_APPROVAL", "APPROVED", "POSTED", "PARTIALLY_PAID", "PAID", "CANCELLED"].map((value) => <option key={value}>{value}</option>)}
            </SearchableSelect>
          </Field>
          <Field label="Search records">
            <div className="flex gap-2">
              <input className={INPUT} disabled={loading} value={search} placeholder="Bill, account or customer" onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") setAppliedSearch(search.trim()); }} />
              <Button disabled={loading || search.trim() === appliedSearch} onClick={() => setAppliedSearch(search.trim())}>Search</Button>
            </div>
          </Field>
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[900px]">
              <thead><tr className="bg-slate-50/90">
                <th className={TH}>Record</th><th className={TH}>Customer account</th><th className={TH}>Billing period</th><th className={TH}>Units</th><th className={TH}>Current charge</th><th className={TH}>Amount due</th><th className={TH}>Status</th>
              </tr></thead>
              <tbody>
                {loading ? Array.from({ length: 8 }, (_, index) => <tr key={index} className="animate-pulse border-t border-slate-100">
                  {Array.from({ length: 7 }, (__, cell) => <td key={cell} className={TD}><span className={`block h-4 rounded bg-slate-100 ${cell < 2 ? "w-32" : "w-20"}`} /></td>)}
                </tr>) : rows.map((record) => <tr key={record.billId} className="border-t border-slate-100 transition hover:bg-sky-50/50">
                  <td className={TD}><strong className="text-slate-800">{record.billNumber}</strong><div className="text-xs text-slate-400">Issued {date(record.issueDate)}</div></td>
                  <td className={TD}><strong className="text-slate-800">{record.account?.accountNumber}</strong><div className="text-xs">{record.customerName}</div></td>
                  <td className={TD}>{billingCycleLabel(record.billingCycle)}</td>
                  <td className={`${TD} font-semibold`}>{Number(record.consumptionUnits ?? 0).toLocaleString("en-KE", { maximumFractionDigits: 3 })}</td>
                  <td className={`${TD} font-semibold text-slate-800`}>{money(record.totalCurrentCharges)}</td>
                  <td className={`${TD} font-bold text-slate-900`}>{money(record.totalAmountDue)}</td>
                  <td className={TD}><Badge value={record.status} /></td>
                </tr>)}
                {!loading && !rows.length && <tr><td colSpan={7} className="p-14 text-center"><div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-slate-100 text-slate-400"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-6 w-6"><path d="M4 5h16v14H4zM8 9h8M8 13h5" /></svg></div><div className="mt-3 font-semibold text-slate-600">No matching billing records</div><div className="mt-1 text-sm text-slate-400">Try another status or search term.</div></td></tr>}
              </tbody>
              {!loading && total > 0 && <tfoot><tr className="border-t-2 border-slate-300 bg-slate-50/90">
                <td className={`${TD} font-extrabold text-slate-900`}>{total.toLocaleString()} records</td><td colSpan={3} className={TD}>Totals for all matching records</td><td className={`${TD} font-extrabold text-slate-900`}>{money(totals.currentCharges)}</td><td className={`${TD} font-extrabold text-slate-900`}>{money(totals.amountDue)}</td><td className={TD}>—</td>
              </tr></tfoot>}
            </table>
            {!loading && total > 0 && <div className="border-t border-slate-100 bg-white px-4 py-3"><Pagination page={page} totalPages={totalPages} total={total} pageSize={pageSize} onPageChange={setPage} label="billing records" /></div>}
          </div>
      </Card>
    </Page>
  );
}

export function ReadingCorrections() {
  const [searchParams] = useSearchParams();
  const requestedBillId = searchParams.get("billId") ?? "";
  const requestedDisconnectionId = searchParams.get("disconnectionPostingId") ?? "";
  const requestedReplacementId = searchParams.get("replacementId") ?? "";
  const [search, setSearch] = useState(searchParams.get("billNumber") ?? "");
  const [candidates, setCandidates] = useState<Row[]>([]);
  const [selected, setSelected] = useState<Row | null>(null);
  const [correctedPreviousReading, setCorrectedPreviousReading] = useState("");
  const [correctedCurrentReading, setCorrectedCurrentReading] = useState("");
  const [reason, setReason] = useState("");
  const [sendCorrectedBill, setSendCorrectedBill] = useState(true);
  const [preview, setPreview] = useState<Row | null>(null);
  const [history, setHistory] = useState<Row[]>([]);
  const [historySearch, setHistorySearch] = useState("");
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPageSize, setHistoryPageSize] = useState(5);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const loadHistory = async () => {
    setHistoryLoading(true);
    try {
      setHistory(await api.listReadingCorrections());
    } finally {
      setHistoryLoading(false);
    }
  };
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      api.listReadingCorrectionCandidates(search)
        .then((rows) => active && setCandidates(rows))
        .catch((e) => active && setError(e.message))
        .finally(() => active && setLoading(false));
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [search]);
  useEffect(() => { loadHistory().catch((e) => setError(e.message)); }, []);
  const filteredHistory = useMemo(() => {
    const query = historySearch.trim().toLocaleLowerCase();
    if (!query) return history;
    return history.filter((item) =>
      [
        item.bill?.billNumber,
        item.bill?.account?.accountNumber,
        item.bill?.account?.customer?.customerNumber,
        item.bill?.account?.customer?.firstName,
        item.bill?.account?.customer?.middleName,
        item.bill?.account?.customer?.lastName,
        item.bill?.account?.customer?.organizationName,
        item.reading?.meter?.meterNumber,
        item.reason,
        person(item.corrector),
        dateTime(item.correctedAt),
      ].some((value) => String(value ?? "").toLocaleLowerCase().includes(query)),
    );
  }, [history, historySearch]);
  const historyTotalPages = Math.max(1, Math.ceil(filteredHistory.length / historyPageSize));
  const pagedHistory = filteredHistory.slice(
    (historyPage - 1) * historyPageSize,
    historyPage * historyPageSize,
  );
  useEffect(() => setHistoryPage(1), [historySearch, historyPageSize]);
  useEffect(() => {
    if (historyPage > historyTotalPages) setHistoryPage(historyTotalPages);
  }, [historyPage, historyTotalPages]);
  function chooseBill(bill: Row) {
    setSelected(bill);
    setCorrectedPreviousReading(String(Number(bill.reading?.previousReading ?? 0)));
    setCorrectedCurrentReading(String(Number(bill.reading?.currentReading ?? 0)));
    setReason("");
    setPreview(null);
    setMessage("");
    setError("");
  }
  useEffect(() => {
    if (!selected && requestedBillId) {
      const requested = candidates.find((bill) => String(bill.billId) === requestedBillId);
      if (requested) chooseBill(requested);
    }
  }, [candidates, requestedBillId, selected]);
  useEffect(() => {
    if (selected || (!requestedDisconnectionId && !requestedReplacementId)) return;
    const loadOperationalReading = requestedDisconnectionId
      ? api.getDisconnectionReadingCorrection(requestedDisconnectionId)
      : api.getReplacementReadingCorrection(requestedReplacementId);
    loadOperationalReading
      .then((record) => chooseBill(record))
      .catch((e) => setError(e.message));
  }, [requestedDisconnectionId, requestedReplacementId, selected]);
  async function previewCorrection() {
    if (!selected) return;
    setWorking(true);
    setError("");
    try {
      const payload = selected.correctionKind
        ? { sourceId: selected.sourceId, correctedPreviousReading, correctedCurrentReading }
        : { billId: selected.billId, correctedPreviousReading, correctedCurrentReading };
      setPreview(selected.correctionKind === "DISCONNECTION"
        ? await api.previewDisconnectionReadingCorrection(payload)
        : selected.correctionKind === "METER_REPLACEMENT"
          ? await api.previewReplacementReadingCorrection(payload)
          : await api.previewReadingCorrection(payload));
    } catch (e: any) { setError(e.message); }
    finally { setWorking(false); }
  }
  async function applyCorrection() {
    if (!selected || !preview || reason.trim().length < 3) return setError("Enter a correction reason of at least 3 characters.");
    const confirmation = await Swal.fire({
      icon: "warning",
      title: "Apply reading correction?",
      text: `This will revise ${preview.impactedBills?.length ?? 1} bill(s) and change the account by ${money(preview.adjustmentAmount)}.`,
      showCancelButton: true,
      confirmButtonText: "Correct reading",
      confirmButtonColor: "#047857",
    });
    if (!confirmation.isConfirmed) return;
    setWorking(true);
    setError("");
    try {
      const payload = selected.correctionKind
        ? { sourceId: selected.sourceId, correctedPreviousReading, correctedCurrentReading, reason }
        : { billId: selected.billId, correctedPreviousReading, correctedCurrentReading, reason };
      const result = selected.correctionKind === "DISCONNECTION"
        ? await api.correctDisconnectionReading(payload)
        : selected.correctionKind === "METER_REPLACEMENT"
          ? await api.correctReplacementReading(payload)
          : await api.correctReading(payload);
      let notificationWarning = "";
      if (sendCorrectedBill) {
        const byCycle = new Map<string, string[]>();
        for (const bill of result.impactedBills ?? []) {
          const cycleId = String(bill.billingCycleId);
          byCycle.set(cycleId, [...(byCycle.get(cycleId) ?? []), String(bill.billId)]);
        }
        const notifications = await Promise.allSettled(Array.from(byCycle, ([billingCycleId, billIds]) =>
          api.sendBillNotifications({ billingCycleId, billIds, channels: ["SMS"], resend: true }),
        ));
        if (notifications.some((item) => item.status === "rejected")) notificationWarning = " The correction was saved, but one or more corrected bill notifications could not be queued.";
      }
      setMessage(`Reading corrected successfully. Account adjustment: ${money(result.adjustmentAmount)}.${notificationWarning}`);
      setSelected(null);
      setPreview(null);
      setCorrectedPreviousReading("");
      setCorrectedCurrentReading("");
      setReason("");
      const [candidateRows] = await Promise.all([api.listReadingCorrectionCandidates(search), loadHistory()]);
      setCandidates(candidateRows);
    } catch (e: any) { setError(e.message); }
    finally { setWorking(false); }
  }
  return (
    <Page title="Reading corrections" subtitle="Correct a billed, disconnection, or replacement reading in one audited transaction">
      {error && <Notice>{error}</Notice>}
      {message && <Notice tone="green">{message}</Notice>}
      <div className="grid gap-4 xl:grid-cols-[minmax(360px,0.8fr)_minmax(0,1.2fr)]">
        <Card title="Select billed reading">
          <Field label="Search bill, account, customer or meter">
            <input className={INPUT} value={search} placeholder="Start typing to filter" onChange={(event) => setSearch(event.target.value)} />
          </Field>
          <div className="mt-3 max-h-[245px] overflow-y-auto rounded-xl border border-slate-200">
            {loading ? <Spinner /> : candidates.map((bill) => (
              <button key={bill.billId} type="button" onClick={() => chooseBill(bill)} className={`block w-full border-b border-slate-100 px-3 py-2 text-left transition hover:bg-sky-50 ${selected?.billId === bill.billId ? "bg-sky-50 ring-1 ring-inset ring-sky-300" : ""}`}>
                <div className="flex items-center justify-between gap-3"><strong className="text-sm text-slate-800">{bill.billNumber}</strong><Badge value={bill.status} /></div>
                <div className="text-xs text-slate-600">{bill.customerName} · {bill.account?.accountNumber}</div>
                <div className="text-[11px] text-slate-400">Meter {bill.reading?.meter?.meterNumber} · {Number(bill.reading?.previousReading).toLocaleString()} → {Number(bill.reading?.currentReading).toLocaleString()}</div>
              </button>
            ))}
            {!loading && !candidates.length && <div className="p-6 text-center text-sm text-slate-400">No correctable billed readings found.</div>}
          </div>
        </Card>
        <Card title="Correct reading">
          {!selected ? <div className="grid min-h-[210px] place-items-center text-sm text-slate-400">Select a billed reading to continue.</div> : <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-3">
              <div className="rounded-xl bg-slate-50 px-3 py-2.5"><div className="text-[11px] font-bold uppercase text-slate-400">Previous</div><div className="text-lg font-extrabold text-slate-900">{Number(selected.reading.previousReading).toLocaleString()}</div></div>
              <div className="rounded-xl bg-red-50 px-3 py-2.5"><div className="text-[11px] font-bold uppercase text-red-500">Original current</div><div className="text-lg font-extrabold text-red-700">{Number(selected.reading.currentReading).toLocaleString()}</div></div>
              <div className="rounded-xl bg-sky-50 px-3 py-2.5"><div className="text-[11px] font-bold uppercase text-sky-600">Original charge</div><div className="text-lg font-extrabold text-sky-800">{money(selected.totalCurrentCharges)}</div></div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Corrected previous reading" required><input type="number" min="0" step="0.001" className={INPUT} value={correctedPreviousReading} onChange={(event) => { setCorrectedPreviousReading(event.target.value); setPreview(null); }} /></Field>
              <Field label="Corrected current reading" required><input type="number" min="0" step="0.001" className={INPUT} value={correctedCurrentReading} onChange={(event) => { setCorrectedCurrentReading(event.target.value); setPreview(null); }} /></Field>
            </div>
            <Field label="Correction reason" required><textarea rows={2} className={INPUT} value={reason} placeholder="Why was the original reading incorrect?" onChange={(event) => setReason(event.target.value)} /></Field>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-sm font-semibold text-slate-700"><input type="checkbox" checked={sendCorrectedBill} onChange={(event) => setSendCorrectedBill(event.target.checked)} /> Queue corrected bill SMS after saving{selected.correctionKind ? " (when a bill is affected)" : ""}</label>
              <Button tone="slate" disabled={working || correctedPreviousReading === "" || correctedCurrentReading === ""} onClick={previewCorrection}>{working ? "Calculating…" : "Preview correction"}</Button>
            </div>
            {preview && <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <div className="font-bold text-amber-900">Correction impact</div>
              <div className="mt-3 grid gap-3 sm:grid-cols-3"><div><div className="text-xs text-amber-700">Corrected readings</div><strong>{Number(preview.correctedPreviousReading).toLocaleString()} → {Number(preview.correctedCurrentReading).toLocaleString()}</strong></div><div><div className="text-xs text-amber-700">Account difference</div><strong>{money(preview.adjustmentAmount)}</strong></div><div><div className="text-xs text-amber-700">Bills affected</div><strong>{preview.impactedBills?.length ?? 1}</strong></div></div>
              {preview.affectsNextReading && <p className="mt-3 text-sm text-amber-800">The next reading depends on this value and will be adjusted automatically.</p>}
              <div className="mt-3 space-y-2">{preview.impactedBills?.map((bill: Row) => <div key={bill.billId} className="flex justify-between gap-4 rounded-lg bg-white/70 px-3 py-2 text-sm"><span>{bill.billNumber}: {Number(bill.previousConsumptionUnits).toLocaleString()} → {Number(bill.correctedConsumptionUnits).toLocaleString()} units</span><strong>{money(bill.previousCurrentCharges)} → {money(bill.correctedCurrentCharges)}</strong></div>)}</div>
              <Button className="mt-4 w-full" tone="green" disabled={working || reason.trim().length < 3} onClick={applyCorrection}>{working ? "Correcting…" : "Correct reading and revise bill"}</Button>
            </div>}
          </div>}
        </Card>
      </div>
      <Card title="Correction history" className="mt-4">
        <div className="mb-3 grid gap-2 sm:grid-cols-[minmax(280px,1fr)_auto]">
          <div className="relative">
            <svg className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="m12.5 12.5 4 4" /></svg>
            <input
              className={`${INPUT} pl-9`}
              type="search"
              value={historySearch}
              onChange={(event) => setHistorySearch(event.target.value)}
              placeholder="Search bill, account, meter, reason or admin"
              aria-label="Search correction history"
            />
          </div>
          <select
            className={`${INPUT} w-auto min-w-36`}
            value={historyPageSize}
            onChange={(event) => setHistoryPageSize(Number(event.target.value))}
            aria-label="Corrections per page"
          >
            <option value="5">5 per page</option>
            <option value="10">10 per page</option>
            <option value="25">25 per page</option>
            <option value="50">50 per page</option>
          </select>
        </div>
        <div className="overflow-hidden rounded-xl border border-slate-200">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px]">
              <thead className="bg-slate-50/90"><tr><th className={TH}>Date</th><th className={TH}>Bill / account</th><th className={TH}>Meter</th><th className={TH}>Reading change</th><th className={TH}>Adjustment</th><th className={TH}>Reason</th><th className={TH}>Admin</th></tr></thead>
              <tbody>
                {historyLoading ? <tr><td colSpan={7}><Spinner /></td></tr> : pagedHistory.map((item) => <tr key={item.correctionId} className="border-t border-slate-100 transition hover:bg-sky-50/50"><td className={`${TD} whitespace-nowrap`}>{dateTime(item.correctedAt)}</td><td className={TD}><strong className="text-slate-800">{item.bill?.billNumber}</strong><div className="text-xs text-slate-400">{item.bill?.account?.accountNumber}</div></td><td className={TD}>{item.reading?.meter?.meterNumber}</td><td className={TD}><div className="text-xs text-slate-500">Original: {Number(item.originalPreviousReading ?? item.reading?.previousReading).toLocaleString()} → {Number(item.originalCurrentReading).toLocaleString()}</div><div className="text-xs font-semibold text-emerald-700">Corrected: {Number(item.correctedPreviousReading ?? item.reading?.previousReading).toLocaleString()} → {Number(item.correctedCurrentReading).toLocaleString()}</div></td><td className={`${TD} whitespace-nowrap font-bold text-slate-800`}>{money(item.adjustmentAmount)}</td><td className={`${TD} max-w-[300px]`}>{item.reason}</td><td className={`${TD} whitespace-nowrap`}>{person(item.corrector)}</td></tr>)}
                {!historyLoading && !pagedHistory.length && <tr><td colSpan={7} className="p-10 text-center text-slate-400">{historySearch ? "No corrections match your search." : "No reading corrections have been recorded."}</td></tr>}
              </tbody>
            </table>
          </div>
          {!historyLoading && filteredHistory.length > 0 && (
            <div className="bg-white px-4 pb-3">
              <Pagination page={historyPage} totalPages={historyTotalPages} total={filteredHistory.length} pageSize={historyPageSize} onPageChange={setHistoryPage} label="corrections" />
            </div>
          )}
        </div>
      </Card>
    </Page>
  );
}

export function BillGeneration() {
  const [searchParams] = useSearchParams();
  const requestedCycleId = searchParams.get("billingCycleId") ?? "";
  const requestedGroupId = searchParams.get("billingPeriodGroupId") ?? "";
  const requestedBackfill = searchParams.get("backfill") === "1";
  const [periodGroups, setPeriodGroups] = useState<Row[]>([]);
  const [groupId, setGroupId] = useState(requestedGroupId);
  const [cycles, setCycles] = useState<Row[]>([]);
  const [zones, setZones] = useState<Row[]>([]);
  const [routes, setRoutes] = useState<Row[]>([]);
  const [categories, setCategories] = useState<Row[]>([]);
  const [preview, setPreview] = useState<Row | null>(null);
  const [previewForm, setPreviewForm] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [backfillMode, setBackfillMode] = useState(requestedBackfill);
  const [form, setForm] = useState<Row>({
    billingCycleId: "",
    zoneId: "",
    routeId: "",
    categoryId: "",
    includePreviousBalance: true,
    includePenalties: true,
    sendForApproval: true,
  });
  useEffect(() => {
    Promise.all([
      api.listBillingCycles(),
      api.listBillingPeriodGroups(),
      api.listZones(),
      api.listRoutes(),
      api.listCategories(),
    ])
      .then(([c, groups, z, r, cat]) => {
        setCycles(c);
        setPeriodGroups(groups);
        setZones(z);
        setRoutes(r);
        setCategories(cat);
        const requested = c.find((x: Row) => String(x.billingCycleId) === requestedCycleId);
        const requestedGroupExists = groups.some(
          (group: Row) => String(group.billingPeriodGroupId) === requestedGroupId,
        );
        const initialGroupId = requestedGroupExists
          ? requestedGroupId
          : String(requested?.billingPeriodGroupId ?? "");
        const initialGroup = groups.find(
          (group: Row) => String(group.billingPeriodGroupId) === initialGroupId,
        );
        const allowedStatuses = requestedBackfill
          ? ["POSTED"]
          : ["DRAFT", "OPEN", "PROCESSING", "RETURNED"];
        const groupCycles = c.filter(
          (cycle: Row) =>
            (!initialGroupId
              ? groups.some((group: Row) => billingCycleFitsPeriodGroup(cycle, group))
              : billingCycleFitsPeriodGroup(cycle, initialGroup)) &&
            allowedStatuses.includes(cycle.status),
        );
        const open = groupCycles.find((x: Row) =>
          ["DRAFT", "OPEN", "PROCESSING", "RETURNED"].includes(x.status),
        );
        const requestedFitsGroup = requested &&
          allowedStatuses.includes(requested.status) &&
          groups.some(
          (group: Row) =>
            (!initialGroupId || String(group.billingPeriodGroupId) === initialGroupId) &&
            billingCycleFitsPeriodGroup(requested, group),
        );
        const target = requestedFitsGroup
          ? requested
          : open ?? groupCycles[0];
        setGroupId(initialGroupId || String(target?.billingPeriodGroupId ?? ""));
        if (target)
          setForm((f: Row) => ({
            ...f,
            billingCycleId: String(target.billingCycleId),
          }));
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoadingOptions(false));
  }, [requestedCycleId, requestedGroupId, requestedBackfill]);
  async function runPreview() {
    if (!form.billingCycleId) return;
    setPreviewing(true);
    setError("");
    setPreview(null);
    setPreviewForm("");
    try {
      const result = await api.previewBills(form);
      setPreview(result);
      setPreviewForm(JSON.stringify(form));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setPreviewing(false);
    }
  }
  async function generate() {
    setSaving(true);
    setError("");
    try {
      const payload = Object.fromEntries(
        Object.entries(form).filter(
          ([, value]) => value !== "" && value !== undefined && value !== null,
        ),
      );
      const result = await api.generateBills(payload);
      setMessage(
        `${result.generated} bill(s) generated; ${result.skipped} account(s) safely skipped.${result.issues ? ` ${result.issues} validation issue(s) require review.` : ""}`,
      );
      await runPreview();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }
  const canGenerate =
    Boolean(preview?.summary.eligible) && previewForm === JSON.stringify(form);
  const selectedCycle = cycles.find((cycle) => String(cycle.billingCycleId) === String(form.billingCycleId));
  const availableCycles = cycles.filter(
    (cycle) =>
      (backfillMode
        ? cycle.status === "POSTED"
        : ["DRAFT", "OPEN", "PROCESSING", "RETURNED"].includes(cycle.status)) &&
      periodGroups.some((group) => billingCycleFitsPeriodGroup(cycle, group)),
  );
  const selectedGroup = periodGroups.find(
    (group) => String(group.billingPeriodGroupId) === groupId,
  );
  const filteredCycles = availableCycles.filter(
    (cycle) => !groupId || billingCycleFitsPeriodGroup(cycle, selectedGroup),
  );
  return (
    <Page
      title="Generate customer bills"
      subtitle="Validate approved readings and active tariffs before bill generation or a missing-bill backfill"
      actions={
        <>
          <Button
            tone="green"
            onClick={generate}
            disabled={!canGenerate || saving || previewing}
          >
            {saving ? "Generating…" : "Generate eligible bills"}
          </Button>
          <LinkButton to="/billing/approvals">Bill approval</LinkButton>
        </>
      }
    >
      {error && <Notice>{error}</Notice>}
      {message && <Notice tone="green">{message}</Notice>}
      {backfillMode && selectedCycle?.status === "POSTED" && <Notice tone="blue">This period is already posted. Only accounts without an existing bill are eligible; generated backfill bills will be sent through approval and posting before notification.</Notice>}
      <Card title="Generation filters" className="mb-4">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-6">
          <Field label="Billing period group">
            <SearchableSelect
              className={INPUT}
              value={groupId}
              onChange={(event) => {
                const nextGroupId = event.target.value;
                setGroupId(nextGroupId);
                const nextGroup = periodGroups.find(
                  (group) => String(group.billingPeriodGroupId) === nextGroupId,
                );
                const selectedCycleBelongsToGroup = availableCycles.some(
                  (cycle) =>
                    String(cycle.billingCycleId) === String(form.billingCycleId) &&
                    (!nextGroupId
                      ? periodGroups.some((group) => billingCycleFitsPeriodGroup(cycle, group))
                      : billingCycleFitsPeriodGroup(cycle, nextGroup)),
                );
                if (!selectedCycleBelongsToGroup) {
                  setForm({ ...form, billingCycleId: "" });
                }
              }}
            >
              <option value="">All period groups</option>
              {periodGroups.map((group) => (
                <option key={group.billingPeriodGroupId} value={group.billingPeriodGroupId}>
                  {group.groupCode} — {group.groupName}
                </option>
              ))}
            </SearchableSelect>
          </Field>
          <Field label="Billing period" required>
            <CycleSelect
              cycles={filteredCycles}
              value={form.billingCycleId}
              onChange={(value) => setForm({ ...form, billingCycleId: value })}
            />
          </Field>
          <Field label="Zone">
            <SearchableSelect
              className={INPUT}
              value={form.zoneId}
              onChange={(e) =>
                setForm({ ...form, zoneId: e.target.value, routeId: "" })
              }
            >
              <option value="">All zones</option>
              {zones.map((z) => (
                <option key={z.zoneId} value={z.zoneId}>
                  {z.zoneName}
                </option>
              ))}
            </SearchableSelect>
          </Field>
          <Field label="Route">
            <SearchableSelect
              className={INPUT}
              value={form.routeId}
              onChange={(e) => setForm({ ...form, routeId: e.target.value })}
            >
              <option value="">All routes</option>
              {routes
                .filter((r) => !form.zoneId || String(r.zoneId) === form.zoneId)
                .map((r) => (
                  <option key={r.routeId} value={r.routeId}>
                    {r.routeName}
                  </option>
                ))}
            </SearchableSelect>
          </Field>
          <Field label="Customer category">
            <SearchableSelect
              className={INPUT}
              value={form.categoryId}
              onChange={(e) => setForm({ ...form, categoryId: e.target.value })}
            >
              <option value="">All categories</option>
              {categories.map((c) => (
                <option key={c.categoryId} value={c.categoryId}>
                  {c.categoryName}
                </option>
              ))}
            </SearchableSelect>
          </Field>
          <div className="flex items-end">
            <Button
              className="w-full"
              onClick={runPreview}
              disabled={
                loadingOptions || previewing || saving || !form.billingCycleId
              }
            >
              {previewing ? (
                <span className="inline-flex items-center">
                  <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-white/50 border-t-white" />
                  Loading preview…
                </span>
              ) : (
                "Preview bills"
              )}
            </Button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-5 text-sm text-slate-600">
          {[
            ["includePreviousBalance", "Include previous balance"],
            ["includePenalties", "Include configured penalties"],
            ["sendForApproval", "Send generated bills for approval"],
          ].map(([key, label]) => (
            <label key={key} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form[key]}
                onChange={(e) => setForm({ ...form, [key]: e.target.checked })}
              />
              {label}
            </label>
          ))}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={backfillMode}
              onChange={(event) => {
                setBackfillMode(event.target.checked);
                setForm({ ...form, billingCycleId: "" });
                setPreview(null);
                setPreviewForm("");
              }}
            />
            Backfill missing bills in posted periods
          </label>
        </div>
      </Card>
      {(loadingOptions || previewing) && (
        <Card className="mb-4">
          <Spinner />
        </Card>
      )}
      {preview && (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
            <Kpi label="Accounts" value={preview.summary.accounts} />
            <Kpi
              label="Eligible"
              value={preview.summary.eligible}
              tone="text-emerald-700"
            />
            <Kpi
              label="Approved readings"
              value={preview.summary.approvedReadings}
            />
            <Kpi
              label="Missing readings"
              value={preview.summary.missingReadings}
              tone="text-orange-600"
            />
            <Kpi
              label="Missing tariffs"
              value={preview.summary.missingTariffs}
              tone="text-red-600"
            />
            <Kpi
              label="Preview total"
              value={money(preview.summary.totalAmount)}
              tone="text-aqua-700"
            />
          </div>
          <Card title="Bill preview">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px]">
                <thead>
                  <tr>
                    <th className={TH}>Account / Customer</th>
                    <th className={TH}>Meter</th>
                    <th className={TH}>Units</th>
                    <th className={TH}>Tariff</th>
                    <th className={TH}>Water</th>
                    <th className={TH}>Fixed charges</th>
                    <th className={TH}>Previous</th>
                    <th className={TH}>Total due</th>
                    <th className={TH}>Validation</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row: Row) => (
                    <tr key={row.accountId} className="border-t">
                      <td className={TD}>
                        <strong>{row.accountNumber}</strong>
                        <div className="text-xs">{row.customerName}</div>
                      </td>
                      <td className={TD}>{row.meterNumber ?? "—"}</td>
                      <td className={TD}>
                        {Number(row.consumption).toLocaleString()}
                      </td>
                      <td className={TD}>{row.tariffName ?? "—"}</td>
                      <td className={TD}>
                        {money(row.calculation?.consumptionCharge)}
                      </td>
                      <td className={TD}>
                        {money(row.calculation?.fixedCharges)}
                      </td>
                      <td className={TD}>{money(row.previousBalance)}</td>
                      <td className={`${TD} font-semibold text-slate-900`}>
                        {money(row.totalAmountDue)}
                      </td>
                      <td className={TD}>
                        <Badge
                          value={row.issue === "NONE" ? "PASSED" : row.issue}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button
                tone="slate"
                onClick={() =>
                  exportExcel("bill-preview.xlsx", "Bill Preview", preview.rows)
                }
              >
                Export preview
              </Button>
              <Button
                tone="green"
                disabled={saving || previewing || !canGenerate}
                onClick={generate}
              >
                {saving ? "Generating…" : "Generate eligible bills"}
              </Button>
            </div>
          </Card>
        </>
      )}
    </Page>
  );
}

export function BillApprovals() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [groups, setGroups] = useState<Row[]>([]);
  const [groupId, setGroupId] = useState(searchParams.get("billingPeriodGroupId") ?? "");
  const [cycles, setCycles] = useState<Row[]>([]);
  const [cycleId, setCycleId] = useState(searchParams.get("billingCycleId") ?? "");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [bills, setBills] = useState<Row[]>([]);
  const [processed, setProcessed] = useState<Row[]>([]);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [processedTotal, setProcessedTotal] = useState(0);
  const [approvedCount, setApprovedCount] = useState(0);
  const [postingInconsistencyCount, setPostingInconsistencyCount] = useState(0);
  const [pendingPage, setPendingPage] = useState(1);
  const [processedPage, setProcessedPage] = useState(1);
  const [pageSize, setPageSize] = useState(1000);
  const [selected, setSelected] = useState<string[]>([]);
  const [focus, setFocus] = useState<Row | null>(null);
  const [comments, setComments] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState<"APPROVE" | "REJECT" | "RETURN" | "">(
    "",
  );
  const [posting, setPosting] = useState(false);
  const refreshCycles = async (preferredCycle = cycleId, preferredGroup = groupId) => {
    const [cycleRows, groupRows] = await Promise.all([
      api.listBillingCycles(),
      api.listBillingPeriodGroups(),
    ]);
    setCycles(cycleRows);
    setGroups(groupRows);
    const preferredCycleRow = cycleRows.find(
      (cycle: Row) => String(cycle.billingCycleId) === preferredCycle,
    );
    const selectedGroup =
      groupRows.find((group: Row) => String(group.billingPeriodGroupId) === preferredGroup) ??
      groupRows.find((group: Row) => String(group.billingPeriodGroupId) === String(preferredCycleRow?.billingPeriodGroupId ?? "")) ??
      groupRows[0];
    const selectedGroupId = String(selectedGroup?.billingPeriodGroupId ?? "");
    const groupCycles = cycleRows.filter(
      (cycle: Row) =>
        cycle.completionStatus !== "POSTED" &&
        (!selectedGroupId || String(cycle.billingPeriodGroupId) === selectedGroupId),
    );
    const target = !preferredCycle && preferredGroup
      ? undefined
      : groupCycles.find((cycle: Row) => String(cycle.billingCycleId) === preferredCycle) ??
        groupCycles.find((cycle: Row) => cycle.completionStatus === "PENDING_APPROVAL") ??
        groupCycles.find((cycle: Row) => ["PROCESSING", "PARTIALLY_POSTED"].includes(cycle.completionStatus)) ??
        groupCycles[0];
    setGroupId(selectedGroupId);
    setCycleId(target ? String(target.billingCycleId) : "");
  };
  const load = async (
    idValue = cycleId,
    searchValue = appliedSearch,
    groupValue = groupId,
    pendingPageValue = pendingPage,
    processedPageValue = processedPage,
  ) => {
    setLoading(true);
    try {
      const filters = {
        ...(idValue
          ? { billingCycleId: idValue }
          : { billingPeriodGroupId: groupValue }),
        search: searchValue,
        pendingPage: String(pendingPageValue),
        processedPage: String(processedPageValue),
        pageSize: String(pageSize),
      };
      const result = await api.listBillApprovalQueue(filters);
      const pendingRows = result.pending?.items ?? [];
      const processedRows = result.processed?.items ?? [];
      setBills(pendingRows);
      setProcessed(processedRows);
      setPendingTotal(Number(result.pending?.total ?? 0));
      setProcessedTotal(Number(result.processed?.total ?? 0));
      setApprovedCount(Number(result.statusCounts?.approvedEligible ?? 0));
      setPostingInconsistencyCount(Number(result.statusCounts?.postingInconsistencies ?? 0));
      setFocus(pendingRows[0] ?? null);
      setSelected([]);
      setError("");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    refreshCycles(cycleId).catch((e) => {
      setError(e.message);
      setLoading(false);
    });
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPendingPage(1);
      setProcessedPage(1);
      setAppliedSearch(search.trim());
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    if (cycleId || groupId) load().catch((e) => setError(e.message));
  }, [cycleId, groupId, appliedSearch, pendingPage, processedPage, pageSize]);
  async function decide(decision: "APPROVE" | "REJECT" | "RETURN") {
    if (!selected.length)
      return setError("Select at least one bill before making a decision.");
    setActing(decision);
    setError("");
    try {
      const result = await api.decideBills(selected, decision, comments);
      setMessage(
        `${result.updated} bill(s) changed to ${pretty(result.status)}.`,
      );
      setComments("");
      setPendingPage(1);
      await Promise.all([
        load(cycleId, appliedSearch, groupId, 1, processedPage),
        refreshCycles(cycleId, groupId),
      ]);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setActing("");
    }
  }
  async function post() {
    const reason = window.prompt(
      "Posting reason:",
      "Approved billing batch verified and posted to customer accounts",
    );
    if (!reason) return;
    setPosting(true);
    setError("");
    try {
      let posted = 0;
      if (cycleId) {
        const result = await api.postBillingCycle(cycleId, reason);
        posted = Number(result.posted ?? 0);
      } else {
        const postingResult = await api.listBillPostingCandidates({ billingPeriodGroupId: groupId });
        const approvedByCycle = (postingResult.items ?? [])
          .reduce((groups: Record<string, string[]>, bill: Row) => {
            const memberCycleId = String(bill.billingCycleId);
            (groups[memberCycleId] ??= []).push(String(bill.billId));
            return groups;
          }, {});
        for (const billIds of Object.values(approvedByCycle) as string[][]) {
          for (let index = 0; index < billIds.length; index += 500) {
            const result = await api.postBills(billIds.slice(index, index + 500), reason);
            posted += Number(result.posted ?? 0);
          }
        }
      }
      setMessage(
        `${posted} approved bill(s) posted to customer accounts.`,
      );
      await Promise.all([
        load(cycleId, appliedSearch, groupId, pendingPage, processedPage),
        refreshCycles(cycleId, groupId),
      ]);
    } catch (e: any) {
      if (e.code === "OLDER_UNBILLED_READINGS" && e.details) {
        const details = e.details as Row;
        const billingCycleId = String(details.billingCycleId ?? "");
        const billingPeriodGroupId = String(details.billingPeriodGroupId ?? "");
        const shouldGenerate = details.resolution === "GENERATE";
        const query = new URLSearchParams();
        if (billingCycleId) query.set("billingCycleId", billingCycleId);
        if (billingPeriodGroupId) query.set("billingPeriodGroupId", billingPeriodGroupId);
        if (shouldGenerate && details.billingCycleStatus === "POSTED") query.set("backfill", "1");
        const destination = billingCycleId
          ? `${shouldGenerate ? "/billing/generate" : "/billing/approvals"}?${query.toString()}`
          : `/billing/periods${billingPeriodGroupId ? `?billingPeriodGroupId=${encodeURIComponent(billingPeriodGroupId)}` : ""}`;
        const periodCount = Number(details.affectedPeriodCount ?? 1);
        const result = await Swal.fire({
          icon: "error",
          title: "Older billing must be completed first",
          text: e.message,
          showCancelButton: true,
          confirmButtonText: shouldGenerate ? "Open older billing period" : "Open older bills",
          cancelButtonText: "Stay here",
          confirmButtonColor: "#0284c7",
          footer: periodCount > 1
            ? `${periodCount} older periods need attention. Start with ${details.cycleCode ?? "the earliest period"}.`
            : undefined,
        });
        if (result.isConfirmed) {
          // Navigating between two approval URLs keeps this component mounted,
          // so update its filters as well as the address bar.
          if (!shouldGenerate && billingCycleId) {
            if (billingPeriodGroupId) setGroupId(billingPeriodGroupId);
            setCycleId(billingCycleId);
          }
          navigate(destination);
        }
        return;
      }
      setError(e.message);
    } finally {
      setPosting(false);
    }
  }
  const pendingPages = Math.max(1, Math.ceil(pendingTotal / pageSize));
  const processedPages = Math.max(1, Math.ceil(processedTotal / pageSize));
  const selectedBills = bills.filter((bill) =>
    selected.includes(String(bill.billId)),
  );
  const decisionBill = selectedBills.length === 1 ? selectedBills[0] : focus;
  const selectedUnits = selectedBills.reduce(
    (sum, bill) => sum + Number(bill.consumptionUnits ?? 0),
    0,
  );
  const selectedAmount = selectedBills.reduce(
    (sum, bill) => sum + Number(bill.totalAmountDue ?? 0),
    0,
  );
  const decisionDisabled = Boolean(acting) || !selectedBills.length;
  const commentEditor = (
    <>
      <Field
        label={
          selectedBills.length > 1
            ? `Shared approval comment for ${selectedBills.length} bills (optional)`
            : "Approval comments (optional)"
        }
      >
        <textarea
          rows={3}
          className={`${INPUT} mt-3`}
          value={comments}
          onChange={(e) => setComments(e.target.value)}
          disabled={Boolean(acting)}
        />
      </Field>
      {selectedBills.length > 1 && (
        <p className="mt-1 text-xs text-slate-500">
          This same comment and decision will be recorded against every selected
          bill.
        </p>
      )}
    </>
  );
  const decisionControls = (
    <div className="mt-3 flex flex-wrap justify-end gap-2">
      <Button
        tone="red"
        disabled={decisionDisabled}
        onClick={() => decide("REJECT")}
      >
        {acting === "REJECT" ? "Rejecting…" : "Reject"}
      </Button>
      <Button
        tone="orange"
        disabled={decisionDisabled}
        onClick={() => decide("RETURN")}
      >
        {acting === "RETURN" ? "Returning…" : "Return"}
      </Button>
      <Button
        tone="green"
        disabled={decisionDisabled}
        onClick={() => decide("APPROVE")}
      >
        {acting === "APPROVE"
          ? "Approving…"
          : `Approve selected${selectedBills.length > 1 ? ` (${selectedBills.length})` : ""}`}
      </Button>
    </div>
  );
  const decisionContent = loading ? (
    <Spinner />
  ) : selectedBills.length > 1 ? (
    <>
      <div className="rounded-xl bg-aqua-50 p-4">
        <h3 className="font-bold text-slate-900">
          {selectedBills.length} bills selected
        </h3>
        <p className="mt-1 text-sm text-slate-600">
          Review the totals, then optionally enter one comment for the whole
          selection.
        </p>
        <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
          <div>
            <span className="text-slate-500">Combined consumption</span>
            <strong className="block">
              {selectedUnits.toLocaleString()} units
            </strong>
          </div>
          <div>
            <span className="text-slate-500">Combined total due</span>
            <strong className="block">{money(selectedAmount)}</strong>
          </div>
        </div>
      </div>
      {commentEditor}
      {decisionControls}
    </>
  ) : decisionBill ? (
    <>
      <div className="rounded-xl bg-slate-50 p-4">
        <div className="flex justify-between">
          <div>
            <h3 className="font-bold text-slate-900">
              {decisionBill.billNumber}
            </h3>
            <p className="text-sm text-slate-500">
              {decisionBill.customerName} · {decisionBill.account.accountNumber}
            </p>
          </div>
          <Badge
            value={
              decisionBill.exceptionType === "NONE"
                ? "PASSED"
                : decisionBill.exceptionType
            }
          />
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
          <div>
            <span className="text-slate-500">Consumption</span>
            <strong className="block">
              {decisionBill.consumptionUnits} units
            </strong>
          </div>
          <div>
            <span className="text-slate-500">Tariff</span>
            <strong className="block">{decisionBill.tariff.tariffName}</strong>
          </div>
          <div>
            <span className="text-slate-500">Current charges</span>
            <strong className="block">
              {money(decisionBill.totalCurrentCharges)}
            </strong>
          </div>
          <div>
            <span className="text-slate-500">Total due</span>
            <strong className="block">
              {money(decisionBill.totalAmountDue)}
            </strong>
          </div>
        </div>
      </div>
      <div className="mt-3 space-y-2">
        {(decisionBill.items ?? []).map((item: Row) => (
          <div
            key={item.billItemId}
            className="flex justify-between rounded-lg border px-3 py-2 text-sm"
          >
            <span>{item.description}</span>
            <strong>{money(item.amount)}</strong>
          </div>
        ))}
      </div>
      {selectedBills.length === 1 ? (
        <>
          {commentEditor}
          {decisionControls}
        </>
      ) : (
        <Notice tone="blue">
          Select this bill using its checkbox before making an approval
          decision.
        </Notice>
      )}
    </>
  ) : (
    <div className="py-10 text-center text-slate-400">
      Select a bill to review.
    </div>
  );
  return (
    <Page
      title="Bill approval"
      subtitle="Maker-checker review of generated bills and exceptions"
      actions={
        <Button
          tone="green"
          onClick={post}
          disabled={(!cycleId && !groupId) || approvedCount === 0 || posting || loading}
        >
          {posting
            ? `Posting ${approvedCount.toLocaleString()} bill(s)…`
            : `Post approved batch (${approvedCount.toLocaleString()})`}
        </Button>
      }
    >
      {error && <Notice>{error}</Notice>}
      {message && <Notice tone="green">{message}</Notice>}
      {postingInconsistencyCount > 0 && (
        <Notice tone="blue">
          {postingInconsistencyCount.toLocaleString()} approved bill(s) already have posting evidence and are excluded from posting. Review and reconcile their audit records before changing their status.
        </Notice>
      )}
      <Card className="mb-4">
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Field label="Billing period group">
            <BillingPeriodGroupSelect
              groups={groups}
              value={groupId}
              onChange={(nextGroupId) => {
                setGroupId(nextGroupId);
                setCycleId("");
                setPendingPage(1);
                setProcessedPage(1);
              }}
            />
          </Field>
          <Field label="Billing period">
            <CycleSelect
              cycles={cycles.filter(
                (cycle: Row) =>
                  cycle.completionStatus !== "POSTED" &&
                  (!groupId || String(cycle.billingPeriodGroupId) === groupId),
              )}
              value={cycleId}
              onChange={(nextCycleId) => {
                setCycleId(nextCycleId);
                setPendingPage(1);
                setProcessedPage(1);
              }}
              includeBlank
              blankLabel="All periods in selected group"
              disabled={!groupId}
            />
          </Field>
          <Field label="Search bills">
            <input
              type="search"
              className={INPUT}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Bill number, account, or customer name"
              aria-label="Search bills"
            />
          </Field>
          <Field label="Page size">
            <select
              className={INPUT}
              value={pageSize}
              onChange={(event) => {
                setPageSize(Number(event.target.value));
                setPendingPage(1);
                setProcessedPage(1);
              }}
              aria-label="Bills per page"
            >
              <option value={50}>50 per page</option>
              <option value={100}>100 per page</option>
              <option value={500}>500 per page</option>
              <option value={1000}>1,000 per page</option>
            </select>
          </Field>
        </div>
      </Card>
      <div className="grid gap-4 xl:grid-cols-[1.25fr_0.75fr]">
        <Card title={`${pendingTotal.toLocaleString()} pending bill(s)`}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[850px]">
              <thead>
                <tr>
                  <th className={TH}>
                    <input
                      type="checkbox"
                      checked={
                        bills.length > 0 && selected.length === bills.length
                      }
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? bills.map((b) => String(b.billId))
                            : [],
                        )
                      }
                    />
                  </th>
                  <th className={TH}>S/N</th>
                  <th className={TH}>Bill / Customer</th>
                  <th className={TH}>Units</th>
                  <th className={TH}>Amount</th>
                  <th className={TH}>Exception</th>
                  <th className={TH}>Action</th>
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr>
                    <td colSpan={7} className="p-8">
                      <Spinner />
                    </td>
                  </tr>
                )}
                {!loading &&
                  bills.map((bill, index) => (
                    <tr key={bill.billId} className="border-t">
                      <td className={TD}>
                        <input
                          type="checkbox"
                          checked={selected.includes(String(bill.billId))}
                          onChange={(e) =>
                            setSelected(
                              e.target.checked
                                ? [...selected, String(bill.billId)]
                                : selected.filter(
                                    (id) => id !== String(bill.billId),
                                  ),
                            )
                          }
                        />
                      </td>
                      <td className={`${TD} font-semibold text-slate-500`}>
                        {(pendingPage - 1) * pageSize + index + 1}
                      </td>
                      <td className={TD}>
                        <strong>{bill.billNumber}</strong>
                        <div className="text-xs">{bill.customerName}</div>
                      </td>
                      <td className={TD}>
                        {Number(bill.consumptionUnits).toLocaleString()}
                      </td>
                      <td className={TD}>{money(bill.totalAmountDue)}</td>
                      <td className={TD}>
                        <Badge
                          value={
                            bill.exceptionType === "NONE"
                              ? "PASSED"
                              : bill.exceptionType
                          }
                        />
                      </td>
                      <td className={TD}>
                        <button
                          className="font-semibold text-aqua-700"
                          onClick={() => setFocus(bill)}
                        >
                          Review
                        </button>
                      </td>
                    </tr>
                  ))}
                {!loading && !bills.length && (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-slate-400">
                      No bills await approval.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {!loading && pendingTotal > 0 && (
            <Pagination
              page={pendingPage}
              totalPages={pendingPages}
              total={pendingTotal}
              pageSize={pageSize}
              onPageChange={setPendingPage}
              label="pending bills"
            />
          )}
        </Card>
        <Card
          title="Approval decision"
          className="self-start xl:sticky xl:top-4"
        >
          {decisionContent}
        </Card>
      </div>
      <Card title={`Approved and processed bills (${processedTotal.toLocaleString()})`} className="mt-4">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead>
              <tr>
                <th className={TH}>S/N</th>
                <th className={TH}>Bill / Customer</th>
                <th className={TH}>Amount</th>
                <th className={TH}>Approved by</th>
                <th className={TH}>Posted by</th>
                <th className={TH}>Status</th>
                <th className={TH}>Action</th>
              </tr>
            </thead>
            <tbody>
              {processed.map((bill, index) => (
                <tr key={bill.billId} className="border-t">
                  <td className={`${TD} font-semibold text-slate-500`}>
                    {(processedPage - 1) * pageSize + index + 1}
                  </td>
                  <td className={TD}>
                    <strong>{bill.billNumber}</strong>
                    <div className="text-xs">
                      {bill.customerName} · {bill.account.accountNumber}
                    </div>
                  </td>
                  <td className={`${TD} font-semibold`}>
                    {money(bill.totalAmountDue)}
                  </td>
                  <td className={TD}>{person(bill.approver)}</td>
                  <td className={TD}>
                    {bill.poster ? person(bill.poster) : "—"}
                  </td>
                  <td className={TD}>
                    <Badge value={bill.status} />
                  </td>
                  <td className={TD}>
                    <Link
                      className="font-semibold text-aqua-700"
                      to={`/billing/invoices/${bill.billId}`}
                    >
                      View invoice
                    </Link>
                  </td>
                </tr>
              ))}
              {!processed.length && (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-slate-400">
                    Approved, returned, rejected and posted bills will remain
                    visible here.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {!loading && processedTotal > 0 && (
          <Pagination
            page={processedPage}
            totalPages={processedPages}
            total={processedTotal}
            pageSize={pageSize}
            onPageChange={setProcessedPage}
            label="processed bills"
          />
        )}
      </Card>
    </Page>
  );
}

export function InvoiceRegister() {
  const [searchParams] = useSearchParams();
  const billingPeriodGroupId = searchParams.get("billingPeriodGroupId") ?? "";
  const [cycles, setCycles] = useState<Row[]>([]);
  const [cycleId, setCycleId] = useState(searchParams.get("billingCycleId") ?? "");
  const [status, setStatus] = useState(searchParams.get("status") ?? "");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    api.listBillingCycles().then(setCycles);
  }, []);
  useEffect(() => {
    api
      .listBills({ billingCycleId: cycleId, billingPeriodGroupId, status, search })
      .then((value) => {
        setRows(value);
        setError("");
      })
      .catch((e) => setError(e.message));
  }, [cycleId, billingPeriodGroupId, status, search]);
  return (
    <Page
      title="Invoice register"
      subtitle="Search, print and share customer water bills"
      actions={
        <Button
          tone="slate"
          onClick={() =>
            exportExcel(
              "invoice-register.xlsx",
              "Invoices",
              rows.map((b) => ({
                Bill: b.billNumber,
                Account: b.account.accountNumber,
                Customer: b.customerName,
                Period: billingCycleLabel(b.billingCycle),
                Amount: Number(b.totalAmountDue),
                Status: b.status,
              })),
            )
          }
        >
          Export register
        </Button>
      }
    >
      {error && <Notice>{error}</Notice>}
      <Card className="mb-4">
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Billing period">
            <CycleSelect
              cycles={cycles}
              value={cycleId}
              onChange={setCycleId}
            />
          </Field>
          <Field label="Status">
            <SearchableSelect
              className={INPUT}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="">All statuses</option>
              <option value="POSTED_GROUP">Posted (including paid)</option>
              {[
                "DRAFT",
                "PENDING_APPROVAL",
                "APPROVED",
                "POSTED",
                "PARTIALLY_PAID",
                "PAID",
                "CANCELLED",
              ].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </SearchableSelect>
          </Field>
          <Field label="Search">
            <input
              className={INPUT}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Bill, account or customer"
            />
          </Field>
        </div>
      </Card>
      <Card title={`${rows.length} invoice(s)`}>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                <th className={TH}>Bill</th>
                <th className={TH}>Customer account</th>
                <th className={TH}>Period</th>
                <th className={TH}>Issue / Due</th>
                <th className={TH}>Amount due</th>
                <th className={TH}>Status</th>
                <th className={TH}>Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((bill) => (
                <tr key={bill.billId} className="border-t">
                  <td className={`${TD} font-semibold`}>{bill.billNumber}</td>
                  <td className={TD}>
                    {bill.account.accountNumber}
                    <div className="text-xs">{bill.customerName}</div>
                  </td>
                  <td className={TD}>{billingCycleLabel(bill.billingCycle)}</td>
                  <td className={TD}>
                    {date(bill.issueDate)}
                    <div className="text-xs">Due {date(bill.dueDate)}</div>
                  </td>
                  <td className={`${TD} font-semibold`}>
                    {money(bill.totalAmountDue)}
                  </td>
                  <td className={TD}>
                    <Badge value={bill.status} />
                  </td>
                  <td className={TD}>
                    <Link
                      className="font-semibold text-aqua-700"
                      to={`/billing/invoices/${bill.billId}`}
                    >
                      View invoice
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </Page>
  );
}

export function BillInvoice() {
  const { enabled: privacyMode } = usePrivacyMode();
  const { id = "" } = useParams();
  const [bill, setBill] = useState<Row | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    api
      .getBill(id)
      .then(setBill)
      .catch((e) => setError(e.message));
  }, [id]);
  async function notify(channel: string) {
    if (!bill) return;
    try {
      await api.sendBillNotifications({
        billingCycleId: bill.billingCycleId,
        billIds: [bill.billId],
        channels: [channel],
      });
      setMessage(`${channel} notification recorded as sent.`);
    } catch (e: any) {
      setError(e.message);
    }
  }
  function printInvoice() {
    const cleanup = () => document.body.classList.remove("printing-invoice");
    document.body.classList.add("printing-invoice");
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
  }
  if (!bill)
    return (
      <Page title="Customer water bill" subtitle="Invoice details">
        {error ? <Notice>{error}</Notice> : <Spinner />}
      </Page>
    );
  return (
    <Page
      className="invoice-print-page"
      title="Customer water bill / invoice"
      subtitle={`${bill.billNumber} · ${bill.account.accountNumber}`}
      actions={
        <>
          <Button tone="slate" onClick={printInvoice}>
            Print / Save PDF
          </Button>
          <Button onClick={() => notify("SMS")}>Send SMS</Button>
          <Button tone="green" onClick={() => notify("EMAIL")}>
            Send email
          </Button>
        </>
      }
    >
      {error && <Notice>{error}</Notice>}
      {message && <Notice tone="green">{message}</Notice>}
      {Number(bill.revisionNumber ?? 0) > 0 && (
        <Notice tone="blue">
          Corrected bill · Revision {bill.revisionNumber} · Updated {dateTime(bill.correctedAt)}
        </Notice>
      )}
      <Card className="invoice-print-document mx-auto max-w-4xl">
        <div className="border-b pb-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <img
              src={privacyMode ? "/zevra-demo-logo.png" : "/samdamte-water-logo-print.png"}
              alt={privacyMode ? "Zevra Holdings Ltd demo branding" : "Samdamte Water Utility Management"}
              className="invoice-brand-logo h-auto w-[280px] max-w-[55%] object-contain"
            />
            <div className="text-right">
              <div className="text-xl font-bold">{Number(bill.revisionNumber ?? 0) > 0 ? "CORRECTED WATER BILL" : "WATER BILL"}</div>
              <div>{bill.billNumber}</div>
              {Number(bill.revisionNumber ?? 0) > 0 && <div className="text-sm font-semibold text-sky-700">Revision {bill.revisionNumber}</div>}
              <Badge value={bill.status} />
            </div>
          </div>
        </div>
        <div className="grid gap-4 border-b py-4 md:grid-cols-2">
          <div>
            <h3 className="mb-2 font-semibold">Bill to</h3>
            <div>{privacyMode ? maskName(bill.customerName) : bill.customerName}</div>
            <div>{privacyMode ? maskIdentifier(bill.account.accountNumber) : bill.account.accountNumber}</div>
            <div>{privacyMode ? maskAddress(bill.account.property.physicalAddress) : bill.account.property.physicalAddress}</div>
            <div>{bill.account.property.zone.zoneName}</div>
          </div>
          <div className="grid grid-cols-2 gap-2 text-sm">
            <span className="text-slate-500">Period</span>
            <strong>{billingCycleLabel(bill.billingCycle)}</strong>
            <span className="text-slate-500">Invoice date</span>
            <strong>{date(bill.issueDate)}</strong>
            <span className="text-slate-500">Due date</span>
            <strong>{date(bill.dueDate)}</strong>
            <span className="text-slate-500">Meter</span>
            <strong>
              {bill.reading?.meter?.meterNumber ?? "Flat billing"}
            </strong>
          </div>
        </div>
        {bill.reading && (
          <div className="grid grid-cols-3 gap-3 border-b py-4 text-center">
            <div>
              <span className="text-sm text-slate-500">Previous reading</span>
              <strong className="block text-xl">
                {bill.reading.previousReading}
              </strong>
            </div>
            <div>
              <span className="text-sm text-slate-500">Current reading</span>
              <strong className="block text-xl">
                {bill.reading.currentReading}
              </strong>
            </div>
            <div>
              <span className="text-sm text-slate-500">Consumption</span>
              <strong className="block text-xl text-aqua-700">
                {bill.consumptionUnits} units
              </strong>
            </div>
          </div>
        )}
        <div className="py-4">
          <table className="w-full">
            <thead>
              <tr>
                <th className={TH}>Description</th>
                <th className={TH}>Quantity</th>
                <th className={TH}>Rate</th>
                <th className={`${TH} text-right`}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {bill.items.map((item: Row) => (
                <tr key={item.billItemId} className="border-t">
                  <td className={TD}>{item.description}</td>
                  <td className={TD}>{item.quantity}</td>
                  <td className={TD}>{money(item.unitRate)}</td>
                  <td className={`${TD} text-right font-semibold`}>
                    {money(item.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="ml-auto max-w-md space-y-2 border-t pt-4 text-sm">
          {[
            ["Previous balance", bill.previousBalance],
            ["Current water charges", bill.consumptionCharge],
            ["Fixed charges", bill.fixedCharges],
            ["Penalties", bill.penalties],
            ["Adjustments", bill.adjustmentAmount],
          ].map(([label, value]) => (
            <div key={String(label)} className="flex justify-between">
              <span>{label}</span>
              <strong>{money(value)}</strong>
            </div>
          ))}
          <div className="flex justify-between border-t pt-3 text-xl">
            <strong>Total amount due</strong>
            <strong className="text-aqua-700">
              {money(bill.totalAmountDue)}
            </strong>
          </div>
        </div>
      </Card>
    </Page>
  );
}

function LegacyCustomerStatements() {
  const [bills, setBills] = useState<Row[]>([]);
  const [accountId, setAccountId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [statement, setStatement] = useState<Row | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api.listBills().then((rows) => {
      setBills(rows);
      if (rows[0]) setAccountId(String(rows[0].accountId));
    });
  }, []);
  const accounts = useMemo(
    () =>
      Array.from(new Map(bills.map((b) => [String(b.accountId), b])).values()),
    [bills],
  );
  async function load() {
    try {
      setStatement(await api.getCustomerStatement(accountId, from, to));
      setError("");
    } catch (e: any) {
      setError(e.message);
    }
  }
  useEffect(() => {
    if (accountId) load();
  }, [accountId]);
  return (
    <Page
      title="Customer statements"
      subtitle="Debits, payments and running account balances"
      actions={
        <>
          {statement && (
            <Button tone="slate" onClick={() => window.print()}>
              Print / Save PDF
            </Button>
          )}
          <Button
            tone="slate"
            disabled={!statement}
            onClick={() =>
              statement &&
              exportExcel(
                "customer-statement.xlsx",
                "Statement",
                statement.entries,
              )
            }
          >
            Export Excel
          </Button>
        </>
      }
    >
      {error && <Notice>{error}</Notice>}
      <Card className="mb-4">
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="Customer account">
            <SearchableSelect
              className={INPUT}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            >
              <option value="">Select account</option>
              {accounts.map((b: Row) => (
                <option key={b.accountId} value={b.accountId}>
                  {b.account.accountNumber} · {b.customerName}
                </option>
              ))}
            </SearchableSelect>
          </Field>
          <Field label="From">
            <DateInput
              className={INPUT}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </Field>
          <Field label="To">
            <DateInput
              className={INPUT}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </Field>
          <div className="flex items-end">
            <Button className="w-full" onClick={load} disabled={!accountId}>
              Load statement
            </Button>
          </div>
        </div>
      </Card>
      {statement && (
        <Card
          title={`${statement.account.customerName} · ${statement.account.accountNumber}`}
        >
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className={TH}>Date</th>
                  <th className={TH}>Description</th>
                  <th className={TH}>Debit</th>
                  <th className={TH}>Credit</th>
                  <th className={TH}>Balance</th>
                </tr>
              </thead>
              <tbody>
                {statement.entries.map((entry: Row) => (
                  <tr key={entry.id} className="border-t">
                    <td className={TD}>{date(entry.date)}</td>
                    <td className={TD}>{entry.description}</td>
                    <td className={TD}>
                      {entry.debit ? money(entry.debit) : "—"}
                    </td>
                    <td className={TD}>
                      {entry.credit ? money(entry.credit) : "—"}
                    </td>
                    <td className={`${TD} font-semibold`}>
                      {money(entry.balance)}
                    </td>
                  </tr>
                ))}
                {!statement.entries.length && (
                  <tr>
                    <td colSpan={5} className="p-8 text-center text-slate-400">
                      No posted transactions in this date range.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="mt-4 flex justify-end text-lg">
            <span className="mr-5">Closing balance</span>
            <strong>{money(statement.closingBalance)}</strong>
          </div>
        </Card>
      )}
    </Page>
  );
}

function CustomerStatementsOld() {
  const now = new Date();
  const localDate = (value: Date) =>
    `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  const [bills, setBills] = useState<Row[]>([]);
  const [accountId, setAccountId] = useState("");
  const [from, setFrom] = useState(
    localDate(new Date(now.getFullYear(), now.getMonth(), 1)),
  );
  const [to, setTo] = useState(localDate(now));
  const [statement, setStatement] = useState<Row | null>(null);
  const [loadingAccounts, setLoadingAccounts] = useState(true);
  const [loadingStatement, setLoadingStatement] = useState(false);
  const [reconcilingBalance, setReconcilingBalance] = useState(false);
  const [error, setError] = useState("");
  const actor = getSessionUser();
  const canReconcileBalance = Boolean(
    actor?.roles.some((role) => ["SYSTEM_ADMIN", "FINANCE_MANAGER"].includes(role)),
  );
  const accounts = useMemo(
    () =>
      Array.from(
        new Map(bills.map((bill) => [String(bill.accountId), bill])).values(),
      ),
    [bills],
  );
  useEffect(() => {
    api
      .listBills()
      .then((rows) => {
        setBills(rows);
        if (rows[0]) setAccountId(String(rows[0].accountId));
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoadingAccounts(false));
  }, []);

  async function load(selectedAccountId = accountId) {
    if (!selectedAccountId) return;
    setLoadingStatement(true);
    setError("");
    try {
      setStatement(await api.getCustomerStatement(selectedAccountId, from, to));
    } catch (e: any) {
      setError(e.message);
      setStatement(null);
    } finally {
      setLoadingStatement(false);
    }
  }

  useEffect(() => {
    if (accountId) load(accountId);
  }, [accountId]);

  function printStatement() {
    const cleanup = () => document.body.classList.remove("printing-statement");
    document.body.classList.add("printing-statement");
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
  }

  function exportStatement() {
    if (!statement) return;
    const rows = [
      {
        Date: from,
        Description: "Opening balance",
        Debit: 0,
        Credit: 0,
        Balance: statement.openingBalance,
      },
      ...statement.entries.map((entry: Row) => ({
        Date: entry.date,
        Description: entry.description,
        Debit: entry.debit,
        Credit: entry.credit,
        Balance: entry.balance,
      })),
      {
        Date: to,
        Description: "Period totals",
        Debit: statement.totalDebits,
        Credit: statement.totalCredits,
        Balance: "",
      },
      {
        Date: to,
        Description: "Closing balance",
        Debit: 0,
        Credit: 0,
        Balance: statement.closingBalance,
      },
    ];
    exportExcel(
      `statement-${statement.account.accountNumber}-${from}-to-${to}.xlsx`,
      "Statement",
      rows,
    );
  }

  async function reconcileBalance() {
    if (!statement || !canReconcileBalance || reconcilingBalance) return;
    const accountNumber = String(statement.account.accountNumber);
    setReconcilingBalance(true);
    setError("");
    try {
      const preview = await api.previewAccountBalanceReconciliation(accountNumber);
      if (preview.balanced) {
        await Swal.fire({
          icon: "info",
          title: "Balance is already reconciled",
          text: `${accountNumber} already agrees with its posted ledger at ${money(preview.calculatedBalance)}.`,
          confirmButtonText: "Close",
        });
        await load(accountId);
        return;
      }

      const confirmation = await Swal.fire({
        icon: "warning",
        title: "Reconcile stored account balance?",
        text: `${accountNumber}: change the stored balance from ${money(preview.storedBalance)} to the verified ledger balance of ${money(preview.calculatedBalance)}. Variance: ${money(preview.variance)}.`,
        input: "textarea",
        inputLabel: "Reconciliation reason (required)",
        inputPlaceholder: "Explain why the stored balance should be aligned to the posted ledger…",
        inputAttributes: { maxlength: "1000", "aria-label": "Reconciliation reason" },
        inputValidator: (value) =>
          String(value ?? "").trim().length < 10
            ? "Enter a clear reason of at least 10 characters."
            : undefined,
        showCancelButton: true,
        confirmButtonText: "Reconcile balance",
        cancelButtonText: "Cancel",
        reverseButtons: true,
      });
      if (!confirmation.isConfirmed) return;

      await api.reconcileAccountBalance(accountNumber, String(confirmation.value).trim());
      await load(accountId);
      await Swal.fire({
        icon: "success",
        title: "Balance reconciled",
        text: `${accountNumber} now agrees with its posted ledger. The correction was added to the reconciliation audit history.`,
        confirmButtonText: "Done",
      });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setReconcilingBalance(false);
    }
  }

  return (
    <Page
      className="statement-print-page"
      title="Customer statements"
      subtitle="A reconciled record of opening balance, charges, payments and closing balance"
      actions={
        <>
          <Button
            tone="slate"
            disabled={!statement || loadingStatement}
            onClick={printStatement}
          >
            Print / Save PDF
          </Button>
          <Button
            tone="slate"
            disabled={!statement || loadingStatement}
            onClick={exportStatement}
          >
            Export Excel
          </Button>
        </>
      }
    >
      {error && <Notice>{error}</Notice>}
      <Card className="statement-screen-filters mb-4">
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="Customer account">
            <SearchableSelect
              className={INPUT}
              disabled={loadingAccounts}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            >
              <option value="">
                {loadingAccounts ? "Loading accounts..." : "Select account"}
              </option>
              {accounts.map((bill: Row) => (
                <option key={bill.accountId} value={bill.accountId}>
                  {bill.account.accountNumber} · {bill.customerName}
                </option>
              ))}
            </SearchableSelect>
          </Field>
          <Field label="From">
            <DateInput
              className={INPUT}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </Field>
          <Field label="To">
            <DateInput
              className={INPUT}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </Field>
          <div className="flex items-end">
            <Button
              className="w-full"
              onClick={() => load()}
              disabled={!accountId || loadingStatement}
            >
              {loadingStatement ? "Loading statement..." : "Load statement"}
            </Button>
          </div>
        </div>
      </Card>
      {loadingStatement && !statement ? (
        <Card>
          <Spinner />
        </Card>
      ) : (
        statement && (
          <Card className="statement-print-document">
            <div className="border-b border-slate-200 pb-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <img
                  src="/samdamte-water-logo-print.png"
                  alt="Samdamte Water Utility Management"
                  className="statement-brand-logo h-auto w-[260px] max-w-[55%] object-contain"
                />
                <div className="text-right">
                  <div className="text-xl font-bold text-slate-900">
                    CUSTOMER STATEMENT
                  </div>
                  <div className="mt-1 text-sm text-slate-500">
                    {date(`${from}T00:00:00.000Z`)} –{" "}
                    {date(`${to}T00:00:00.000Z`)}
                  </div>
                </div>
              </div>
              <div className="mt-5 grid gap-4 text-sm md:grid-cols-2">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                    Customer
                  </div>
                  <div className="mt-1 text-lg font-bold text-slate-900">
                    {statement.account.customerName}
                  </div>
                  <div>Account {statement.account.accountNumber}</div>
                  <div>{statement.account.property?.physicalAddress}</div>
                </div>
                <div className="md:text-right">
                  <div>
                    <span className="text-slate-500">Category:</span>{" "}
                    {statement.account.category?.categoryName ?? "—"}
                  </div>
                  <div>
                    <span className="text-slate-500">Zone:</span>{" "}
                    {statement.account.property?.zone?.zoneName ?? "—"}
                  </div>
                  <div>
                    <span className="text-slate-500">Account status:</span>{" "}
                    {pretty(statement.account.accountStatus)}
                  </div>
                </div>
              </div>
            </div>
            <div className="my-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Kpi
                label="Opening balance"
                value={money(statement.openingBalance)}
              />
              <Kpi
                label="Period debits"
                value={money(statement.totalDebits)}
                tone="text-red-700"
              />
              <Kpi
                label="Period credits"
                value={money(statement.totalCredits)}
                tone="text-emerald-700"
              />
              <Kpi
                label="Closing balance"
                value={money(statement.closingBalance)}
                tone="text-aqua-700"
              />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px]">
                <thead>
                  <tr>
                    <th className={TH}>Date</th>
                    <th className={TH}>Description / reference</th>
                    <th className={`${TH} text-right`}>Debit</th>
                    <th className={`${TH} text-right`}>Credit</th>
                    <th className={`${TH} text-right`}>Balance</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-t bg-slate-50">
                    <td className={TD}>{date(`${from}T00:00:00.000Z`)}</td>
                    <td className={`${TD} font-semibold text-slate-800`}>
                      Balance brought forward
                    </td>
                    <td className={`${TD} text-right`}>—</td>
                    <td className={`${TD} text-right`}>—</td>
                    <td className={`${TD} text-right font-bold`}>
                      {money(statement.openingBalance)}
                    </td>
                  </tr>
                  {statement.entries.map((entry: Row) => (
                    <tr key={entry.id} className="border-t">
                      <td className={TD}>{date(entry.date)}</td>
                      <td className={TD}>{entry.description}</td>
                      <td className={`${TD} text-right`}>
                        {entry.debit ? money(entry.debit) : "—"}
                      </td>
                      <td className={`${TD} text-right`}>
                        {entry.credit ? money(entry.credit) : "—"}
                      </td>
                      <td className={`${TD} text-right font-semibold`}>
                        {money(entry.balance)}
                      </td>
                    </tr>
                  ))}
                  {!statement.entries.length && (
                    <tr>
                      <td
                        colSpan={5}
                        className="p-8 text-center text-slate-500"
                      >
                        No transactions occurred during this period. The closing
                        balance is the balance brought forward.
                      </td>
                    </tr>
                  )}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-300 bg-slate-50">
                    <td
                      colSpan={2}
                      className={`${TD} font-bold text-slate-800`}
                    >
                      Period totals
                    </td>
                    <td className={`${TD} text-right font-bold`}>
                      {money(statement.totalDebits)}
                    </td>
                    <td className={`${TD} text-right font-bold`}>
                      {money(statement.totalCredits)}
                    </td>
                    <td className={`${TD} text-right font-bold text-aqua-700`}>
                      {money(statement.closingBalance)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4 text-sm">
              <span className="text-slate-500">
                Opening balance + debits − credits = closing balance
              </span>
              <div className="text-lg">
                <span className="mr-4">Amount due / (credit)</span>
                <strong
                  className={
                    Number(statement.closingBalance) > 0
                      ? "text-red-700"
                      : "text-emerald-700"
                  }
                >
                  {money(statement.closingBalance)}
                </strong>
              </div>
            </div>
          </Card>
        )
      )}
    </Page>
  );
}

export function CustomerStatements() {
  const { enabled: privacyMode } = usePrivacyMode();
  const now = new Date();
  const localDate = (value: Date) =>
    `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  const [savedSelection] = useState<{ accountId: string; from: string; to: string }>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem("aquaflow_customer_statement_selection") ?? "{}");
      return {
        accountId: String(stored.accountId ?? ""),
        from: String(stored.from ?? ""),
        to: String(stored.to ?? ""),
      };
    } catch {
      return { accountId: "", from: "", to: "" };
    }
  });
  const [accounts, setAccounts] = useState<Row[]>([]);
  const [accountId, setAccountId] = useState(savedSelection.accountId);
  const [from, setFrom] = useState(savedSelection.from);
  const [to, setTo] = useState(savedSelection.to);
  const [statement, setStatement] = useState<Row | null>(null);
  const [loadingAccounts, setLoadingAccounts] = useState(true);
  const [searchingAccounts, setSearchingAccounts] = useState(false);
  const [accountSearch, setAccountSearch] = useState("");
  const accountRequest = useRef(0);
  const [loadingStatement, setLoadingStatement] = useState(false);
  const [reconcilingBalance, setReconcilingBalance] = useState(false);
  const [error, setError] = useState("");
  const actor = getSessionUser();
  const canCorrectStatements = Boolean(actor?.roles.includes("SYSTEM_ADMIN"));
  const canReconcileBalance = Boolean(
    actor?.roles.some((role) => ["SYSTEM_ADMIN", "FINANCE_MANAGER"].includes(role)),
  );
  useEffect(() => {
    const requestId = ++accountRequest.current;
    const timer = window.setTimeout(async () => {
      if (loadingAccounts) setLoadingAccounts(true);
      else setSearchingAccounts(true);
      try {
        const [matches, restored] = await Promise.all([
          api.listAccounts(accountSearch, 75),
          !accountSearch && savedSelection.accountId
            ? api.listAccounts("", 1, savedSelection.accountId)
            : Promise.resolve([]),
        ]);
        if (requestId !== accountRequest.current) return;
        setAccounts((current) => {
          const selectedAccount = current.find((account: Row) => String(account.accountId) === accountId);
          const unique = new Map<string, Row>();
          [...restored, ...(selectedAccount ? [selectedAccount] : []), ...matches].forEach((account: Row) =>
            unique.set(String(account.accountId), account),
          );
          return Array.from(unique.values());
        });
        if (!accountId && restored[0]) setAccountId(String(restored[0].accountId));
        setError("");
      } catch (e: any) {
        if (requestId === accountRequest.current) setError(e.message);
      } finally {
        if (requestId === accountRequest.current) {
          setLoadingAccounts(false);
          setSearchingAccounts(false);
        }
      }
    }, accountSearch ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [accountSearch]);
  useEffect(() => {
    localStorage.setItem("aquaflow_customer_statement_selection", JSON.stringify({ accountId, from, to }));
  }, [accountId, from, to]);

  async function load(selectedAccountId = accountId) {
    if (!selectedAccountId) return;
    setLoadingStatement(true);
    setError("");
    try {
      setStatement(await api.getCustomerStatement(selectedAccountId, from, to));
    } catch (e: any) {
      setError(e.message);
      setStatement(null);
    } finally {
      setLoadingStatement(false);
    }
  }

  useEffect(() => {
    if (!loadingAccounts && accountId) load(accountId);
  }, [accountId, loadingAccounts]);

  function printStatement() {
    const cleanup = () => document.body.classList.remove("printing-statement");
    document.body.classList.add("printing-statement");
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
  }

  function exportStatement() {
    if (!statement) return;
    const rows = [
      {
        "#": "",
        Date: from,
        Particulars: "Opening balance",
        Reference: "",
        Period: "",
        Details: "",
        Credits: 0,
        Debits: 0,
        Balance: statement.openingBalance,
      },
      ...statement.entries.map((entry: Row, index: number) => ({
        "#": index + 1,
        Date: entry.date,
        Particulars: entry.particulars,
        Reference: entry.reference,
        Period: entry.period,
        Details: entry.details,
        Credits: entry.credit,
        Debits: entry.debit,
        Balance: entry.balance,
      })),
      {
        "#": "",
        Date: to,
        Particulars: "Total",
        Reference: "",
        Period: "",
        Details: "",
        Credits: statement.totalCredits,
        Debits: statement.totalDebits,
        Balance: statement.closingBalance,
      },
    ];
    exportExcel(
      privacyMode ? `statement-demo-${from}-to-${to}.xlsx` : `statement-${statement.account.accountNumber}-${from}-to-${to}.xlsx`,
      "Statement",
      rows,
    );
  }

  async function reconcileBalance() {
    if (!statement || !canReconcileBalance || reconcilingBalance) return;
    const accountNumber = String(statement.account.accountNumber);
    setReconcilingBalance(true);
    setError("");
    try {
      const preview = await api.previewAccountBalanceReconciliation(accountNumber);
      if (preview.balanced) {
        await Swal.fire({
          icon: "info",
          title: "Balance is already reconciled",
          text: `${accountNumber} already agrees with its posted ledger at ${money(preview.calculatedBalance)}.`,
          confirmButtonText: "Close",
        });
        await load(accountId);
        return;
      }

      const confirmation = await Swal.fire({
        icon: "warning",
        title: "Reconcile stored account balance?",
        text: `${accountNumber}: change the stored balance from ${money(preview.storedBalance)} to the verified ledger balance of ${money(preview.calculatedBalance)}. Variance: ${money(preview.variance)}.`,
        input: "textarea",
        inputLabel: "Reconciliation reason (required)",
        inputPlaceholder: "Explain why the stored balance should be aligned to the posted ledger...",
        inputAttributes: { maxlength: "1000", "aria-label": "Reconciliation reason" },
        inputValidator: (value) =>
          String(value ?? "").trim().length < 10
            ? "Enter a clear reason of at least 10 characters."
            : undefined,
        showCancelButton: true,
        confirmButtonText: "Reconcile balance",
        cancelButtonText: "Cancel",
        reverseButtons: true,
      });
      if (!confirmation.isConfirmed) return;

      await api.reconcileAccountBalance(accountNumber, String(confirmation.value).trim());
      await load(accountId);
      await Swal.fire({
        icon: "success",
        title: "Balance reconciled",
        text: `${accountNumber} now agrees with its posted ledger. The correction was added to the reconciliation audit history.`,
        confirmButtonText: "Done",
      });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setReconcilingBalance(false);
    }
  }

  const printedAt = new Date();
  const utilityAddress = statement
    ? [
        statement.utility.physicalAddress,
        statement.utility.postalAddress,
        statement.utility.postalCode,
      ]
        .filter(Boolean)
        .join(", ")
    : "";
  const balanceVariance = statement
    ? Number(statement.closingBalance) - Number(statement.currentBalance)
    : 0;
  const statementPeriodLabel = !from && !to
    ? "Complete account history"
    : `${from ? date(`${from}T00:00:00.000Z`) : "Account opening"} - ${to ? date(`${to}T00:00:00.000Z`) : "Present"}`;
  function useThisMonth() {
    setFrom(localDate(new Date(now.getFullYear(), now.getMonth(), 1)));
    setTo(localDate(now));
  }
  function useLastThirtyDays() {
    const start = new Date(now);
    start.setDate(start.getDate() - 30);
    setFrom(localDate(start));
    setTo(localDate(now));
  }
  const statementSkeleton = (
    <section className="statement-screen-loader overflow-hidden rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-label="Loading customer statement" aria-busy="true">
      <div className="flex items-center justify-between border-b-[3px] border-slate-200 pb-5"><div className="h-16 w-64 animate-pulse rounded-xl bg-slate-100" /><div className="space-y-2"><div className="h-3 w-56 animate-pulse rounded bg-slate-100" /><div className="h-3 w-44 animate-pulse rounded bg-slate-100" /><div className="h-3 w-48 animate-pulse rounded bg-slate-100" /></div></div>
      <div className="mx-auto my-5 h-6 w-56 animate-pulse rounded bg-slate-200" />
      <div className="grid gap-8 border-b border-slate-200 pb-5 md:grid-cols-2">{[0, 1].map((column) => <div key={column} className="space-y-3">{["w-3/4", "w-2/3", "w-4/5", "w-1/2"].map((width, index) => <div key={index} className={`h-3 ${width} animate-pulse rounded bg-slate-100`} />)}</div>)}</div>
      <div className="mt-5 overflow-hidden rounded-lg border border-slate-100"><div className="grid grid-cols-[60px_120px_1.3fr_1fr_2fr_120px_120px_130px] gap-3 bg-slate-50 px-4 py-3">{Array.from({ length: 8 }, (_, index) => <div key={index} className="h-3 animate-pulse rounded bg-slate-200" />)}</div>{Array.from({ length: 6 }, (_, row) => <div key={row} className="grid grid-cols-[60px_120px_1.3fr_1fr_2fr_120px_120px_130px] gap-3 border-t border-slate-100 px-4 py-4">{Array.from({ length: 8 }, (_, index) => <div key={index} className={`h-3 animate-pulse rounded ${index === 4 ? "bg-slate-100" : "bg-slate-200"}`} />)}</div>)}</div>
      <div className="mt-5 flex items-center justify-center gap-3 text-sm font-semibold text-slate-500"><span className="h-5 w-5 animate-spin rounded-full border-2 border-sky-200 border-t-sky-700" />Preparing the reconciled ledger…</div>
    </section>
  );

  return (
    <Page
      className="statement-print-page"
      title="Customer statements"
      subtitle="A reconciled record of opening balance, charges, payments and closing balance"
      actions={
        <>
          <Button
            tone="slate"
            disabled={!statement || loadingStatement}
            onClick={printStatement}
          >
            Print / Save PDF
          </Button>
          <Button
            tone="slate"
            disabled={!statement || loadingStatement}
            onClick={exportStatement}
          >
            Export Excel
          </Button>
        </>
      }
    >
      {error && <Notice>{error}</Notice>}
      <Card className="statement-screen-filters mb-4">
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="Customer account">
            <SearchableSelect
              className={INPUT}
              disabled={loadingAccounts || loadingStatement}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              onSearchQuery={setAccountSearch}
            >
              <option value="">
                {loadingAccounts ? "Loading accounts..." : searchingAccounts ? "Searching accounts..." : "Select account"}
              </option>
              {accounts.map((account: Row) => (
                <option key={account.accountId} value={account.accountId}>
                  {privacyMode ? maskIdentifier(account.accountNumber) : account.accountNumber} - {privacyMode ? "Customer masked for demo" : account.customer.organizationName ||
                    [account.customer.firstName, account.customer.middleName, account.customer.lastName]
                      .filter(Boolean)
                      .join(" ")}
                </option>
              ))}
            </SearchableSelect>
          </Field>
          <Field label="From">
            <DateInput
              className={INPUT}
              disabled={loadingStatement}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </Field>
          <Field label="To">
            <DateInput
              className={INPUT}
              disabled={loadingStatement}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </Field>
          <div className="flex items-end">
            <Button
              className="flex w-full items-center justify-center gap-2"
              onClick={() => load()}
              disabled={!accountId || loadingStatement}
            >
              {loadingStatement && (
                <span
                  className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
                  aria-hidden
                />
              )}
              {loadingStatement ? "Loading statement..." : "Load statement"}
            </Button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs">
          <span className="mr-1 font-semibold text-slate-500">Quick range:</span>
          <button type="button" disabled={loadingStatement} onClick={() => { setFrom(""); setTo(""); }} className={`rounded-lg border px-3 py-1.5 font-semibold ${!from && !to ? "border-aqua-200 bg-aqua-50 text-aqua-700" : "border-slate-200 text-slate-600 hover:bg-slate-50"}`}>Full history</button>
          <button type="button" disabled={loadingStatement} onClick={useThisMonth} className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold text-slate-600 hover:bg-slate-50">This month</button>
          <button type="button" disabled={loadingStatement} onClick={useLastThirtyDays} className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold text-slate-600 hover:bg-slate-50">Last 30 days</button>
          <span className="ml-auto text-slate-400">Leave either date blank for an open-ended range.</span>
        </div>
      </Card>

      {statement && Math.abs(balanceVariance) >= 0.01 && (
        <div className="statement-screen-filters mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="alert">
          <svg className="mt-0.5 h-5 w-5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 3 2.5 20h19z" /><path d="M12 9v5m0 3h.01" /></svg>
          <div className="min-w-0 flex-1"><div className="font-bold">Account balance reconciliation required</div><div className="mt-0.5">The statement ledger closes at {money(statement.closingBalance)}, while the stored account balance is {money(statement.currentBalance)}. Variance: {money(balanceVariance)}.</div></div>
          {canReconcileBalance ? (
            <Button tone="slate" disabled={reconcilingBalance || loadingStatement} onClick={reconcileBalance}>
              {reconcilingBalance ? "Checking ledger…" : "Review & reconcile"}
            </Button>
          ) : (
            <span className="rounded-lg border border-amber-300 bg-white/70 px-3 py-2 text-xs font-semibold">Finance Manager or System Administrator required</span>
          )}
        </div>
      )}

      {loadingAccounts || (loadingStatement && !statement) ? (
        statementSkeleton
      ) : (
        statement && (
          <Card className="statement-print-document relative">
            {loadingStatement && (
              <div className="statement-loading-overlay pointer-events-none absolute inset-x-0 top-0 z-20 overflow-hidden rounded-t-2xl border-b border-sky-100 bg-white/95 px-4 py-2.5 shadow-sm backdrop-blur-sm">
                <div className="flex items-center justify-center gap-3 font-semibold text-slate-700">
                  <span
                    className="h-4 w-4 animate-spin rounded-full border-2 border-sky-200 border-t-sky-700"
                    aria-hidden
                  />
                  Refreshing the selected statement…
                </div>
                <div className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-sky-100"><div className="h-full w-1/3 animate-pulse rounded-full bg-sky-600" /></div>
              </div>
            )}

            <div className="statement-letterhead grid items-center gap-5 border-b-[3px] border-aqua-800 pb-4 md:grid-cols-[1fr_300px]">
              <img
                src={privacyMode ? "/zevra-demo-logo.png" : "/samdamte-water-logo-print.png"}
                alt={privacyMode ? "Zevra Holdings Ltd demo branding" : statement.utility.name}
                className="statement-brand-logo h-auto max-h-32 w-full max-w-[300px] object-contain object-left"
              />
              <div className="statement-utility-contact border-l border-slate-300 pl-5 text-sm leading-6">
                {statement.utility.phone && (
                  <div>
                    <strong>Tel:</strong> {statement.utility.phone}
                    {statement.utility.secondaryPhone
                      ? ` / ${statement.utility.secondaryPhone}`
                      : ""}
                  </div>
                )}
                {statement.utility.email && (
                  <div>
                    <strong>Email:</strong> {statement.utility.email}
                  </div>
                )}
                {utilityAddress && (
                  <div>
                    <strong>Address:</strong> {utilityAddress}
                  </div>
                )}
                <div className="mt-1 text-xs text-slate-500">
                  <strong>Printed:</strong> {printedAt.toLocaleString()}
                </div>
              </div>
            </div>

            <h2 className="statement-title my-3 text-center text-2xl font-black uppercase tracking-wide text-slate-950">
              Account Statement
            </h2>

            <div className="statement-account-grid my-2 grid gap-x-12 gap-y-1 text-sm md:grid-cols-2 [&_strong]:whitespace-nowrap">
              <div className="grid grid-cols-[130px_1fr] gap-y-1">
                <strong>To:</strong>
                <span>{privacyMode ? maskName(statement.account.customerName) : statement.account.customerName}</span>
                <strong>Mobile:</strong>
                <span>{privacyMode ? maskPhone(statement.account.phone) : statement.account.phone || "-"}</span>
                <strong>Email:</strong>
                <span>{privacyMode ? maskEmail(statement.account.email) : statement.account.email || "-"}</span>
                <strong className="whitespace-nowrap">Acc status:</strong>
                <span>{pretty(statement.account.status)}</span>
                <strong>Meter No.:</strong>
                <span>{statement.account.meterNumber || "-"}</span>
              </div>
              <div className="grid grid-cols-[130px_1fr] gap-y-1">
                <strong>Account:</strong>
                <span>{privacyMode ? maskIdentifier(statement.account.accountNumber) : statement.account.accountNumber}</span>
                <strong>Zone:</strong>
                <span>{statement.account.zone || "-"}</span>
                <strong>Route:</strong>
                <span>{statement.account.route || "-"}</span>
                <strong>Tariff:</strong>
                <span>
                  {statement.account.tariff ||
                    statement.account.category ||
                    "-"}
                </span>
              </div>
            </div>

            <div className="statement-period mb-3 flex flex-wrap justify-between gap-2 border-y border-slate-200 py-2 text-xs">
              <span>
                <strong>Statement period:</strong>{" "}
                {statementPeriodLabel}
              </span>
              {statement.account.address && (
                <span>
                  <strong>Service address:</strong> {privacyMode ? maskAddress(statement.account.address) : statement.account.address}
                </span>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className={`statement-ledger w-full table-fixed ${canCorrectStatements ? "min-w-[1280px]" : "min-w-[1080px]"}`}>
                <colgroup>
                  <col className="w-[48px]" />
                  <col className="w-[120px]" />
                  <col className="w-[190px]" />
                  <col className="w-[135px]" />
                  <col className="w-[285px]" />
                  <col className="w-[110px]" />
                  <col className="w-[110px]" />
                  <col className="w-[125px]" />
                  {canCorrectStatements && <col className="statement-correction-actions w-[220px]" />}
                </colgroup>
                <thead>
                  <tr>
                    <th className={TH}>#</th>
                    <th className={TH}>Date</th>
                    <th className={TH}>Particulars</th>
                    <th className={TH}>Period</th>
                    <th className={TH}>Details</th>
                    <th className={`${TH} text-right`}>Credits</th>
                    <th className={`${TH} text-right`}>Debits</th>
                    <th className={`${TH} text-right`}>Balance</th>
                    {canCorrectStatements && <th className={`${TH} statement-correction-actions text-right`}>Correction</th>}
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-slate-300">
                    <td className={TD} />
                    <td className={TD} />
                    <td className={`${TD} font-bold`} colSpan={3}>
                      Opening balance
                    </td>
                    <td className={`${TD} text-right`}>-</td>
                    <td className={`${TD} text-right`}>-</td>
                    <td className={`${TD} text-right font-bold`}>
                      {money(statement.openingBalance)}
                    </td>
                    {canCorrectStatements && <td className="statement-correction-actions" />}
                  </tr>
                  {statement.entries.map((entry: Row, index: number) => (
                    <tr
                      key={entry.id}
                      className="border-b border-slate-200 align-top"
                    >
                      <td className={TD}>{index + 1}</td>
                      <td className={`${TD} whitespace-nowrap`}>
                        {date(entry.date)}
                      </td>
                      <td className={TD}>
                        <div className="font-semibold">{entry.particulars}</div>
                        <div className="text-xs text-slate-500">
                          {entry.reference}
                        </div>
                      </td>
                      <td className={`${TD} whitespace-nowrap`}>
                        {entry.period || "-"}
                      </td>
                      <td className={`${TD} whitespace-normal break-words leading-6`}>
                        {entry.details || "-"}
                      </td>
                      <td className={`${TD} whitespace-nowrap text-right`}>
                        {entry.credit ? money(entry.credit) : "-"}
                      </td>
                      <td className={`${TD} whitespace-nowrap text-right`}>
                        {entry.debit ? money(entry.debit) : "-"}
                      </td>
                      <td
                        className={`${TD} whitespace-nowrap text-right font-semibold`}
                      >
                        {money(entry.balance)}
                      </td>
                      {canCorrectStatements && <td className={`${TD} statement-correction-actions whitespace-nowrap text-right`}>
                        {entry.sourceType === "DISCONNECTION" && entry.hasReading ? (
                          <Link to={`/billing/reading-corrections?disconnectionPostingId=${encodeURIComponent(String(entry.sourceId))}`} className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-bold text-sky-700 transition hover:bg-sky-100">Correct reading</Link>
                        ) : entry.sourceType === "METER_REPLACEMENT" && entry.hasReading ? (
                          <Link to={`/billing/reading-corrections?replacementId=${encodeURIComponent(String(entry.sourceId))}`} className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-bold text-sky-700 transition hover:bg-sky-100">Correct reading</Link>
                        ) : entry.sourceType === "BILL" ? <div className="flex justify-end gap-1.5">
                          {entry.hasReading && <Link to={`/billing/reading-corrections?billId=${encodeURIComponent(String(entry.billId))}&billNumber=${encodeURIComponent(String(entry.reference ?? ""))}`} className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-bold text-sky-700 transition hover:bg-sky-100">Correct reading</Link>}
                          <Link to={`/billing/adjustments?billId=${encodeURIComponent(String(entry.billId))}`} className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-bold text-amber-700 transition hover:bg-amber-100">Adjust / cancel</Link>
                        </div> : <span className="text-slate-300">—</span>}
                      </td>}
                    </tr>
                  ))}
                  {!statement.entries.length && (
                    <tr>
                      <td
                        colSpan={canCorrectStatements ? 9 : 8}
                        className="p-8 text-center text-slate-500"
                      >
                        No posted transactions in this date range. The closing
                        balance equals the opening balance.
                      </td>
                    </tr>
                  )}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-900">
                    <td
                      colSpan={5}
                      className={`${TD} text-right text-base font-black`}
                    >
                      Total
                    </td>
                    <td
                      className={`${TD} whitespace-nowrap text-right font-black`}
                    >
                      {money(statement.totalCredits)}
                    </td>
                    <td
                      className={`${TD} whitespace-nowrap text-right font-black`}
                    >
                      {money(statement.totalDebits)}
                    </td>
                    <td
                      className={`${TD} whitespace-nowrap text-right font-black`}
                    >
                      {money(statement.closingBalance)}
                    </td>
                    {canCorrectStatements && <td className="statement-correction-actions" />}
                  </tr>
                </tfoot>
              </table>
            </div>
            <div className="statement-balance-forward mt-5 flex justify-end">
              <div className="min-w-[310px] border-t-2 border-slate-900 pt-2 text-right text-lg">
                <strong className="mr-10">Balance B/F</strong>
                <strong>{money(statement.closingBalance)}</strong>
              </div>
            </div>
            <div className="statement-footer mt-10 border-t border-slate-300 pt-3 text-center text-xs text-slate-500">
              {/* This statement is generated from posted bills and payments in the utility ledger. */}
              We make it safe because water is life
            </div>
          </Card>
        )
      )}
    </Page>
  );
}

export function BillNotifications() {
  const [searchParams] = useSearchParams();
  const [cycles, setCycles] = useState<Row[]>([]);
  const [groups, setGroups] = useState<Row[]>([]);
  const [groupId, setGroupId] = useState(searchParams.get("billingPeriodGroupId") ?? "");
  const [cycleId, setCycleId] = useState(searchParams.get("billingCycleId") ?? "");
  const [channels, setChannels] = useState<string[]>(["SMS", "APP"]);
  const [bills, setBills] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [billStatus, setBillStatus] = useState("");
  const [billingCategory, setBillingCategory] = useState(searchParams.get("billingCategory") ?? "");
  const [notificationStatus, setNotificationStatus] = useState(searchParams.get("notificationStatus") ?? "NOT_SENT");
  const [batchSize, setBatchSize] = useState("2000");
  const [selectedBillIds, setSelectedBillIds] = useState<string[]>([]);
  const [loadingCycles, setLoadingCycles] = useState(true);
  const [loadingBills, setLoadingBills] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [sendingBillId, setSendingBillId] = useState("");
  function notificationBillFilters(searchValue = "") {
    return {
      ...(searchValue
        ? { ...(groupId ? { billingPeriodGroupId: groupId } : {}), search: searchValue }
        : groupId
          ? { billingPeriodGroupId: groupId }
          : { billingCycleId: cycleId }),
      ...(billStatus ? { status: billStatus } : {}),
      ...(billingCategory ? { billingCategory } : {}),
      ...(notificationStatus ? { notificationStatus } : {}),
      notificationEligible: "true",
      limit: "10000",
    };
  }
  useEffect(() => {
    let active = true;
    setLoadingCycles(true);
    Promise.all([api.listBillingCycles(), api.listBillingPeriodGroups()])
      .then(([rows, periodGroups]) => {
        if (!active) return;
        const customerBillingCycles = rows.filter((cycle: Row) =>
          cycle.cycleType !== "METER_REPLACEMENT" &&
          !String(cycle.cycleCode ?? "").toUpperCase().startsWith("MR-"),
        );
        setCycles(rows);
        setGroups(periodGroups);
        const requestedGroupIsVisible = periodGroups.some(
          (group: Row) => String(group.billingPeriodGroupId) === groupId,
        );
        if (requestedGroupIsVisible) {
          setCycleId("");
          return;
        }
        setGroupId("");
        const requestedCycleIsVisible = customerBillingCycles.some(
          (cycle: Row) => String(cycle.billingCycleId) === cycleId,
        );
        if (requestedCycleIsVisible) return;

        const now = new Date();
        const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
        const currentGroup = periodGroups.find((group: Row) => {
          const start = String(group.periodStart ?? "").slice(0, 10);
          const end = String(group.periodEnd ?? "").slice(0, 10);
          return start <= today && today <= end;
        });
        if (currentGroup) {
          setGroupId(String(currentGroup.billingPeriodGroupId));
          setCycleId("");
        } else {
          setCycleId(customerBillingCycles[0] ? String(customerBillingCycles[0].billingCycleId) : "");
        }
      })
      .catch((e) => active && setError(e.message))
      .finally(() => active && setLoadingCycles(false));
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let active = true;
    setSelectedBillIds([]);
    const globalSearch = appliedSearch;
    if (!groupId && !cycleId && !globalSearch) {
      setBills([]);
      setLoadingBills(false);
      return () => { active = false; };
    }
    setLoadingBills(true);
    setError("");
    const timer = window.setTimeout(() => {
      api.listBills(notificationBillFilters(globalSearch))
        .then((rows) => active && setBills(rows.filter((bill: Row) =>
          Boolean(groupId) || (
            bill.billingCycle?.cycleType !== "METER_REPLACEMENT" &&
            !String(bill.billingCycle?.cycleCode ?? "").toUpperCase().startsWith("MR-")
          ),
        )))
        .catch((e) => active && setError(e.message))
        .finally(() => active && setLoadingBills(false));
    }, globalSearch ? 250 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [groupId, cycleId, appliedSearch, billStatus, billingCategory, notificationStatus]);
  async function send() {
    if (!selectedBillIds.length) return;
    const confirmation = await Swal.fire({
      icon: "question",
      title: "Queue bill notifications?",
      html: `
        <div style="margin-top:4px;text-align:left;color:#475569">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px">
            <div style="border:1px solid #e2e8f0;border-radius:12px;background:#f8fafc;padding:12px">
              <div style="font-size:12px;color:#64748b">SELECTED BILLS</div>
              <div style="margin-top:3px;font-size:21px;font-weight:700;color:#0f172a">${selectedBillIds.length.toLocaleString()}</div>
            </div>
            <div style="border:1px solid #bae6fd;border-radius:12px;background:#f0f9ff;padding:12px">
              <div style="font-size:12px;color:#0369a1">CHANNELS</div>
              <div style="margin-top:3px;font-size:16px;font-weight:700;color:#075985">${channels.join(" + ")}</div>
            </div>
          </div>
          <div style="border:1px solid #a7f3d0;border-radius:12px;background:#ecfdf5;padding:12px;color:#047857">
            <strong>Queue only:</strong> No SMS or app message will be sent now. Delivery starts only when you process the delivery queue.
          </div>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: "Queue notifications",
      cancelButtonText: "Go back",
      confirmButtonColor: "#0369a1",
      cancelButtonColor: "#64748b",
      reverseButtons: true,
      focusCancel: true,
      width: 520,
    });
    if (!confirmation.isConfirmed) return;
    try {
      setError("");
      setMessage("");
      setQueueing(true);
      const selectedIdSet = new Set(selectedBillIds);
      const billsByCycle = new Map<string, string[]>();
      for (const bill of bills.filter((item) => selectedIdSet.has(String(item.billId)))) {
        const actualCycleId = String(bill.billingCycleId);
        billsByCycle.set(actualCycleId, [...(billsByCycle.get(actualCycleId) ?? []), String(bill.billId)]);
      }
      const results = await Promise.all(Array.from(billsByCycle, ([billingCycleId, billIds]) =>
        api.sendBillNotifications({ billingCycleId, billIds, channels }),
      ));
      const result = results.reduce((total, item) => ({
        notifications: total.notifications + Number(item.notifications ?? 0),
        bills: total.bills + Number(item.bills ?? 0),
      }), { notifications: 0, bills: 0 });
      setMessage(
        `${result.notifications} notification(s) queued for ${result.bills} bill(s). Open the delivery queue when you are ready to send them.`,
      );
      setSelectedBillIds([]);
      setLoadingBills(true);
      const refreshed = await api.listBills(notificationBillFilters(appliedSearch));
      setBills(refreshed.filter((bill: Row) =>
        Boolean(groupId) || (
          bill.billingCycle?.cycleType !== "METER_REPLACEMENT" &&
          !String(bill.billingCycle?.cycleCode ?? "").toUpperCase().startsWith("MR-")
        ),
      ));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setQueueing(false);
      setLoadingBills(false);
    }
  }
  async function sendNow(bill: Row) {
    if (!channels.length || sendingBillId) return;
      const billId = String(bill.billId);
    setSendingBillId(billId);
    setError("");
    setMessage("");
    try {
      const queued = await api.sendBillNotifications({
        billingCycleId: bill.billingCycleId,
        billIds: [billId],
        channels,
        resend: String(bill.notificationStatus) !== "NOT_SENT",
      });
      if (!queued.notificationIds?.length) throw new Error("No notification was created. Check that the customer has a valid recipient for the selected channel.");
      const result = await api.processNotifications(queued.notificationIds, queued.notificationIds.length);
      const processed = result.processed ?? [];
      const delivered = processed.filter((item: Row) => ["SENT", "DELIVERED"].includes(String(item?.deliveryStatus))).length;
      const failed = processed.filter((item: Row) => item?.deliveryStatus === "FAILED");
      if (!delivered) throw new Error(failed[0]?.failureReason ?? "The notification could not be delivered.");
      setMessage(`${delivered} notification(s) sent immediately for ${bill.billNumber}.`);
      setBills((current) => current.map((item) => String(item.billId) === billId ? { ...item, notificationStatus: "SENT" } : item));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSendingBillId("");
    }
  }
  async function clearNotifications(billIds: string[]) {
    if (!billIds.length || clearing) return;
    const confirmation = await Swal.fire({
      icon: "warning",
      title: billIds.length === 1 ? "Clear this MR notification?" : `Clear ${billIds.length.toLocaleString()} MR notifications?`,
      html: "The selected meter-replacement bills will be marked <strong>Notification not required</strong>. No customer message will be sent.",
      input: "text",
      inputLabel: "Reason",
      inputValue: "Meter replacement notification not required",
      inputValidator: (value) => value.trim().length < 3 ? "Enter a reason" : undefined,
      showCancelButton: true,
      confirmButtonText: "Clear notification",
      cancelButtonText: "Keep notification",
      confirmButtonColor: "#475569",
      reverseButtons: true,
    });
    if (!confirmation.isConfirmed) return;
    try {
      setError("");
      setMessage("");
      setClearing(true);
      const result = await api.clearBillNotifications(billIds, String(confirmation.value).trim());
      const clearedIds = new Set<string>((result.clearedBillIds ?? billIds).map(String));
      setBills((current) => current.map((bill) =>
        clearedIds.has(String(bill.billId)) ? { ...bill, notificationStatus: "NOT_REQUIRED" } : bill,
      ));
      setSelectedBillIds((current) => current.filter((billId) => !clearedIds.has(billId)));
      const historicalDeliveries = Number(result.historicalDeliveriesPreserved ?? 0);
      const skippedAlreadySent = Number(result.skippedAlreadySent ?? 0);
      setMessage(
        `${Number(result.cleared ?? billIds.length).toLocaleString()} meter replacement notification(s) cleared. No message was sent.` +
        (skippedAlreadySent ? ` ${skippedAlreadySent.toLocaleString()} row(s) were skipped because they are already marked as sent.` : "") +
        (historicalDeliveries ? ` ${historicalDeliveries.toLocaleString()} historical delivery record(s) were preserved.` : ""),
      );
    } catch (e: any) {
      setError(e.message);
    } finally {
      setClearing(false);
    }
  }
  const selected = bills.filter((bill) =>
    ["POSTED", "PARTIALLY_PAID", "PAID"].includes(bill.status) &&
    Boolean(bill.readingId ?? bill.reading),
  );
  const filteredBills = useMemo(() => {
    const query = appliedSearch.toLowerCase();
    return selected.filter((bill) => {
      const matchesSearch = !query || [
        bill.billNumber,
        bill.customerName,
        bill.account?.accountNumber,
      ].some((value) => String(value ?? "").toLowerCase().includes(query));
      return matchesSearch &&
        (!billStatus || bill.status === billStatus) &&
        (!notificationStatus ||
          (notificationStatus === "NOT_NOTIFIED"
            ? !["QUEUED", "SENT", "NOT_REQUIRED"].includes(String(bill.notificationStatus))
            : bill.notificationStatus === notificationStatus));
    });
  }, [selected, appliedSearch, billStatus, notificationStatus]);
  const selectableBills = filteredBills.filter(
    (bill) => !["QUEUED", "SENT", "NOT_REQUIRED"].includes(String(bill.notificationStatus)),
  );
  const selectedBillIdSet = new Set(selectedBillIds);
  const selectableBillIds = selectableBills.map((bill) => String(bill.billId));
  const selectedMeterReplacementBillIds = selectedBillIds.filter((billId) => {
    const bill = bills.find((item) => String(item.billId) === billId);
    return bill?.billingCycle?.cycleType === "METER_REPLACEMENT";
  });
  const allSelectableSelected = selectableBillIds.length > 0 && selectableBillIds.every((billId) => selectedBillIdSet.has(billId));
  const totalAmount = (bill: Row) =>
    Number(bill.previousBalance ?? 0) +
    Number(bill.totalCurrentCharges ?? 0) +
    Number(bill.penalties ?? 0) -
    Number(bill.paidAmount ?? 0);
  function toggleSelectAll() {
    setSelectedBillIds((current) => {
      const selectableSet = new Set(selectableBillIds);
      if (allSelectableSelected) return current.filter((billId) => !selectableSet.has(billId));
      return [...new Set([...current, ...selectableBillIds])];
    });
  }
  function selectNextBatch() {
    setSelectedBillIds(
      selectableBills.slice(0, Number(batchSize)).map((bill) => String(bill.billId)),
    );
  }
  function toggleBill(billId: unknown, checked: boolean) {
    const value = String(billId);
    setSelectedBillIds((current) => checked
      ? [...new Set([...current, value])]
      : current.filter((id) => id !== value));
  }
  const regularCycles = cycles.filter((cycle) =>
    cycle.cycleType !== "METER_REPLACEMENT" &&
    !String(cycle.cycleCode ?? "").toUpperCase().startsWith("MR-"),
  );
  const availableCycles = groupId
    ? regularCycles.filter((cycle) => String(cycle.billingPeriodGroupId) === groupId)
    : regularCycles;
  const selectedCycle = cycles.find((cycle) => String(cycle.billingCycleId) === cycleId);
  const readingCycle = selectedCycle?.readingCycles?.[0];
  const readingCycleClosed = readingCycle?.status === "CLOSED";
  const selectedBillCyclesClosed = selectedBillIds.every((billId) => {
    const bill = bills.find((item) => String(item.billId) === billId);
    const billCycle = cycles.find((cycle) => String(cycle.billingCycleId) === String(bill?.billingCycleId));
    return billCycle?.readingCycles?.[0]?.status === "CLOSED";
  });
  const notificationCyclesReady = appliedSearch || groupId ? selectedBillCyclesClosed : readingCycleClosed;
  return (
    <Page
      title="Bill notifications"
      subtitle="Send final bill notices for posted charges through configured customer channels"
    >
      {error && <Notice>{error}</Notice>}
      {message && <Notice tone="green">{message}</Notice>}
      <div className="grid gap-4 lg:grid-cols-[420px_1fr]">
        <Card title="Notification setup">
          <div className="space-y-4">
            <Field label="Billing group">
              <BillingPeriodGroupSelect
                groups={groups}
                value={groupId}
                disabled={loadingCycles || loadingBills || queueing}
                onChange={(value) => {
                  setGroupId(value);
                  if (value) setCycleId("");
                }}
              />
            </Field>
            <Field label="Billing period">
              <CycleSelect
                cycles={availableCycles}
                value={cycleId}
                includeBlank={Boolean(groupId)}
                onChange={(value) => {
                  setCycleId(value);
                  if (value) {
                    setGroupId("");
                    setBillingCategory("");
                  }
                }}
                disabled={loadingCycles || loadingBills || queueing}
              />
            </Field>
            <Field label="Notification channels">
              <div className="grid grid-cols-2 gap-2 rounded-lg border p-3">
                {["SMS", "APP", "EMAIL", "WHATSAPP"].map((channel) => {
                  const disabled = channel === "EMAIL" || channel === "WHATSAPP" || queueing;
                  return <label key={channel} className={`flex gap-2 ${disabled ? "text-slate-400" : ""}`}>
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={channels.includes(channel)}
                      onChange={(e) =>
                        setChannels(
                          e.target.checked
                            ? [...channels, channel]
                            : channels.filter((x) => x !== channel),
                        )
                      }
                    />
                    {channel}{disabled ? " (disabled)" : ""}
                  </label>;
                })}
              </div>
            </Field>
            <div className="rounded-lg bg-blue-50 p-3 text-sm text-blue-700">
              {loadingBills
                ? "Loading eligible bills…"
                : `${selectedBillIds.length} bill(s) selected from ${selectableBills.length} unsent matching bill(s). Queueing does not send SMS.`}
            </div>
            <Field label="Selection batch size">
              <div className="flex gap-2">
                <SearchableSelect className={INPUT} value={batchSize} disabled={loadingBills || queueing} onChange={(e) => setBatchSize(e.target.value)}>
                  <option value="100">100 bills</option>
                  <option value="500">500 bills</option>
                  <option value="1000">1,000 bills</option>
                  <option value="2000">2,000 bills</option>
                </SearchableSelect>
                <button type="button" disabled={loadingBills || queueing || !selectableBills.length} className="whitespace-nowrap rounded-xl border border-aqua-600 px-3 py-2 text-sm font-semibold text-aqua-700 hover:bg-aqua-50 disabled:cursor-not-allowed disabled:opacity-50" onClick={selectNextBatch}>
                  Select next batch
                </button>
              </div>
              {!!selectedBillIds.length && <button type="button" className="mt-2 text-sm font-semibold text-slate-600 hover:text-slate-900" onClick={() => setSelectedBillIds([])}>Clear selection</button>}
            </Field>
            {!!selectedMeterReplacementBillIds.length && (
              <Button
                tone="slate"
                className="w-full"
                disabled={loadingBills || queueing || clearing}
                onClick={() => clearNotifications(selectedMeterReplacementBillIds)}
              >
                {clearing ? "Clearing selected rows..." : `Clear selected rows (${selectedMeterReplacementBillIds.length})`}
              </Button>
            )}
            <div className={`rounded-lg p-3 text-sm ${notificationCyclesReady ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>
              {appliedSearch
                ? groupId
                  ? "Search results are limited to the selected billing group."
                  : "Search results cover all regular billing periods."
                : groupId
                ? `Billing group: ${groups.find((group) => String(group.billingPeriodGroupId) === groupId)?.groupName ?? "Selected group"}. Select bills from any period in this group.`
                : readingCycle
                ? `Reading cycle: ${readingCycle.cycleName} · ${readingCycle.status}`
                : "No reading cycle is linked to this billing period."}
            </div>
            <Button
              className="w-full"
              disabled={!channels.length || !selectedBillIds.length || !notificationCyclesReady || loadingBills || queueing}
              onClick={send}
            >
              {queueing ? (
                <span className="inline-flex items-center justify-center">
                  <span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden />
                  Queueing notifications…
                </span>
              ) : notificationCyclesReady ? `Queue ${selectedBillIds.length} selected bill(s)` : "Close reading cycle first"}
            </Button>
            <DeliveryQueueLink className="flex w-full rounded-xl border border-emerald-600 bg-white px-4 py-2.5 text-[15px] font-semibold text-emerald-700 transition hover:bg-emerald-50" />
          </div>
        </Card>
        <Card title="Message preview">
          <div className="rounded-xl bg-slate-50 p-5 text-slate-700">
            Dear <strong>[Customer Name]</strong> A/C <strong>[Account Number without ACC-]</strong> your bill for <strong>[Billing Group Name]</strong>. Prev Read <strong>[Previous Reading]</strong> Curr Read <strong>[Current Reading]</strong> Consumption <strong>[Units]</strong> Arrears <strong>KSh [Arrears]</strong> Amount Paid <strong>KSh [Amount Paid]</strong> Current Bill <strong>KSh [Current Bill]</strong> Total Amount <strong>KSh [Total Amount]</strong>. Due date is <strong>[Due Date]</strong>. Reconnection Fee is <strong>KSh 1,155</strong>. Bills payable through PayBill No <strong>823496</strong> using <strong>[Account Number without ACC-]</strong> as the account number. WE MAKE IT SAFE BECAUSE WATER IS LIFE. THANK YOU.
            <div className="mt-3 font-semibold text-aqua-700">Pay now: [Secure Payment Link]</div>
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <Field label="Search bill, customer or account">
              <div className="flex gap-2">
                <input
                  className={INPUT}
                  disabled={loadingBills || queueing}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && search.trim()) setAppliedSearch(search.trim());
                  }}
                  placeholder="Search records"
                />
                <Button
                  disabled={loadingBills || queueing || !search.trim()}
                  onClick={() => setAppliedSearch(search.trim())}
                >
                  Search
                </Button>
              </div>
            </Field>
            <Field label="Bill status">
              <SearchableSelect className={INPUT} disabled={loadingBills || queueing} value={billStatus} onChange={(e) => setBillStatus(e.target.value)}>
                <option value="">All eligible statuses</option>
                <option value="POSTED">Posted</option>
                <option value="PARTIALLY_PAID">Partially paid</option>
                <option value="PAID">Paid</option>
              </SearchableSelect>
            </Field>
            <Field label="Billing type">
              <SearchableSelect className={INPUT} disabled={loadingBills || queueing} value={billingCategory} onChange={(e) => setBillingCategory(e.target.value)}>
                <option value="">All billing types</option>
                <option value="MR">Meter replacement (MR)</option>
                <option value="OTHER">Other billing</option>
              </SearchableSelect>
            </Field>
            <Field label="Notification status">
              <SearchableSelect className={INPUT} disabled={loadingBills || queueing} value={notificationStatus} onChange={(e) => setNotificationStatus(e.target.value)}>
                <option value="">All notification statuses</option>
                <option value="NOT_NOTIFIED">Not notified (not sent or failed)</option>
                <option value="NOT_SENT">Not sent</option>
                <option value="QUEUED">Queued</option>
                <option value="SENT">Sent</option>
                <option value="FAILED">Failed</option>
                <option value="NOT_REQUIRED">Not required</option>
              </SearchableSelect>
            </Field>
          </div>
          <div className="mt-3 flex items-center justify-between text-sm text-slate-500">
            <span>Showing {filteredBills.length} of {selected.length} eligible bills</span>
            {(search || appliedSearch || billStatus || billingCategory || notificationStatus !== "NOT_SENT") && <button type="button" className="font-semibold text-aqua-700 hover:text-aqua-600" onClick={() => { setSearch(""); setAppliedSearch(""); setBillStatus(""); setBillingCategory(""); setNotificationStatus("NOT_SENT"); }}>Reset filters</button>}
          </div>
          <div className="relative mt-4 min-h-[260px] overflow-x-auto">
            {loadingBills && (
              <div className="absolute inset-0 z-20 flex items-start justify-center rounded-xl bg-white/85 pt-20 backdrop-blur-[1px]">
                <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3 font-semibold text-slate-700 shadow-lg">
                  <span className="h-5 w-5 animate-spin rounded-full border-2 border-aqua-200 border-t-aqua-700" aria-hidden />
                  Loading billing records…
                </div>
              </div>
            )}
            <table className="w-full">
              <thead>
                <tr>
                  <th className={TH}>
                    <label className="inline-flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        aria-label="Select all matching bills"
                        checked={allSelectableSelected}
                        disabled={!selectableBillIds.length || Boolean(sendingBillId) || queueing}
                        onChange={toggleSelectAll}
                      />
                      <span>All</span>
                    </label>
                  </th>
                  <th className={TH}>Bill</th>
                  <th className={TH}>Account number</th>
                  <th className={TH}>Customer</th>
                  <th className={TH}>Total amount</th>
                  <th className={TH}>Status</th>
                  <th className={TH}>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredBills.map((bill) => (
                  <tr key={bill.billId} className="border-t">
                    <td className={TD}>
                      <input
                        type="checkbox"
                        aria-label={`Select ${bill.billNumber}`}
                        disabled={["QUEUED", "SENT", "NOT_REQUIRED"].includes(String(bill.notificationStatus))}
                        checked={selectedBillIdSet.has(String(bill.billId))}
                        onChange={(event) => toggleBill(bill.billId, event.target.checked)}
                      />
                    </td>
                    <td className={TD}>{bill.billNumber}</td>
                    <td className={`${TD} font-semibold text-slate-700`}>{bill.account?.accountNumber ?? "—"}</td>
                    <td className={TD}>{bill.customerName}</td>
                    <td className={TD}>{money(totalAmount(bill))}</td>
                    <td className={TD}>
                      <Badge value={bill.notificationStatus} />
                    </td>
                    <td className={TD}>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={!channels.length || Boolean(sendingBillId) || clearing || ["QUEUED", "NOT_REQUIRED"].includes(String(bill.notificationStatus))}
                          className="rounded-lg border border-aqua-600 bg-white px-3 py-1.5 text-sm font-bold text-aqua-700 transition hover:bg-aqua-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                          onClick={() => sendNow(bill)}
                        >
                          {sendingBillId === String(bill.billId)
                            ? "Sending…"
                            : String(bill.notificationStatus) === "QUEUED"
                              ? "Already queued"
                            : String(bill.notificationStatus) === "NOT_SENT"
                              ? "Send now"
                              : String(bill.notificationStatus) === "FAILED"
                                ? "Retry now"
                              : "Resend"}
                        </button>
                        {bill.billingCycle?.cycleType === "METER_REPLACEMENT" && !["SENT", "NOT_REQUIRED"].includes(String(bill.notificationStatus)) && (
                          <button
                            type="button"
                            disabled={Boolean(sendingBillId) || queueing || clearing}
                            className="rounded-lg border border-slate-400 bg-white px-3 py-1.5 text-sm font-bold text-slate-600 transition hover:bg-slate-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                            onClick={() => clearNotifications([String(bill.billId)])}
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {!filteredBills.length && <tr><td colSpan={7} className="px-4 py-12 text-center text-sm text-slate-400">No eligible bills match these filters.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </Page>
  );
}

async function fileData(file?: File) {
  if (!file) return {};
  if (file.size > 4 * 1024 * 1024)
    throw new Error("Supporting document must be 4 MB or smaller");
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () =>
      reject(new Error("Could not read supporting document"));
    reader.readAsDataURL(file);
  });
  return { supportingFileName: file.name, supportingContent: content };
}

export function BillingAdjustments() {
  const [searchParams] = useSearchParams();
  const requestedBillId = searchParams.get("billId") ?? "";
  const [bills, setBills] = useState<Row[]>([]);
  const [items, setItems] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [file, setFile] = useState<File>();
  const [fileKey, setFileKey] = useState(0);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [typeFilter, setTypeFilter] = useState("ALL");
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const [form, setForm] = useState<Row>({
    billId: requestedBillId,
    adjustmentType: "CREDIT_NOTE",
    amount: "",
    reason: "",
  });
  const load = (initial = false) => {
    if (initial) setLoading(true);
    return Promise.all([api.listBills(), api.listBillingAdjustments()]).then(
      ([b, a]) => {
        setBills(
          b.filter((x: Row) =>
            ["APPROVED", "POSTED", "PARTIALLY_PAID"].includes(x.status),
          ),
        );
        setItems(a);
      },
    ).finally(() => initial && setLoading(false));
  };
  useEffect(() => {
    load(true).catch((e) => setError(e.message));
  }, []);
  const bill = bills.find((b) => String(b.billId) === form.billId);
  const visibleItems = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return items.filter((adjustment) => {
      const matchesStatus = statusFilter === "ALL" || adjustment.status === statusFilter;
      const matchesType = typeFilter === "ALL" || adjustment.adjustmentType === typeFilter;
      const matchesSearch = !query || [
        adjustment.adjustmentNumber,
        adjustment.bill?.billNumber,
        adjustment.bill?.account?.accountNumber,
        accountCustomerName(adjustment.bill?.account),
        person(adjustment.requester),
        adjustment.reason,
      ].some((value) => String(value ?? "").toLocaleLowerCase().includes(query));
      return matchesStatus && matchesType && matchesSearch;
    });
  }, [items, search, statusFilter, typeFilter]);
  const totalPages = Math.max(1, Math.ceil(visibleItems.length / pageSize));
  const pagedItems = visibleItems.slice((page - 1) * pageSize, page * pageSize);
  const pendingCount = items.filter((adjustment) => adjustment.status === "PENDING").length;
  useEffect(() => { setPage(1); }, [search, statusFilter, typeFilter]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    setMessage("");
    try {
      await api.createBillingAdjustment({
        ...form,
        amount: Number(form.amount),
        ...(await fileData(file)),
      });
      setMessage("Adjustment request submitted for independent approval.");
      setForm({
        billId: "",
        adjustmentType: "CREDIT_NOTE",
        amount: "",
        reason: "",
      });
      setFile(undefined);
      setFileKey((value) => value + 1);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <Page
      title="Bill adjustment requests"
      subtitle="Request controlled credit notes, debit notes and corrections"
      actions={
        <LinkButton to="/billing/adjustments/approvals">
          Adjustment approval{pendingCount ? ` (${pendingCount})` : ""}
        </LinkButton>
      }
      className="[&_.page-screen-header]:mb-3"
    >
      {error && <Notice>{error}</Notice>}
      {message && <Notice tone="green">{message}</Notice>}
      <div className="grid items-start gap-4 xl:grid-cols-[420px_minmax(0,1fr)]">
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm shadow-slate-200/50">
          <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-sky-50 text-sky-700 ring-1 ring-sky-100"><svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M6 3h9l3 3v15H6z" /><path d="M14 3v4h4M9 12h6M9 16h4" /></svg></span>
            <div><h2 className="font-bold text-slate-900">New adjustment request</h2><p className="text-xs text-slate-500">Every request requires independent approval</p></div>
          </div>
          <form onSubmit={submit} className="space-y-3 p-4">
            <Field label="Bill" required>
              <SearchableSelect
                required
                className={INPUT}
                value={form.billId}
                onChange={(e) => setForm({ ...form, billId: e.target.value })}
              >
                <option value="">Select approved / posted bill</option>
                {bills.map((b) => (
                  <option key={b.billId} value={b.billId}>
                    {b.billNumber} · {b.customerName}
                  </option>
                ))}
              </SearchableSelect>
            </Field>
            {bill && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
                <div className="flex items-start justify-between gap-3"><div><div className="font-bold text-slate-900">{bill.account.accountNumber}</div><div className="text-xs text-slate-500">{bill.customerName}</div></div><Badge value={bill.status} /></div>
                <div className="mt-3 grid grid-cols-2 gap-2 border-t border-slate-200 pt-3">
                  <div><div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Current charges</div><div className="mt-0.5 font-bold text-slate-800">{money(bill.totalCurrentCharges)}</div></div>
                  <div><div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Total due</div><div className="mt-0.5 font-bold text-slate-900">{money(bill.totalAmountDue)}</div></div>
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Adjustment type" required>
                <SearchableSelect
                  className={INPUT}
                  value={form.adjustmentType}
                  onChange={(e) =>
                    setForm({ ...form, adjustmentType: e.target.value })
                  }
                >
                  <option value="CREDIT_NOTE">Credit note</option>
                  <option value="DEBIT_NOTE">Debit note</option>
                  <option value="CORRECTION">Correction</option>
                  <option value="CANCELLATION">Cancellation</option>
                </SearchableSelect>
              </Field>
              <Field label="Amount" required>
                <input
                  required
                  min="0.01"
                  step="0.01"
                  type="number"
                  className={INPUT}
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                />
              </Field>
            </div>
            <Field label="Reason" required>
              <textarea
                required
                rows={3}
                className={INPUT}
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
                placeholder="Explain why this bill adjustment is required"
              />
            </Field>
            <Field label="Supporting document">
              <input
                key={fileKey}
                type="file"
                className={INPUT}
                onChange={(e) => setFile(e.target.files?.[0])}
              />
            </Field>
            <div className={`rounded-lg border px-3 py-2 text-xs ${["CREDIT_NOTE", "CANCELLATION"].includes(form.adjustmentType) ? "border-emerald-100 bg-emerald-50 text-emerald-800" : "border-orange-100 bg-orange-50 text-orange-800"}`}>
              <span className="font-bold">{["CREDIT_NOTE", "CANCELLATION"].includes(form.adjustmentType) ? "Reduces the bill:" : "Increases or corrects the bill:"}</span> the customer balance changes only after approval.
            </div>
            <Button className="flex w-full items-center justify-center" disabled={submitting || !form.billId || !form.amount || form.reason.trim().length < 5}>
              {submitting ? <><span className="mr-2 h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />Submitting…</> : "Submit for approval"}
            </Button>
          </form>
        </section>
        <section className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm shadow-slate-200/50">
          <div className="border-b border-slate-100 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2"><h2 className="font-bold text-slate-900">Adjustment history</h2><span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">{items.length}</span>{pendingCount > 0 && <span className="text-xs font-medium text-amber-700">{pendingCount} pending</span>}</div>
              <div className="text-xs text-slate-400">Maker-checker audit trail</div>
            </div>
            <div className="mt-3 grid gap-2 md:grid-cols-[minmax(240px,1fr)_155px_155px]">
              <div className="relative"><svg className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="m12.5 12.5 4 4" /></svg><input className={`${INPUT} py-2 pl-9`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search reference, bill, account or requester" /></div>
              <select className={`${INPUT} py-2`} value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}><option value="ALL">All types</option><option value="CREDIT_NOTE">Credit notes</option><option value="DEBIT_NOTE">Debit notes</option><option value="CORRECTION">Corrections</option><option value="CANCELLATION">Cancellations</option></select>
              <select className={`${INPUT} py-2`} value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="ALL">All statuses</option><option value="PENDING">Pending</option><option value="POSTED">Approved / posted</option><option value="RETURNED">Returned</option><option value="REJECTED">Rejected</option></select>
            </div>
          </div>
          {loading ? <div className="py-16"><Spinner /></div> : <>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className={TH}>Reference</th>
                  <th className={TH}>Bill</th>
                  <th className={TH}>Type</th>
                  <th className={TH}>Amount</th>
                  <th className={TH}>Requested by</th>
                  <th className={TH}>Status</th>
                </tr>
              </thead>
              <tbody>
                {pagedItems.map((a) => (
                  <tr key={a.adjustmentId} className="border-t border-slate-100 transition hover:bg-slate-50/70">
                    <td className={TD}><div className="font-semibold text-slate-800">{a.adjustmentNumber}</div><div className="mt-0.5 text-xs text-slate-400">{date(a.createdAt)}</div></td>
                    <td className={TD}><div className="font-medium text-slate-700">{a.bill.billNumber}</div><div className="mt-0.5 text-xs text-slate-400">{a.bill.account?.accountNumber}</div></td>
                    <td className={TD}><span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-bold ${["CREDIT_NOTE", "CANCELLATION"].includes(a.adjustmentType) ? "bg-emerald-50 text-emerald-700" : "bg-orange-50 text-orange-700"}`}>{pretty(a.adjustmentType)}</span></td>
                    <td className={`${TD} whitespace-nowrap font-bold text-slate-800`}>{money(a.amount)}</td>
                    <td className={TD}>{person(a.requester)}</td>
                    <td className={TD}>
                      <Badge value={a.status} />
                    </td>
                  </tr>
                ))}
                {!visibleItems.length && <tr><td colSpan={6} className="px-6 py-14 text-center"><div className="mx-auto grid h-10 w-10 place-items-center rounded-xl bg-slate-100 text-slate-400"><svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M6 3h9l3 3v15H6z" /><path d="M14 3v4h4M9 12h6" /></svg></div><div className="mt-2 font-semibold text-slate-700">{items.length ? "No matching adjustments" : "No adjustment requests yet"}</div><div className="mt-0.5 text-sm text-slate-400">{items.length ? "Try a different search or filter." : "Submitted requests will appear here for tracking."}</div></td></tr>}
              </tbody>
            </table>
          </div>
          {visibleItems.length > 0 && <div className="border-t border-slate-100 px-4 py-3"><Pagination page={page} totalPages={totalPages} total={visibleItems.length} pageSize={pageSize} onPageChange={setPage} label="adjustments" /></div>}
          </>}
        </section>
      </div>
    </Page>
  );
}

export function BillingAdjustmentApprovals() {
  const [items, setItems] = useState<Row[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [focus, setFocus] = useState<Row | null>(null);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("ALL");
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const [comments, setComments] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [decisionAction, setDecisionAction] = useState("");
  const load = (initial = false) => {
    if (initial) setLoading(true); else setRefreshing(true);
    return api.listBillingAdjustments("PENDING").then((rows) => {
      setItems(rows);
      setSelected([]);
      setFocus(null);
    }).finally(() => { setLoading(false); setRefreshing(false); });
  };
  useEffect(() => {
    load(true).catch((e) => setError(e.message));
  }, []);
  const visibleItems = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return items.filter((adjustment) => {
      const matchesType = typeFilter === "ALL" || adjustment.adjustmentType === typeFilter;
      const matchesSearch = !query || [
        adjustment.adjustmentNumber,
        adjustment.bill?.billNumber,
        adjustment.bill?.account?.accountNumber,
        accountCustomerName(adjustment.bill?.account),
        person(adjustment.requester),
        adjustment.reason,
      ].some((value) => String(value ?? "").toLocaleLowerCase().includes(query));
      return matchesType && matchesSearch;
    });
  }, [items, search, typeFilter]);
  const totalPages = Math.max(1, Math.ceil(visibleItems.length / pageSize));
  const pagedItems = visibleItems.slice((page - 1) * pageSize, page * pageSize);
  useEffect(() => { setPage(1); }, [search, typeFilter]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);
  const actor = getSessionUser();
  const isAdmin = Boolean(actor?.roles.includes("SYSTEM_ADMIN"));
  const canDecide = Boolean(
    actor?.roles.some((role) =>
      ["BILLING_SUPERVISOR", "FINANCE_MANAGER", "SYSTEM_ADMIN"].includes(role),
    ),
  );
  const selectedIncludesOwn =
    !isAdmin &&
    selected.some((adjustmentId) => {
      const adjustment = items.find(
        (item) => String(item.adjustmentId) === adjustmentId,
      );
      return (
        adjustment && String(adjustment.requestedBy) === String(actor?.userId)
      );
    });
  const decisionDisabled =
    !selected.length || !canDecide || selectedIncludesOwn;
  async function decide(decision: "APPROVE" | "REJECT" | "RETURN") {
    if (!selected.length || comments.trim().length < 3)
      return setError(
        "Select at least one adjustment and enter decision comments.",
      );
    setDecisionAction(decision);
    setError("");
    try {
      const result = await api.decideBillingAdjustments(
        selected,
        decision,
        comments,
      );
      setMessage(
        `${result.updated} adjustment(s) changed to ${pretty(result.status)}.`,
      );
      setComments("");
      setError("");
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setDecisionAction("");
    }
  }
  const visibleIds = pagedItems.map((adjustment) => String(adjustment.adjustmentId));
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.includes(id));
  const signedImpact = focus ? (["CREDIT_NOTE", "CANCELLATION"].includes(focus.adjustmentType) ? -Number(focus.amount) : Number(focus.amount)) : 0;
  const projectedBillTotal = focus ? Number(focus.bill.totalAmountDue) + signedImpact : 0;
  return (
    <Page
      title="Bill adjustment approval"
      subtitle="Independent maker-checker review before balances are changed"
      className="[&_.page-screen-header]:mb-3"
    >
      {error && <Notice>{error}</Notice>}
      {message && <Notice tone="green">{message}</Notice>}
      <div className="mb-3 flex items-start gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-800">
        <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-sky-100 text-sky-700"><svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M10 6v4m0 3h.01" /><circle cx="10" cy="10" r="8" /></svg></span>
        <div><div className="font-bold">Review the balance impact before deciding</div><div className="mt-0.5 text-xs leading-5">Credit notes and cancellations reduce the bill; debit notes and corrections increase it only after independent approval.</div></div>
      </div>
      {!canDecide && (
        <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-700">
          Signed in as <strong>{actor?.username ?? "unknown user"}</strong>.
          Adjustment decisions require Billing Supervisor, Finance Manager or
          System Administrator.
        </div>
      )}
      {selectedIncludesOwn && (
        <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-700">
          The selection contains a request created by{" "}
          <strong>{actor?.username}</strong>. Remove it from the selection or
          sign in as an independent checker.
        </div>
      )}
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_410px]">
        <section className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm shadow-slate-200/50">
          <div className="border-b border-slate-100 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><div className="flex items-center gap-2"><h2 className="font-bold text-slate-900">Pending requests</h2><span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">{items.length}</span>{selected.length > 0 && <span className="text-xs font-medium text-aqua-700">{selected.length} selected</span>}</div><button type="button" onClick={() => load().catch((e) => setError(e.message))} disabled={refreshing} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-60"><svg className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M16 6V2m0 0h-4m4 0-3 3a6 6 0 1 0 1.5 6" /></svg>{refreshing ? "Refreshing…" : "Refresh"}</button></div>
            <div className="mt-3 grid gap-2 md:grid-cols-[minmax(240px,1fr)_180px]"><div className="relative"><svg className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="m12.5 12.5 4 4" /></svg><input className={`${INPUT} py-2 pl-9`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search reference, bill, account or requester" /></div><select className={`${INPUT} py-2`} value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}><option value="ALL">All adjustment types</option><option value="CREDIT_NOTE">Credit notes</option><option value="DEBIT_NOTE">Debit notes</option><option value="CORRECTION">Corrections</option><option value="CANCELLATION">Cancellations</option></select></div>
          </div>
          {loading ? <div className="py-16"><Spinner /></div> : <>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className={TH}>
                    <input
                      aria-label="Select all adjustments"
                      type="checkbox"
                      checked={
                        allVisibleSelected
                      }
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? Array.from(new Set([...selected, ...visibleIds]))
                            : selected.filter((id) => !visibleIds.includes(id)),
                        )
                      }
                    />
                  </th>
                  <th className={TH}>Reference</th>
                  <th className={TH}>Bill / Customer</th>
                  <th className={TH}>Type</th>
                  <th className={TH}>Amount</th>
                  <th className={TH}>Action</th>
                </tr>
              </thead>
              <tbody>
                {pagedItems.map((a) => (
                  <tr key={a.adjustmentId} className={`border-t border-slate-100 transition ${focus?.adjustmentId === a.adjustmentId ? "bg-sky-50/60" : "hover:bg-slate-50/70"}`}>
                    <td className={TD}>
                      <input
                        aria-label={`Select ${a.adjustmentNumber}`}
                        type="checkbox"
                        checked={selected.includes(String(a.adjustmentId))}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked
                              ? Array.from(new Set([...selected, String(a.adjustmentId)]))
                              : selected.filter(
                                  (id) => id !== String(a.adjustmentId),
                                ),
                          )
                        }
                      />
                    </td>
                    <td className={TD}><div className="font-semibold text-slate-800">{a.adjustmentNumber}</div><div className="mt-0.5 text-xs text-slate-400">{date(a.createdAt)}</div></td>
                    <td className={TD}>
                      <div className="font-medium text-slate-700">{a.bill.billNumber}</div>
                      <div className="mt-0.5 text-xs text-slate-400">
                        {a.bill.account.accountNumber}
                      </div>
                    </td>
                    <td className={TD}><span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-bold ${["CREDIT_NOTE", "CANCELLATION"].includes(a.adjustmentType) ? "bg-emerald-50 text-emerald-700" : "bg-orange-50 text-orange-700"}`}>{pretty(a.adjustmentType)}</span></td>
                    <td className={`${TD} whitespace-nowrap font-bold text-slate-800`}>{money(a.amount)}</td>
                    <td className={TD}>
                      <button
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700"
                        onClick={() => { setFocus(a); setSelected((current) => current.includes(String(a.adjustmentId)) ? current : [...current, String(a.adjustmentId)]); }}
                      >
                        Review
                      </button>
                    </td>
                  </tr>
                ))}
                {!visibleItems.length && (
                  <tr>
                    <td colSpan={6} className="px-6 py-14 text-center">
                      <div className="mx-auto grid h-10 w-10 place-items-center rounded-xl bg-slate-100 text-slate-400"><svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M5 12.5 9 16l10-10" /><circle cx="12" cy="12" r="9" /></svg></div><div className="mt-2 font-semibold text-slate-700">{items.length ? "No matching requests" : "Approval queue is clear"}</div><div className="mt-0.5 text-sm text-slate-400">{items.length ? "Try a different search or type filter." : "There are no bill adjustments awaiting review."}</div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {visibleItems.length > 0 && <div className="border-t border-slate-100 px-4 py-3"><Pagination page={page} totalPages={totalPages} total={visibleItems.length} pageSize={pageSize} onPageChange={setPage} disabled={refreshing} label="requests" /></div>}
          </>}
        </section>
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm shadow-slate-200/50 xl:sticky xl:top-4">
          <div className="border-b border-slate-100 px-4 py-3"><div className="flex items-center justify-between gap-3"><div><h2 className="font-bold text-slate-900">Approval decision</h2><p className="text-xs text-slate-500">Review the selected request and balance impact</p></div><span className="rounded-md bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-600">{selected.length} selected</span></div></div>
          <div className="p-4">
          {focus ? (
            <>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
                <div className="flex items-start justify-between gap-3"><div><h3 className="font-bold text-slate-900">{focus.adjustmentNumber}</h3><p className="mt-0.5 text-xs text-slate-500">Requested {date(focus.createdAt)}</p></div><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${["CREDIT_NOTE", "CANCELLATION"].includes(focus.adjustmentType) ? "bg-emerald-50 text-emerald-700" : "bg-orange-50 text-orange-700"}`}>{pretty(focus.adjustmentType)}</span></div>
                <div className="mt-3 border-t border-slate-200 pt-3"><div className="font-semibold text-slate-800">{focus.bill.billNumber}</div><div className="text-xs text-slate-500">{focus.bill.account.accountNumber} · {accountCustomerName(focus.bill.account)}</div></div>
                <div className="mt-3 grid grid-cols-2 gap-2"><div className="rounded-lg border border-slate-200 bg-white p-2.5"><div className="text-xs text-slate-500">Current total due</div><div className="mt-0.5 font-bold text-slate-800">{money(focus.bill.totalAmountDue)}</div></div><div className={`rounded-lg border p-2.5 ${signedImpact < 0 ? "border-emerald-100 bg-emerald-50" : "border-orange-100 bg-orange-50"}`}><div className="text-xs text-slate-500">After approval</div><div className={`mt-0.5 font-bold ${signedImpact < 0 ? "text-emerald-700" : "text-orange-700"}`}>{money(projectedBillTotal)}</div></div></div>
                <div className="mt-3 flex items-center justify-between border-b border-slate-200 pb-3"><span className="text-xs font-semibold text-slate-500">Adjustment amount</span><span className={`text-xl font-extrabold ${signedImpact < 0 ? "text-emerald-700" : "text-orange-700"}`}>{signedImpact < 0 ? "−" : "+"}{money(Math.abs(signedImpact))}</span></div>
                <dl className="mt-3 space-y-2"><div><dt className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Reason</dt><dd className="mt-0.5 leading-5 text-slate-700">{focus.reason}</dd></div><div><dt className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Requested by</dt><dd className="mt-0.5 text-slate-700">{person(focus.requester)}</dd></div></dl>
              </div>
              <Field label="Decision comments" required>
                <textarea
                  rows={3}
                  className={`${INPUT} mt-3`}
                  value={comments}
                  onChange={(e) => setComments(e.target.value)}
                  placeholder="Add a clear reason for this decision"
                />
              </Field>
              <div className="mt-3 grid grid-cols-3 gap-2">
                <Button
                  disabled={decisionDisabled || Boolean(decisionAction)}
                  tone="red"
                  onClick={() => decide("REJECT")}
                >
                  {decisionAction === "REJECT" ? "Rejecting…" : "Reject"}
                </Button>
                <Button
                  disabled={decisionDisabled || Boolean(decisionAction)}
                  tone="orange"
                  onClick={() => decide("RETURN")}
                >
                  {decisionAction === "RETURN" ? "Returning…" : "Return"}
                </Button>
                <Button
                  disabled={decisionDisabled || Boolean(decisionAction)}
                  tone="green"
                  onClick={() => decide("APPROVE")}
                >
                  {decisionAction === "APPROVE" ? "Approving…" : "Approve"}
                </Button>
              </div>
            </>
          ) : (
            <div className="py-12 text-center"><div className="mx-auto grid h-10 w-10 place-items-center rounded-xl bg-slate-100 text-slate-400"><svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M8 4h8M9 2h6v4H9zM6 4h12v17H6zM9 11h6M9 15h4" /></svg></div><div className="mt-2 font-semibold text-slate-700">No request selected</div><div className="mt-0.5 text-sm text-slate-400">Choose Review from the approval queue.</div></div>
          )}
          </div>
        </section>
      </div>
    </Page>
  );
}

function accountCustomerName(account?: Row) {
  const customer = account?.customer;
  return customer?.organizationName ||
    [customer?.firstName, customer?.middleName, customer?.lastName].filter(Boolean).join(" ") ||
    "Unknown customer";
}

export function AccountAdjustments() {
  const [accounts, setAccounts] = useState<Row[]>([]);
  const [accountSearch, setAccountSearch] = useState("");
  const [items, setItems] = useState<Row[]>([]);
  const [historySearch, setHistorySearch] = useState("");
  const [historyStatus, setHistoryStatus] = useState("ALL");
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPageSize, setHistoryPageSize] = useState(10);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [approvingId, setApprovingId] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [file, setFile] = useState<File>();
  const [form, setForm] = useState<Row>({
    accountId: "",
    adjustmentType: "DEBIT",
    amount: "",
    reason: "",
  });

  const loadHistory = () => api.listAccountAdjustments().then(setItems);
  useEffect(() => {
    Promise.all([api.listAccounts("", 50).then(setAccounts), loadHistory()])
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      api.listAccounts(accountSearch, 50).then((rows) => {
        setAccounts((current) => {
          const chosen = current.find((account) => String(account.accountId) === form.accountId);
          return chosen && !rows.some((account: Row) => String(account.accountId) === form.accountId)
            ? [chosen, ...rows]
            : rows;
        });
      }).catch((e) => setError(e.message));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [accountSearch, form.accountId]);

  const account = accounts.find((row) => String(row.accountId) === form.accountId);
  const amount = Number(form.amount) || 0;
  const projectedBalance = account
    ? Number(account.currentBalance) + (form.adjustmentType === "DEBIT" ? amount : -amount)
    : 0;
  const visibleItems = useMemo(() => {
    const query = historySearch.trim().toLocaleLowerCase();
    return items.filter((adjustment) => {
      const matchesStatus = historyStatus === "ALL" || adjustment.status === historyStatus;
      const matchesSearch = !query || [
        adjustment.adjustmentNumber,
        adjustment.account?.accountNumber,
        accountCustomerName(adjustment.account),
        person(adjustment.requester),
      ].some((value) => String(value ?? "").toLocaleLowerCase().includes(query));
      return matchesStatus && matchesSearch;
    });
  }, [historySearch, historyStatus, items]);
  const historyTotalPages = Math.max(1, Math.ceil(visibleItems.length / historyPageSize));
  const pagedHistoryItems = visibleItems.slice(
    (historyPage - 1) * historyPageSize,
    historyPage * historyPageSize,
  );
  useEffect(() => { setHistoryPage(1); }, [historySearch, historyStatus, historyPageSize]);
  useEffect(() => {
    if (historyPage > historyTotalPages) setHistoryPage(historyTotalPages);
  }, [historyPage, historyTotalPages]);
  const pendingCount = items.filter((item) => item.status === "PENDING").length;
  const actor = getSessionUser();
  const isAdmin = Boolean(actor?.roles.includes("SYSTEM_ADMIN"));
  const canApprove = Boolean(actor?.roles.some((role) =>
    ["BILLING_SUPERVISOR", "FINANCE_MANAGER", "SYSTEM_ADMIN"].includes(role),
  ));
  async function submit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await api.createAccountAdjustment({
        ...form,
        amount: Number(form.amount),
        ...(await fileData(file)),
      });
      setMessage("Account adjustment submitted for independent approval. The balance has not changed yet.");
      setForm({ accountId: "", adjustmentType: "DEBIT", amount: "", reason: "" });
      setFile(undefined);
      await loadHistory();
      window.dispatchEvent(new Event("sidebar-counts:refresh"));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function approveInline(adjustment: Row) {
    const isOwnRequest = String(adjustment.requestedBy) === String(actor?.userId);
    if (!canApprove || (isOwnRequest && !isAdmin)) return;
    const projected = Number(adjustment.account.currentBalance) +
      (adjustment.adjustmentType === "DEBIT" ? Number(adjustment.amount) : -Number(adjustment.amount));
    const confirmation = await Swal.fire({
      icon: "question",
      title: `Approve ${adjustment.adjustmentNumber}?`,
      text: `${adjustment.account.accountNumber} · ${accountCustomerName(adjustment.account)} — ${pretty(adjustment.adjustmentType)} ${money(adjustment.amount)}. Balance after approval: ${money(projected)}.`,
      input: "textarea",
      inputLabel: "Approval comments",
      inputPlaceholder: "Enter the reason for approving this adjustment",
      inputAttributes: { maxlength: "2000" },
      showCancelButton: true,
      confirmButtonText: "Approve adjustment",
      confirmButtonColor: "#059669",
      preConfirm: (value) => {
        if (String(value ?? "").trim().length < 3) {
          Swal.showValidationMessage("Enter at least 3 characters for the approval comments.");
          return false;
        }
        return String(value).trim();
      },
    });
    if (!confirmation.isConfirmed) return;
    setApprovingId(String(adjustment.accountAdjustmentId));
    setError("");
    try {
      await api.decideAccountAdjustments(
        [String(adjustment.accountAdjustmentId)],
        "APPROVE",
        String(confirmation.value),
      );
      setMessage(`${adjustment.adjustmentNumber} approved. The account balance has been updated.`);
      await loadHistory();
      window.dispatchEvent(new Event("sidebar-counts:refresh"));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setApprovingId("");
    }
  }

  return (
    <Page
      title="Account adjustments"
      subtitle="Adjust a customer account without changing or linking to an individual bill"
      actions={<LinkButton to="/billing/account-adjustments/approvals">Approval queue{pendingCount ? ` (${pendingCount})` : ""}</LinkButton>}
      className="account-adjustments-page [&_.page-screen-header]:mb-3"
    >
      {error && <Notice>{error}</Notice>}
      {message && <Notice tone="green">{message}</Notice>}
      <div className="grid items-start gap-4 lg:grid-cols-[410px_minmax(0,1fr)]">
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm shadow-slate-200/50">
          <div className="border-b border-slate-100 px-4 py-3">
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600">
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 3v18M16.5 7.5C16.5 5.6 14.5 4 12 4S7.5 5.3 7.5 7.5 9.5 11 12 11s4.5 1.6 4.5 3.5S14.5 18 12 18s-4.5-1.6-4.5-3.5" /></svg>
              </div>
              <div><h2 className="text-base font-bold text-slate-900">New adjustment</h2><p className="text-xs text-slate-500">Balance changes require independent approval</p></div>
            </div>
          </div>
          <form onSubmit={submit} className="space-y-3 p-4">
            <Field label="Customer account" required>
              <SearchableSelect
                required
                className={INPUT}
                value={form.accountId}
                onSearchQuery={setAccountSearch}
                onChange={(e) => setForm({ ...form, accountId: e.target.value })}
              >
                <option value="">Search account number or customer</option>
                {accounts.map((row) => (
                  <option key={row.accountId} value={row.accountId}>
                    {row.accountNumber} · {accountCustomerName(row)}
                  </option>
                ))}
              </SearchableSelect>
            </Field>
            {account && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
                <div className="flex items-start justify-between gap-3">
                  <div><div className="font-semibold text-slate-900">{accountCustomerName(account)}</div><div className="mt-0.5 text-slate-500">{account.accountNumber}</div></div>
                  <Badge value={account.accountStatus} />
                </div>
                <div className="mt-2 grid grid-cols-2 gap-3 border-t border-slate-200 pt-2">
                  <div><div className="text-xs text-slate-500">Current balance</div><div className="mt-0.5 font-bold text-slate-900">{money(account.currentBalance)}</div></div>
                  <div><div className="text-xs text-slate-500">After approval</div><div className={`mt-0.5 font-bold ${form.adjustmentType === "DEBIT" ? "text-orange-600" : "text-emerald-600"}`}>{money(projectedBalance)}</div></div>
                </div>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Adjustment type" required>
                <SearchableSelect
                  className={INPUT}
                  value={form.adjustmentType}
                  onChange={(e) => setForm({ ...form, adjustmentType: e.target.value })}
                >
                  <option value="DEBIT">Debit — increase balance</option>
                  <option value="CREDIT">Credit — reduce balance</option>
                </SearchableSelect>
              </Field>
              <Field label="Amount" required>
                <input
                  required min="0.01" step="0.01" type="number" className={INPUT}
                  placeholder="0.00"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                />
              </Field>
            </div>
            <Field label="Reason" required>
              <textarea
                required minLength={5} rows={3} className={INPUT}
                placeholder="Explain why this account-level adjustment is required"
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
              />
            </Field>
            <Field label="Supporting document">
              <input type="file" className={`${INPUT} p-1.5 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-slate-700 hover:file:bg-slate-200`} onChange={(e) => setFile(e.target.files?.[0])} />
            </Field>
            <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600">
              <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${form.adjustmentType === "DEBIT" ? "bg-orange-500" : "bg-emerald-500"}`} />
              <span><strong className="text-slate-700">{pretty(form.adjustmentType)}:</strong> {form.adjustmentType === "DEBIT" ? "increases the amount the customer owes." : "reduces the amount owed and may create a credit balance."}</span>
            </div>
            <Button className="flex w-full items-center justify-center gap-2" disabled={submitting || !form.accountId || !amount}>
              {submitting ? "Submitting…" : "Submit for approval"}
              {!submitting && <svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m7 4 6 6-6 6" /></svg>}
            </Button>
          </form>
        </section>

        <section className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm shadow-slate-200/50">
          <div className="border-b border-slate-100 px-4 py-3">
            <div className="flex items-center gap-2"><h2 className="text-base font-bold text-slate-900">Adjustment history</h2><span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">{items.length}</span>{pendingCount > 0 && <span className="text-xs text-slate-500">{pendingCount} pending</span>}</div>
            <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_160px_120px]">
              <div className="relative min-w-0">
                <svg className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="m12.5 12.5 4 4" /></svg>
                <input className={`${INPUT} py-1.5 pl-9 pr-9`} value={historySearch} onChange={(event) => setHistorySearch(event.target.value)} placeholder="Search by reference, account, customer or requester" aria-label="Search adjustment history" />
                {historySearch && <button type="button" onClick={() => setHistorySearch("")} className="absolute right-2 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Clear history search"><svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" /></svg></button>}
              </div>
              <select className={`${INPUT} py-1.5`} value={historyStatus} onChange={(event) => setHistoryStatus(event.target.value)} aria-label="Filter adjustment status">
                <option value="ALL">All statuses</option><option value="PENDING">Pending</option><option value="APPROVED">Approved</option><option value="RETURNED">Returned</option><option value="REJECTED">Rejected</option>
              </select>
              <select className={`${INPUT} py-1.5`} value={historyPageSize} onChange={(event) => setHistoryPageSize(Number(event.target.value))} aria-label="Adjustments per page">
                <option value="10">10 per page</option><option value="25">25 per page</option><option value="50">50 per page</option>
              </select>
            </div>
          </div>
          {loading ? <Spinner /> : <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead><tr>
                  <th className={TH}>Reference</th><th className={TH}>Account / Customer</th>
                  <th className={TH}>Type</th><th className={TH}>Amount</th>
                  <th className={TH}>Requested by</th><th className={TH}>Status</th><th className={TH}>Action</th>
                </tr></thead>
                <tbody>
                  {pagedHistoryItems.map((adjustment) => (
                    <tr key={adjustment.accountAdjustmentId} className="border-t border-slate-100">
                      <td className={TD}><div className="font-semibold text-slate-800">{adjustment.adjustmentNumber}</div><div className="mt-0.5 text-xs text-slate-400">{date(adjustment.createdAt)}</div></td>
                      <td className={TD}><div className="font-medium text-slate-700">{adjustment.account.accountNumber}</div><div className="mt-0.5 max-w-52 truncate text-xs text-slate-400">{accountCustomerName(adjustment.account)}</div></td>
                      <td className={TD}><span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold ${adjustment.adjustmentType === "DEBIT" ? "bg-orange-50 text-orange-700" : "bg-emerald-50 text-emerald-700"}`}><span className={`h-1.5 w-1.5 rounded-full ${adjustment.adjustmentType === "DEBIT" ? "bg-orange-500" : "bg-emerald-500"}`} />{pretty(adjustment.adjustmentType)}</span></td>
                      <td className={`${TD} whitespace-nowrap font-bold text-slate-800`}>{money(adjustment.amount)}</td>
                      <td className={TD}>{person(adjustment.requester)}</td>
                      <td className={TD}><Badge value={adjustment.status} /></td>
                      <td className={TD}>
                        {adjustment.status === "PENDING" ? (() => {
                          const isOwnRequest = String(adjustment.requestedBy) === String(actor?.userId);
                          const blocked = !canApprove || (isOwnRequest && !isAdmin);
                          return blocked ? (
                            <Link to="/billing/account-adjustments/approvals" className="whitespace-nowrap text-xs font-semibold text-aqua-700 hover:text-aqua-800">Review queue</Link>
                          ) : (
                            <button type="button" disabled={Boolean(approvingId)} onClick={() => approveInline(adjustment)} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700 disabled:cursor-wait disabled:opacity-60">
                              {approvingId === String(adjustment.accountAdjustmentId) && <span className="h-3 w-3 animate-spin rounded-full border-2 border-white/40 border-t-white" />}
                              {approvingId === String(adjustment.accountAdjustmentId) ? "Approving…" : "Review & approve"}
                            </button>
                          );
                        })() : <span className="text-xs text-slate-400">Completed</span>}
                      </td>
                    </tr>
                  ))}
                  {!visibleItems.length && <tr><td colSpan={7} className="px-6 py-12 text-center"><div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-400"><svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M6 3h9l3 3v15H6z" /><path d="M14 3v4h4M9 12h6M9 16h4" /></svg></div><div className="mt-2 font-semibold text-slate-700">{items.length ? "No matching adjustments" : "No adjustments yet"}</div><div className="mt-0.5 text-sm text-slate-400">{items.length ? "Try a different search or status filter." : "Submitted requests will appear here for tracking."}</div></td></tr>}
                </tbody>
              </table>
            </div>
            {visibleItems.length > 0 && (
              <div className="border-t border-slate-100 px-4 py-3">
                <Pagination page={historyPage} totalPages={historyTotalPages} total={visibleItems.length} pageSize={historyPageSize} onPageChange={setHistoryPage} label="adjustments" />
              </div>
            )}
          </>}
        </section>
      </div>
    </Page>
  );
}

export function AccountAdjustmentApprovals() {
  const [items, setItems] = useState<Row[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [focus, setFocus] = useState<Row | null>(null);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("ALL");
  const [requesterFilter, setRequesterFilter] = useState("ALL");
  const [dateFilter, setDateFilter] = useState("ALL");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [comments, setComments] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [decisionAction, setDecisionAction] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  async function load(initial = false) {
    if (initial) setLoading(true);
    else setRefreshing(true);
    try {
      const rows = await api.listAccountAdjustments("PENDING");
      setItems(rows);
      setSelected([]);
      setFocus(null);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }
  useEffect(() => {
    load(true).catch((e) => setError(e.message));
  }, []);
  const visibleItems = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const now = Date.now();
    return items.filter((adjustment) => {
      const matchesType = typeFilter === "ALL" || adjustment.adjustmentType === typeFilter;
      const matchesRequester = requesterFilter === "ALL" || String(adjustment.requestedBy) === requesterFilter;
      const ageInDays = (now - new Date(adjustment.createdAt).getTime()) / 86_400_000;
      const matchesDate = dateFilter === "ALL" || ageInDays <= Number(dateFilter);
      const matchesSearch = !query || [
        adjustment.adjustmentNumber,
        adjustment.account?.accountNumber,
        accountCustomerName(adjustment.account),
        person(adjustment.requester),
        adjustment.reason,
      ].some((value) => String(value ?? "").toLocaleLowerCase().includes(query));
      return matchesType && matchesRequester && matchesDate && matchesSearch;
    });
  }, [dateFilter, items, requesterFilter, search, typeFilter]);
  const requesters = useMemo(() => Array.from(new Map(
    items.map((item) => [String(item.requestedBy), person(item.requester)]),
  ).entries()).sort((a, b) => a[1].localeCompare(b[1])), [items]);
  const totalPages = Math.max(1, Math.ceil(visibleItems.length / pageSize));
  const pagedItems = visibleItems.slice((page - 1) * pageSize, page * pageSize);
  useEffect(() => { setPage(1); }, [dateFilter, requesterFilter, search, typeFilter, pageSize]);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);
  const actor = getSessionUser();
  const isAdmin = Boolean(actor?.roles.includes("SYSTEM_ADMIN"));
  const canDecide = Boolean(actor?.roles.some((role) => ["BILLING_SUPERVISOR", "FINANCE_MANAGER", "SYSTEM_ADMIN"].includes(role)));
  const selectedIncludesOwn = !isAdmin && selected.some((adjustmentId) => {
    const adjustment = items.find((item) => String(item.accountAdjustmentId) === adjustmentId);
    return adjustment && String(adjustment.requestedBy) === String(actor?.userId);
  });

  async function decide(decision: "APPROVE" | "REJECT" | "RETURN") {
    if (!selected.length || comments.trim().length < 3) {
      return setError("Select at least one adjustment and enter decision comments.");
    }
    const approved = await Swal.fire({
      icon: decision === "APPROVE" ? "question" : "warning",
      title: `${pretty(decision)} ${selected.length} account adjustment(s)?`,
      text: decision === "APPROVE"
        ? "Approved debits and credits will immediately change the customer account balances."
        : `The selected requests will be marked ${pretty(decision)} without changing account balances.`,
      showCancelButton: true,
      confirmButtonText: `${pretty(decision)} selected`,
      confirmButtonColor: decision === "APPROVE" ? "#059669" : decision === "REJECT" ? "#dc2626" : "#f97316",
    });
    if (!approved.isConfirmed) return;
    setDecisionAction(decision); setError("");
    try {
      const result = await api.decideAccountAdjustments(selected, decision, comments);
      setMessage(`${result.updated} account adjustment(s) changed to ${pretty(result.status)}.`);
      setComments("");
      await load();
      window.dispatchEvent(new Event("sidebar-counts:refresh"));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setDecisionAction("");
    }
  }

  const decisionDisabled = Boolean(decisionAction) || !selected.length || !canDecide || selectedIncludesOwn;
  const visibleIds = pagedItems.map((item) => String(item.accountAdjustmentId));
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.includes(id));
  function toggleVisibleAdjustments(checked: boolean) {
    const next = checked
      ? Array.from(new Set([...selected, ...visibleIds]))
      : selected.filter((id) => !visibleIds.includes(id));
    setSelected(next);
    if (checked) {
      if (!focus || !next.includes(String(focus.accountAdjustmentId))) {
        setFocus(pagedItems[0] ?? null);
      }
    } else if (focus && visibleIds.includes(String(focus.accountAdjustmentId))) {
      setFocus(items.find((item) => next.includes(String(item.accountAdjustmentId))) ?? null);
    }
  }
  function toggleAdjustment(adjustment: Row, checked: boolean) {
    const adjustmentId = String(adjustment.accountAdjustmentId);
    const next = checked
      ? Array.from(new Set([...selected, adjustmentId]))
      : selected.filter((id) => id !== adjustmentId);
    setSelected(next);
    if (checked) {
      setFocus(adjustment);
    } else if (String(focus?.accountAdjustmentId ?? "") === adjustmentId) {
      setFocus(items.find((item) => next.includes(String(item.accountAdjustmentId))) ?? null);
    }
  }
  const focusedProjectedBalance = focus
    ? Number(focus.account.currentBalance) + (focus.adjustmentType === "DEBIT" ? Number(focus.amount) : -Number(focus.amount))
    : 0;
  return (
    <Page title="Account adjustment approval" subtitle="Review pending debit and credit requests before customer balances change" className="[&_.page-screen-header]:mb-3">
      {error && <Notice>{error}</Notice>}
      {message && <Notice tone="green">{message}</Notice>}
      {!canDecide && <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">Decisions require Billing Supervisor, Finance Manager or System Administrator access.</div>}
      {selectedIncludesOwn && <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">Your selection contains your own request. Maker-checker control requires an independent approver.</div>}
      <div className="grid items-start gap-4 xl:h-[calc(100vh-13rem)] xl:min-h-[32rem] xl:grid-cols-[minmax(0,1fr)_390px]">
        <section className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm shadow-slate-200/50 xl:flex xl:h-full xl:min-h-0 xl:flex-col">
          <div className="shrink-0 border-b border-slate-100 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2"><h2 className="text-base font-bold text-slate-900">Pending requests</h2><span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">{items.length}</span>{selected.length > 0 && <span className="text-xs font-medium text-aqua-700">{selected.length} selected</span>}</div>
              <button type="button" onClick={() => load().catch((e) => setError(e.message))} disabled={loading || refreshing} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60">
                <svg className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M16 6V2m0 0h-4m4 0-3 3a6 6 0 1 0 1.5 6" /></svg>{refreshing ? "Refreshing…" : "Refresh"}
              </button>
            </div>
            <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-[minmax(220px,1fr)_130px_170px_145px_120px]">
              <div className="relative min-w-0">
                <svg className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="m12.5 12.5 4 4" /></svg>
                <input className={`${INPUT} py-1.5 pl-9`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search reference, account, customer or requester" aria-label="Search pending adjustments" />
              </div>
              <select className={`${INPUT} py-1.5`} value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)} aria-label="Filter by adjustment type"><option value="ALL">All types</option><option value="DEBIT">Debit</option><option value="CREDIT">Credit</option></select>
              <select className={`${INPUT} py-1.5`} value={requesterFilter} onChange={(event) => setRequesterFilter(event.target.value)} aria-label="Filter by requester"><option value="ALL">All requesters</option>{requesters.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
              <select className={`${INPUT} py-1.5`} value={dateFilter} onChange={(event) => setDateFilter(event.target.value)} aria-label="Filter by request date"><option value="ALL">Any date</option><option value="1">Last 24 hours</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option></select>
              <select className={`${INPUT} py-1.5`} value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))} aria-label="Requests per page"><option value="10">10 per page</option><option value="25">25 per page</option><option value="50">50 per page</option></select>
            </div>
          </div>
          {loading ? <Spinner /> : <><div className="min-h-0 flex-1 overflow-auto overscroll-contain"><table className="w-full">
            <thead><tr>
              <th className={TH}><input aria-label="Select all visible account adjustments" type="checkbox" checked={allVisibleSelected} onChange={(e) => toggleVisibleAdjustments(e.target.checked)} /></th>
              <th className={TH}>Reference</th><th className={TH}>Account / Customer</th><th className={TH}>Type</th><th className={TH}>Amount</th><th className={TH}>Requested by</th><th className={TH}>Action</th>
            </tr></thead>
            <tbody>
              {pagedItems.map((adjustment) => (
                <tr key={adjustment.accountAdjustmentId} className={`border-t border-slate-100 ${focus?.accountAdjustmentId === adjustment.accountAdjustmentId ? "bg-aqua-50/60" : ""}`}>
                  <td className={TD}><input aria-label={`Select ${adjustment.adjustmentNumber}`} type="checkbox" checked={selected.includes(String(adjustment.accountAdjustmentId))} onChange={(e) => toggleAdjustment(adjustment, e.target.checked)} /></td>
                  <td className={TD}><div className="font-semibold text-slate-800">{adjustment.adjustmentNumber}</div><div className="mt-0.5 text-xs text-slate-400">{date(adjustment.createdAt)}</div></td>
                  <td className={TD}><div className="font-medium text-slate-700">{adjustment.account.accountNumber}</div><div className="mt-0.5 max-w-48 truncate text-xs text-slate-400">{accountCustomerName(adjustment.account)}</div></td>
                  <td className={TD}><span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-bold ${adjustment.adjustmentType === "DEBIT" ? "bg-orange-50 text-orange-700" : "bg-emerald-50 text-emerald-700"}`}>{pretty(adjustment.adjustmentType)}</span></td>
                  <td className={`${TD} whitespace-nowrap font-bold text-slate-800`}>{money(adjustment.amount)}</td>
                  <td className={TD}>{person(adjustment.requester)}</td>
                  <td className={TD}><button type="button" className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:border-aqua-300 hover:bg-aqua-50 hover:text-aqua-700" onClick={() => { const adjustmentId = String(adjustment.accountAdjustmentId); setFocus(adjustment); setSelected((current) => current.includes(adjustmentId) ? current : [...current, adjustmentId]); }}>Review</button></td>
                </tr>
              ))}
              {!visibleItems.length && <tr><td colSpan={7} className="px-6 py-12 text-center"><div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-400"><svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M5 12.5 9 16l10-10" /><circle cx="12" cy="12" r="9" /></svg></div><div className="mt-2 font-semibold text-slate-700">{items.length ? "No matching requests" : "Approval queue is clear"}</div><div className="mt-0.5 text-sm text-slate-400">{items.length ? "Try a different search or type filter." : "There are no account adjustments awaiting review."}</div></td></tr>}
            </tbody>
          </table></div>{visibleItems.length > 0 && <div className="px-4 pb-4"><Pagination page={page} totalPages={totalPages} total={visibleItems.length} pageSize={pageSize} onPageChange={setPage} disabled={refreshing} label="requests" /></div>}</>}
        </section>
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm shadow-slate-200/50 xl:flex xl:h-full xl:min-h-0 xl:flex-col">
          <div className="shrink-0 border-b border-slate-100 px-4 py-3"><div className="flex items-center justify-between gap-3"><div><h2 className="text-base font-bold text-slate-900">Approval decision</h2><p className="text-xs text-slate-500">Review the selected request details</p></div><span className="rounded-md bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-600">{selected.length} selected</span></div></div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
          {focus ? <>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              <div className="flex items-start justify-between gap-3"><div><h3 className="font-bold text-slate-900">{focus.adjustmentNumber}</h3><p className="mt-0.5 text-xs text-slate-500">Requested {date(focus.createdAt)}</p></div><Badge value="PENDING" /></div>
              <div className="mt-3 border-t border-slate-200 pt-3"><div className="font-semibold text-slate-800">{accountCustomerName(focus.account)}</div><div className="text-xs text-slate-500">{focus.account.accountNumber}</div></div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-slate-200 bg-white p-2.5"><div className="text-xs text-slate-500">Current balance</div><div className="mt-0.5 font-bold text-slate-800">{money(focus.account.currentBalance)}</div></div>
                <div className="rounded-lg border border-slate-200 bg-white p-2.5"><div className="text-xs text-slate-500">After approval</div><div className={`mt-0.5 font-bold ${focus.adjustmentType === "DEBIT" ? "text-orange-600" : "text-emerald-600"}`}>{money(focusedProjectedBalance)}</div></div>
              </div>
              <div className="mt-3 flex items-center justify-between border-b border-slate-200 pb-3"><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${focus.adjustmentType === "DEBIT" ? "bg-orange-50 text-orange-700" : "bg-emerald-50 text-emerald-700"}`}>{pretty(focus.adjustmentType)}</span><span className="text-lg font-bold text-slate-900">{money(focus.amount)}</span></div>
              <dl className="mt-3 space-y-2"><div><dt className="text-xs font-medium uppercase tracking-wide text-slate-400">Reason</dt><dd className="mt-0.5 leading-5 text-slate-700">{focus.reason}</dd></div><div className="grid grid-cols-2 gap-3"><div><dt className="text-xs font-medium uppercase tracking-wide text-slate-400">Requested by</dt><dd className="mt-0.5 text-slate-700">{person(focus.requester)}</dd></div>{focus.supportingFileName && <div><dt className="text-xs font-medium uppercase tracking-wide text-slate-400">Document</dt><dd className="mt-0.5 truncate text-slate-700" title={focus.supportingFileName}>{focus.supportingFileName}</dd></div>}</div></dl>
            </div>
            <Field label="Decision comments" required><textarea rows={3} className={`${INPUT} mt-3`} placeholder="Add a clear reason for this decision" value={comments} onChange={(e) => setComments(e.target.value)} /></Field>
            <div className="mt-3 grid grid-cols-3 gap-2">
              <Button disabled={decisionDisabled} tone="red" onClick={() => decide("REJECT")}>{decisionAction === "REJECT" ? <span className="inline-flex items-center gap-1.5"><span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />Rejecting</span> : "Reject"}</Button>
              <Button disabled={decisionDisabled} tone="orange" onClick={() => decide("RETURN")}>{decisionAction === "RETURN" ? <span className="inline-flex items-center gap-1.5"><span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />Returning</span> : "Return"}</Button>
              <Button disabled={decisionDisabled} tone="green" onClick={() => decide("APPROVE")}>{decisionAction === "APPROVE" ? <span className="inline-flex items-center gap-1.5"><span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />Approving</span> : "Approve"}</Button>
            </div>
          </> : <div className="py-12 text-center"><div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-400"><svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M8 4h8M9 2h6v4H9zM6 4h12v17H6zM9 11h6M9 15h4" /></svg></div><div className="mt-2 font-semibold text-slate-700">No request selected</div><div className="mt-0.5 text-sm text-slate-400">Choose Review from the approval queue.</div></div>}
          </div>
        </section>
      </div>
    </Page>
  );
}

export function BillingSecurityAlerts() {
  const [status, setStatus] = useState("OPEN");
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const load = () => api.listBillingAlerts(status).then(setRows);
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [status]);
  return (
    <Page
      title="Unauthorized bill change alerts"
      subtitle="Blocked self-approval and protected billing actions"
      actions={
        <Button
          tone="slate"
          onClick={() =>
            exportExcel("billing-security-alerts.xlsx", "Alerts", rows)
          }
        >
          Export audit log
        </Button>
      }
    >
      {error && <Notice>{error}</Notice>}
      <Card className="mb-4">
        <Field label="Alert status">
          <SearchableSelect
            className={INPUT}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option>OPEN</option>
            <option>RESOLVED</option>
            <option value="">All</option>
          </SearchableSelect>
        </Field>
      </Card>
      <Card title={`${rows.length} alert(s)`}>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                <th className={TH}>Date</th>
                <th className={TH}>Bill</th>
                <th className={TH}>Alert</th>
                <th className={TH}>User</th>
                <th className={TH}>Attempt</th>
                <th className={TH}>Status</th>
                <th className={TH}>Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.alertId} className="border-t">
                  <td className={TD}>{dateTime(a.createdAt)}</td>
                  <td className={TD}>{a.bill?.billNumber ?? "—"}</td>
                  <td className={TD}>
                    {pretty(a.alertType)}
                    <div className="text-xs">{a.details}</div>
                  </td>
                  <td className={TD}>{person(a.attempter)}</td>
                  <td className={TD}>{pretty(a.attemptedAction)}</td>
                  <td className={TD}>
                    <Badge value={a.status} />
                  </td>
                  <td className={TD}>
                    {a.status === "OPEN" && (
                      <button
                        className="font-semibold text-emerald-700"
                        onClick={async () => {
                          await api.resolveBillingAlert(String(a.alertId));
                          await load();
                        }}
                      >
                        Resolve
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </Page>
  );
}

export function BillingHistory() {
  const [cycles, setCycles] = useState<Row[]>([]);
  const [cycleId, setCycleId] = useState("");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    api.listBillingCycles().then(setCycles);
  }, []);
  useEffect(() => {
    api
      .listBills({ billingCycleId: cycleId, search })
      .then(setRows)
      .catch((e) => setError(e.message));
  }, [cycleId, search]);
  return (
    <Page
      title="Billing history"
      subtitle="Permanent customer billing records across all periods"
      actions={
        <Button
          tone="slate"
          onClick={() =>
            exportExcel(
              "billing-history.xlsx",
              "Billing History",
              rows.map((b) => ({
                Period: billingCycleLabel(b.billingCycle),
                Bill: b.billNumber,
                Account: b.account.accountNumber,
                Customer: b.customerName,
                Charges: Number(b.totalCurrentCharges),
                AmountDue: Number(b.totalAmountDue),
                Status: b.status,
              })),
            )
          }
        >
          Export history
        </Button>
      }
    >
      {error && <Notice>{error}</Notice>}
      <Card className="mb-4">
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Billing period">
            <CycleSelect
              cycles={cycles}
              value={cycleId}
              onChange={setCycleId}
            />
          </Field>
          <Field label="Account, bill or customer">
            <input
              className={INPUT}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </Field>
        </div>
      </Card>
      <Card title={`${rows.length} historical bill(s)`}>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                <th className={TH}>Period</th>
                <th className={TH}>Bill</th>
                <th className={TH}>Account / Customer</th>
                <th className={TH}>Consumption</th>
                <th className={TH}>Current charges</th>
                <th className={TH}>Status</th>
                <th className={TH}>Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.billId} className="border-t">
                  <td className={TD}>{billingCycleLabel(b.billingCycle)}</td>
                  <td className={TD}>{b.billNumber}</td>
                  <td className={TD}>
                    {b.account.accountNumber}
                    <div className="text-xs">{b.customerName}</div>
                  </td>
                  <td className={TD}>{b.consumptionUnits} units</td>
                  <td className={TD}>{money(b.totalCurrentCharges)}</td>
                  <td className={TD}>
                    <Badge value={b.status} />
                  </td>
                  <td className={TD}>
                    <Link
                      className="font-semibold text-aqua-700"
                      to={`/billing/invoices/${b.billId}`}
                    >
                      Invoice
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </Page>
  );
}

export function BillingAudit() {
  const [cycles, setCycles] = useState<Row[]>([]);
  const [cycleId, setCycleId] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    api.listBillingCycles().then(setCycles);
  }, []);
  useEffect(() => {
    api
      .billingAudit(cycleId)
      .then(setRows)
      .catch((e) => setError(e.message));
  }, [cycleId]);
  return (
    <Page
      title="Billing audit trail"
      subtitle="Creation, generation, approval, posting, notification and adjustment events"
      actions={
        <Button
          tone="slate"
          onClick={() =>
            exportExcel(
              "billing-audit-trail.xlsx",
              "Billing Audit",
              rows.map((e) => ({
                Date: dateTime(e.createdAt),
                Period: billingCycleLabel(e.billingCycle),
                Bill: e.bill?.billNumber,
                Action: e.eventType,
                PreviousStatus: e.previousStatus,
                NewStatus: e.newStatus,
                User: person(e.performer),
                Details: e.details,
              })),
            )
          }
        >
          Export audit trail
        </Button>
      }
    >
      {error && <Notice>{error}</Notice>}
      <Card className="mb-4">
        <Field label="Billing period">
          <CycleSelect cycles={cycles} value={cycleId} onChange={setCycleId} />
        </Field>
      </Card>
      <Card title={`${rows.length} audit event(s)`}>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                <th className={TH}>Date and time</th>
                <th className={TH}>Period / Bill</th>
                <th className={TH}>User</th>
                <th className={TH}>Action</th>
                <th className={TH}>Status change</th>
                <th className={TH}>Details</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.billingEventId} className="border-t">
                  <td className={TD}>{dateTime(e.createdAt)}</td>
                  <td className={TD}>
                    {billingCycleLabel(e.billingCycle)}
                    <div className="text-xs">{e.bill?.billNumber}</div>
                  </td>
                  <td className={TD}>{person(e.performer)}</td>
                  <td className={`${TD} font-semibold`}>
                    {pretty(e.eventType)}
                  </td>
                  <td className={TD}>
                    {e.previousStatus || e.newStatus
                      ? `${pretty(e.previousStatus) || "—"} → ${pretty(e.newStatus) || "—"}`
                      : "—"}
                  </td>
                  <td className={TD}>{e.details ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </Page>
  );
}
