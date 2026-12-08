import { FormEvent, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, getSessionUser } from "../lib/api";
import { decodeId, encodeId } from "../lib/hashids";
import { SearchableSelect } from "../components/SearchableSelect";
import { SweetAlertToast } from "../components/SweetAlertToast";
import { Pagination } from "../components/Pagination";
import { maskAddress, maskEmail, maskIdentifier, maskName, maskPhone, usePrivacyMode } from "../lib/privacyMode";
import { billingCycleLabel } from "../lib/billingPeriod";

// ── Types ──────────────────────────────────────────────────────────────────────
interface Customer {
  customerId: string;
  customerNumber: string;
  customerType: "INDIVIDUAL" | "ORGANIZATION";
  firstName?: string;
  middleName?: string;
  lastName?: string;
  organizationName?: string;
  nationalId?: string;
  registrationNumber?: string;
  phoneNumber: string;
  alternativePhone?: string;
  emailAddress?: string;
  preferredLanguage: string;
  smsOptOut: boolean;
  status: string;
  registrationDate: string;
  accounts?: Account[];
  documents?: CustomerDocument[];
  portalAccess?: {
    username: string;
    phoneNumber?: string;
    status: string;
    updatedAt: string;
    linkedAccounts: PortalLinkedAccount[];
  } | null;
}
interface PortalLinkedAccount {
  accountId: string;
  accountNumber: string;
  accountStatus: string;
  currentBalance: number;
  customerId: string;
  customerNumber: string;
  customerName: string;
  propertyAddress: string;
  accessRole: string;
  accessStatus: string;
  isDefault: boolean;
  verifiedAt?: string;
  createdAt: string;
}
interface CustomerDocument {
  customerDocumentId: string;
  documentReference?: string;
  title: string;
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
  createdAt: string;
}

function preferredPortalUsername(customerNumber: string) {
  const normalized = customerNumber.trim().toUpperCase();
  const segments = normalized.split("-").filter(Boolean);
  const finalSegment = segments[segments.length - 1] ?? normalized;
  const digits = finalSegment.replace(/\D/g, "");
  return `CUST-${digits.replace(/^0+/, "") || "0"}`;
}
function PasswordEyeIcon({ visible }: { visible: boolean }) {
  return visible ? (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5" aria-hidden="true">
      <path d="M3 3l18 18" />
      <path d="M10.6 10.7a2 2 0 002.7 2.7" />
      <path d="M9.9 4.2A10.8 10.8 0 0112 4c5.5 0 9 5 9 5a15.7 15.7 0 01-2.1 2.6M6.6 6.6C4.3 8 3 10 3 10s3.5 5 9 5c1.3 0 2.5-.3 3.5-.7" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5" aria-hidden="true">
      <path d="M3 12s3.5-5 9-5 9 5 9 5-3.5 5-9 5-9-5-9-5z" />
      <circle cx="12" cy="12" r="2.5" />
    </svg>
  );
}
interface Account {
  accountId: string;
  accountNumber: string;
  accountStatus: string;
  currentBalance: number;
  property?: { physicalAddress: string };
  category?: { categoryName: string };
}
interface AccountSearchResult extends Account {
  customer: {
    customerId: string;
    customerNumber: string;
    customerType: string;
    firstName?: string;
    middleName?: string;
    lastName?: string;
    organizationName?: string;
  };
}
interface Property {
  propertyId: string;
  propertyCode: string;
  physicalAddress: string;
  plotNumber?: string;
  buildingName?: string;
  occupancyStatus: string;
  zone?: { zoneId: string; zoneName: string };
  serviceArea?: { serviceAreaId: string; areaName: string };
  route?: { routeId: string; routeName: string };
  status: string;
}
interface CustomerActivity {
  id: string;
  group: "CUSTOMER" | "SERVICE_REQUEST" | "METER" | "PAYMENT" | "BILLING" | "ACCOUNT" | "CONNECTION" | "NOTIFICATION";
  activityType: string;
  reference?: string;
  status?: string;
  details?: string;
  reason?: string;
  actor?: string;
  occurredAt: string;
  data?: {
    kind?: "NOTIFICATION" | "PROFILE_CHANGE";
    notificationType?: string;
    channel?: string;
    recipient?: string;
    deliveryStatus?: string;
    createdAt?: string;
    sentAt?: string;
    accountNumber?: string;
    messageBody?: string;
    isResend?: boolean;
    originalNotificationId?: string;
    source?: string;
    changes?: Array<{ field: string; previousValue: string | null; newValue: string | null }>;
  };
}
interface Lookup { [key: string]: any; }
interface CustomerMeter {
  meterId: string;
  meterNumber: string;
  meterType: string;
  meterSizeMm: number;
  status: string;
  installationDate?: string;
  assignment?: { account?: { accountNumber?: string } };
}
interface CustomerBill {
  billId: string;
  billNumber: string;
  accountId: string;
  account?: { accountNumber?: string };
  billingCycle?: { cycleCode?: string; cycleName?: string };
  issueDate: string;
  dueDate: string;
  totalAmountDue: number;
  paidAmount: number;
  status: string;
}
interface CustomerPayment {
  paymentId: string;
  transactionReference: string;
  accountId?: string;
  account?: { accountNumber?: string };
  channel?: { channelName?: string };
  receipt?: { receiptId: string; receiptNumber?: string };
  amount: number;
  unallocatedAmount: number;
  paymentDate: string;
  matchingStatus: string;
  paymentStatus: string;
}

// ── Helpers ────────────────────────────────────────────────────────────────────
const STATUS_COLORS: Record<string, string> = {
  ACTIVE:       "bg-green-100 text-green-700",
  INACTIVE:     "bg-slate-100 text-slate-500",
  SUSPENDED:    "bg-orange-100 text-orange-700",
  CLOSED:       "bg-red-100 text-red-600",
  OPEN:         "bg-green-100 text-green-700",
  DISCONNECTED: "bg-red-100 text-red-600",
  APPROVED:     "bg-cyan-100 text-cyan-700",
  POSTED:       "bg-green-100 text-green-700",
  PAID:         "bg-emerald-100 text-emerald-700",
  PARTIALLY_PAID: "bg-violet-100 text-violet-700",
  MATCHED:      "bg-green-100 text-green-700",
  UNMATCHED:    "bg-amber-100 text-amber-700",
  REVERSED:     "bg-slate-200 text-slate-600",
  PENDING_APPROVAL: "bg-amber-100 text-amber-700",
};
const ACTIVITY_GROUPS: Record<string, { label: string; dot: string; badge: string }> = {
  CUSTOMER: { label: "Customer", dot: "bg-slate-500", badge: "bg-slate-100 text-slate-700" },
  SERVICE_REQUEST: { label: "Service requests", dot: "bg-amber-500", badge: "bg-amber-50 text-amber-700" },
  METER: { label: "Meter", dot: "bg-cyan-500", badge: "bg-cyan-50 text-cyan-700" },
  PAYMENT: { label: "Payments", dot: "bg-emerald-500", badge: "bg-emerald-50 text-emerald-700" },
  BILLING: { label: "Billing", dot: "bg-violet-500", badge: "bg-violet-50 text-violet-700" },
  ACCOUNT: { label: "Account", dot: "bg-blue-500", badge: "bg-blue-50 text-blue-700" },
  CONNECTION: { label: "Connection", dot: "bg-rose-500", badge: "bg-rose-50 text-rose-700" },
  NOTIFICATION: { label: "Notifications", dot: "bg-fuchsia-500", badge: "bg-fuchsia-50 text-fuchsia-700" },
};
const ACTIVITY_PAGE_SIZE = 25;
const ACCOUNT_STATUSES = ["PENDING", "ACTIVE", "SUSPENDED", "DISCONNECTED", "CLOSED"] as const;
function StatusBadge({ status }: { status: string }) {
  const cls = STATUS_COLORS[status] ?? "bg-slate-100 text-slate-500";
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${cls}`}>
      {status.charAt(0) + status.slice(1).toLowerCase()}
    </span>
  );
}
const FIELD_CLS = "w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-aqua-500 bg-white";
const LABEL_CLS = "block text-xs font-medium text-slate-600 mb-1";
const money = (value: unknown) =>
  `KSh ${Number(value ?? 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const date = (value?: string) =>
  value ? new Date(value).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—";
const dateTime = (value: string) => new Date(value).toLocaleString("en-GB", {
  day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  timeZone: "Africa/Nairobi",
});
const activityLabel = (value: string) => value
  .toLowerCase()
  .split("_")
  .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
  .join(" ");
const customerFieldLabel = (value: string) => activityLabel(value.replace(/([a-z])([A-Z])/g, "$1_$2"));
const initials = (value?: string) =>
  (value ?? "Customer").split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("");
function InfoRow({ label, value, valueClass }: { label: string; value: React.ReactNode; valueClass?: string }) {
  return (
    <div className="flex items-start py-1.5 border-b border-slate-100 last:border-0">
      <span className="w-36 flex-shrink-0 text-sm text-slate-500">{label}</span>
      <span className={`text-sm font-medium text-slate-800 flex-1 ${valueClass ?? ""}`}>{value ?? "\u2014"}</span>
    </div>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className={LABEL_CLS}>{label}</label>
      {children}
      {error && <p className="text-xs text-red-500 mt-0.5">{error}</p>}
    </div>
  );
}

type Tab = "properties" | "billing" | "payments" | "service_requests" | "meters" | "documents" | "activity";

// ── Component ──────────────────────────────────────────────────────────────────
export default function CustomerDetail() {
  const { enabled: privacyMode } = usePrivacyMode();
  const { id: encodedId } = useParams<{ id: string }>();
  const rawId = encodedId ? String(decodeId(encodedId)) : "";
  const [customer, setCustomer]   = useState<Customer | null>(null);
  const [properties, setProperties] = useState<Property[]>([]);
  const [zones, setZones]         = useState<Lookup[]>([]);
  const [serviceAreas, setServiceAreas] = useState<Lookup[]>([]);
  const [routes, setRoutes]       = useState<Lookup[]>([]);
  const [categories, setCategories] = useState<Lookup[]>([]);
  const [meters, setMeters]         = useState<CustomerMeter[]>([]);
  const [bills, setBills]           = useState<CustomerBill[]>([]);
  const [payments, setPayments]     = useState<CustomerPayment[]>([]);
  const [activities, setActivities] = useState<CustomerActivity[]>([]);
  const [activityFilter, setActivityFilter] = useState("ALL");
  const [activityPage, setActivityPage] = useState(1);
  const [activityPages, setActivityPages] = useState(1);
  const [activityTotal, setActivityTotal] = useState(0);
  const [activityGroupCounts, setActivityGroupCounts] = useState<Record<string, number>>({});
  const [activityLoading, setActivityLoading] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [error, setError]         = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>("billing");
  const [documentLoadingId, setDocumentLoadingId] = useState<string | null>(null);
  const [documentPreview, setDocumentPreview] = useState<{ url: string; document: CustomerDocument } | null>(null);

  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState<Record<string, any>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [showPortalForm, setShowPortalForm] = useState(false);
  const [portalSaving, setPortalSaving] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);
  const [portalSuccess, setPortalSuccess] = useState<string | null>(null);
  const [portalResult, setPortalResult] = useState<{ username: string; password: string; phoneNumber: string } | null>(null);
  const [portalForm, setPortalForm] = useState({ phoneNumber: "", password: "", confirmation: "" });
  const [showPortalPassword, setShowPortalPassword] = useState(false);
  const [showPortalAccountsModal, setShowPortalAccountsModal] = useState(false);
  const [showPortalAccountForm, setShowPortalAccountForm] = useState(false);
  const [portalAccountSearch, setPortalAccountSearch] = useState("");
  const [portalAccountResults, setPortalAccountResults] = useState<AccountSearchResult[]>([]);
  const [portalAccountSearching, setPortalAccountSearching] = useState(false);
  const [portalLinkForm, setPortalLinkForm] = useState({ accountId: "", reason: "" });
  const [portalAccountConflict, setPortalAccountConflict] = useState<{ accountId: string; username: string } | null>(null);
  const [portalAccountAction, setPortalAccountAction] = useState<{
    accountId: string;
    accountNumber: string;
    action: "SET_DEFAULT" | "ACTIVATE" | "SUSPEND";
  } | null>(null);
  const [portalAccountActionReason, setPortalAccountActionReason] = useState("");
  const [portalAccountSaving, setPortalAccountSaving] = useState(false);
  const [showAccountStatusForm, setShowAccountStatusForm] = useState(false);
  const [accountStatus, setAccountStatus] = useState("");
  const [accountStatusSaving, setAccountStatusSaving] = useState(false);
  const [accountStatusError, setAccountStatusError] = useState<string | null>(null);
  const sessionRoles = getSessionUser()?.roles ?? [];
  const canManagePortal = sessionRoles.includes("SYSTEM_ADMIN") || sessionRoles.includes("CUSTOMER_CARE_OFFICER");
  const canManageAccountStatus = sessionRoles.some((role) =>
    ["SYSTEM_ADMIN", "FINANCE_MANAGER", "CUSTOMER_CARE_OFFICER"].includes(role),
  );

  const [showPropertyForm, setShowPropertyForm] = useState(false);
  const [propertyForm, setPropertyForm] = useState({
    zoneId: "", serviceAreaId: "", routeId: "",
    plotNumber: "", buildingName: "", physicalAddress: "",
  });
  const [editingProperty, setEditingProperty] = useState<Property | null>(null);
  const [propertySaving, setPropertySaving] = useState(false);
  const [propertyError, setPropertyError] = useState<string | null>(null);
  const [editPropertyForm, setEditPropertyForm] = useState({
    zoneId: "", serviceAreaId: "", routeId: "", plotNumber: "", buildingName: "",
    physicalAddress: "", occupancyStatus: "OWNER_OCCUPIED",
  });
  const [editServiceAreas, setEditServiceAreas] = useState<Lookup[]>([]);
  const [editRoutes, setEditRoutes] = useState<Lookup[]>([]);

  const [showAccountForm, setShowAccountForm] = useState(false);
  const [accountForm, setAccountForm] = useState({ propertyId: "", categoryId: "" });
  const [activatingAccountId, setActivatingAccountId] = useState<string | null>(null);

  useEffect(() => {
    if (!propertyForm.zoneId) { setServiceAreas([]); setRoutes([]); return; }
    api.listServiceAreas(propertyForm.zoneId).then(setServiceAreas);
    api.listRoutes(propertyForm.zoneId).then(setRoutes);
  }, [propertyForm.zoneId]);

  useEffect(() => {
    if (!editPropertyForm.zoneId) { setEditServiceAreas([]); setEditRoutes([]); return; }
    Promise.all([
      api.listServiceAreas(editPropertyForm.zoneId),
      api.listRoutes(editPropertyForm.zoneId),
    ]).then(([areas, zoneRoutes]) => {
      setEditServiceAreas(areas);
      setEditRoutes(zoneRoutes);
    });
  }, [editPropertyForm.zoneId]);

  async function loadActivity(pageValue = 1, groupValue = activityFilter) {
    if (!rawId || rawId === "0") return;
    setActivityLoading(true);
    try {
      const result = await api.getCustomerActivity(rawId, pageValue, ACTIVITY_PAGE_SIZE, groupValue);
      setActivities(result.items ?? []);
      setActivityPage(Number(result.page ?? pageValue));
      setActivityPages(Number(result.pages ?? 1));
      setActivityTotal(Number(result.total ?? 0));
      setActivityGroupCounts(result.groupCounts ?? {});
    } finally {
      setActivityLoading(false);
    }
  }

  async function loadAll() {
    if (!rawId || rawId === "0") { setError("Invalid customer link."); return; }
    const [c, props, z, cats, customerMeters] = await Promise.all([
      api.getCustomer(rawId),
      api.listProperties(rawId),
      api.listZones(),
      api.listCategories(),
      api.listMeters({ customerId: rawId }),
    ]);
    setCustomer(c);
    setProperties(props);
    setZones(z);
    setCategories(cats);
    setMeters(customerMeters);
    const accountIds = (c.accounts ?? []).map((account: Account) => String(account.accountId));
    setHistoryLoading(true);
    try {
      const [billGroups, paymentGroups] = await Promise.all([
        Promise.all(accountIds.map((accountId: string) => api.listBills({ accountId }))),
        Promise.all(accountIds.map((accountId: string) => api.listPayments({ accountId }))),
      ]);
      setBills(
        billGroups
          .flat()
          .sort((a: CustomerBill, b: CustomerBill) => new Date(b.issueDate).getTime() - new Date(a.issueDate).getTime()),
      );
      setPayments(
        paymentGroups
          .flat()
          .sort((a: CustomerPayment, b: CustomerPayment) => new Date(b.paymentDate).getTime() - new Date(a.paymentDate).getTime()),
      );
    } finally {
      setHistoryLoading(false);
    }
    setEditForm({
      firstName:        c.firstName ?? "",
      middleName:       c.middleName ?? "",
      lastName:         c.lastName ?? "",
      organizationName: c.organizationName ?? "",
      nationalId:       c.nationalId ?? "",
      registrationNumber: c.registrationNumber ?? "",
      phoneNumber:      c.phoneNumber ?? "",
      alternativePhone: c.alternativePhone ?? "",
      emailAddress:     c.emailAddress ?? "",
      preferredLanguage: c.preferredLanguage ?? "EN",
      smsOptOut:         Boolean(c.smsOptOut),
      status:           c.status,
    });
  }

  useEffect(() => { loadAll().catch((e) => setError(e.message)); }, [rawId]);
  useEffect(() => {
    setActivityPage(1);
    loadActivity(1, activityFilter).catch((e) => setError(e.message));
  }, [rawId, activityFilter]);

  useEffect(() => {
    if (!showPortalAccountsModal || !showPortalAccountForm) return;
    const search = portalAccountSearch.trim();
    if (search.length < 2) {
      setPortalAccountResults([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void loadPortalAccountSuggestions(search);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [showPortalAccountsModal, showPortalAccountForm, portalAccountSearch]);

  useEffect(() => () => {
    if (documentPreview) URL.revokeObjectURL(documentPreview.url);
  }, [documentPreview]);

  async function previewDocument(document: CustomerDocument) {
    setDocumentLoadingId(String(document.customerDocumentId));
    setError(null);
    try {
      const url = await api.getProtectedBlobUrl(
        `/customers/${rawId}/documents/${document.customerDocumentId}/content`,
      );
      setDocumentPreview({ url, document });
    } catch (previewError: any) {
      setError(previewError.message ?? "The document could not be opened.");
    } finally {
      setDocumentLoadingId(null);
    }
  }

  async function saveEdit(e: FormEvent) {
    e.preventDefault();
    if (!rawId) return;
    setFieldErrors({});
    setError(null);
    try {
      if (!rawId || !customer) return;
      // Only send fields relevant to this customer's type — avoids sending
      // organizationName="" for INDIVIDUAL customers which trips min(1) validation
      const payload: Record<string, unknown> = {
        status:            editForm.status,
        preferredLanguage: editForm.preferredLanguage,
        phoneNumber:       editForm.phoneNumber,
        smsOptOut:          Boolean(editForm.smsOptOut),
      };
      if (editForm.alternativePhone) payload.alternativePhone = editForm.alternativePhone;
      if (editForm.emailAddress)     payload.emailAddress     = editForm.emailAddress;

      if (customer.customerType === "INDIVIDUAL") {
        if (editForm.firstName)  payload.firstName  = editForm.firstName;
        if (editForm.middleName) payload.middleName = editForm.middleName;
        if (editForm.lastName)   payload.lastName   = editForm.lastName;
        if (editForm.nationalId) payload.nationalId = editForm.nationalId;
      } else {
        if (editForm.organizationName)   payload.organizationName   = editForm.organizationName;
        if (editForm.registrationNumber) payload.registrationNumber = editForm.registrationNumber;
      }

      const updated = await api.updateCustomer(rawId, payload);
      setCustomer((current) => ({
        ...updated,
        portalAccess: current?.portalAccess ?? null,
      }));
      setEditing(false);
      await loadActivity(1, activityFilter);
    } catch (err: any) {
      if (err.fieldErrors && Object.keys(err.fieldErrors).length > 0) {
        setFieldErrors(err.fieldErrors);
      } else {
        setError(err.message);
      }
    }
  }

  function openPortalForm() {
    if (!customer) return;
    setPortalError(null);
    setPortalResult(null);
    setShowPortalPassword(false);
    setPortalForm({
      phoneNumber: customer.portalAccess?.phoneNumber || customer.phoneNumber || "",
      password: "",
      confirmation: "",
    });
    setShowPortalForm(true);
  }

  function generatePortalPassword() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    const bytes = crypto.getRandomValues(new Uint8Array(10));
    const random = Array.from(bytes, (value) => alphabet[value % alphabet.length]).join("");
    const password = `A${random.slice(0, 8)}!7a`;
    setPortalForm((current) => ({ ...current, password, confirmation: password }));
  }

  async function savePortalAccess(e: FormEvent) {
    e.preventDefault();
    if (!customer || !rawId) return;
    setPortalError(null);
    if (portalForm.password.length < 8) {
      setPortalError("Password must contain at least 8 characters.");
      return;
    }
    if (portalForm.password !== portalForm.confirmation) {
      setPortalError("Password confirmation does not match.");
      return;
    }
    setPortalSaving(true);
    try {
      const result = await api.createCustomerPortalAccess(rawId, {
        phoneNumber: portalForm.phoneNumber,
        password: portalForm.password,
      });
      setCustomer(await api.getCustomer(rawId));
      setPortalResult({
        username: result.username,
        phoneNumber: result.phoneNumber,
        password: portalForm.password,
      });
      setPortalSuccess(result.created ? "Customer portal access created." : "Customer portal password reset.");
    } catch (err: any) {
      setPortalError(err.message);
    } finally {
      setPortalSaving(false);
    }
  }

  async function loadPortalAccountSuggestions(search: string) {
    setPortalError(null);
    setPortalAccountConflict(null);
    setPortalAccountSearching(true);
    try {
      const rows = await api.listAccounts(search, 12) as AccountSearchResult[];
      const linkedIds = new Set((customer?.portalAccess?.linkedAccounts ?? []).map((item) => String(item.accountId)));
      setPortalAccountResults(rows.filter((item) => !linkedIds.has(String(item.accountId))));
    } catch (err: any) {
      setPortalError(err.message ?? "Accounts could not be searched.");
    } finally {
      setPortalAccountSearching(false);
    }
  }

  async function searchPortalAccounts(e: FormEvent) {
    e.preventDefault();
    const search = portalAccountSearch.trim();
    if (search.length < 2) {
      setPortalError("Enter at least 2 characters of the account number or customer name.");
      return;
    }
    await loadPortalAccountSuggestions(search);
  }

  async function linkPortalAccount(e: FormEvent) {
    e.preventDefault();
    if (!rawId || !portalLinkForm.accountId) return;
    if (portalLinkForm.reason.trim().length < 5) {
      setPortalError("Enter a short reason confirming why this account belongs to the customer.");
      return;
    }
    setPortalAccountSaving(true);
    setPortalError(null);
    try {
      const result = await api.linkCustomerPortalAccount(rawId, portalLinkForm.accountId, portalLinkForm.reason.trim());
      setCustomer(await api.getCustomer(rawId));
      setPortalSuccess(result.message ?? "Account linked to the portal login.");
      setPortalAccountConflict(null);
      setPortalLinkForm({ accountId: "", reason: "" });
      setPortalAccountResults([]);
      setPortalAccountSearch("");
      setShowPortalAccountForm(false);
      await loadActivity(1, activityFilter);
    } catch (err: any) {
      setPortalAccountConflict(err.code === "PORTAL_ACCOUNT_CONFLICT" && err.details
        ? { accountId: String(err.details.accountId), username: String(err.details.username) }
        : null);
      setPortalError(err.message ?? "The account could not be linked.");
    } finally {
      setPortalAccountSaving(false);
    }
  }

  async function releasePortalAccountConflict() {
    if (!rawId || !portalAccountConflict) return;
    if (portalLinkForm.reason.trim().length < 5) {
      setPortalError("Enter the transfer reason before suspending the existing access.");
      return;
    }
    setPortalAccountSaving(true);
    try {
      const result = await api.releaseCustomerPortalAccountConflict(
        rawId,
        portalAccountConflict.accountId,
        portalLinkForm.reason.trim(),
      );
      setPortalAccountConflict(null);
      setPortalError(null);
      setPortalSuccess(result.message ?? "Existing portal access suspended. You can now confirm the new link.");
    } catch (err: any) {
      setPortalError(err.message ?? "The existing portal access could not be suspended.");
    } finally {
      setPortalAccountSaving(false);
    }
  }

  async function savePortalAccountAction(e: FormEvent) {
    e.preventDefault();
    if (!rawId || !portalAccountAction) return;
    if (portalAccountActionReason.trim().length < 5) {
      setPortalError("Enter a reason for this access change.");
      return;
    }
    setPortalAccountSaving(true);
    setPortalError(null);
    try {
      const result = await api.updateCustomerPortalAccount(
        rawId,
        portalAccountAction.accountId,
        portalAccountAction.action,
        portalAccountActionReason.trim(),
      );
      setCustomer(await api.getCustomer(rawId));
      setPortalSuccess(result.message ?? "Portal account access updated.");
      setPortalAccountAction(null);
      setPortalAccountActionReason("");
      await loadActivity(1, activityFilter);
    } catch (err: any) {
      setPortalError(err.message ?? "Portal account access could not be updated.");
    } finally {
      setPortalAccountSaving(false);
    }
  }

  async function submitProperty(e: FormEvent) {
    e.preventDefault();
    if (!rawId) return;
    try {
      await api.createProperty({ ownerCustomerId: rawId, ...propertyForm });
      setShowPropertyForm(false);
      setPropertyForm({ zoneId: "", serviceAreaId: "", routeId: "", plotNumber: "", buildingName: "", physicalAddress: "" });
      loadAll();
    } catch (err: any) { setError(err.message); }
  }

  function openPropertyEditor(property: Property) {
    setPropertyError(null);
    setEditingProperty(property);
    setEditPropertyForm({
      zoneId: String(property.zone?.zoneId ?? ""),
      serviceAreaId: String(property.serviceArea?.serviceAreaId ?? ""),
      routeId: String(property.route?.routeId ?? ""),
      plotNumber: property.plotNumber ?? "",
      buildingName: property.buildingName ?? "",
      physicalAddress: property.physicalAddress,
      occupancyStatus: property.occupancyStatus ?? "OWNER_OCCUPIED",
    });
  }

  async function saveProperty(e: FormEvent) {
    e.preventDefault();
    if (!editingProperty) return;
    setPropertySaving(true);
    setPropertyError(null);
    try {
      await api.updateProperty(editingProperty.propertyId, editPropertyForm);
      setEditingProperty(null);
      await loadAll();
      setPortalSuccess("Property area and address updated.");
    } catch (err: any) {
      setPropertyError(err.message ?? "The property could not be updated.");
    } finally {
      setPropertySaving(false);
    }
  }

  async function submitAccount(e: FormEvent) {
    e.preventDefault();
    if (!rawId) return;
    try {
      await api.createAccount({ customerId: rawId, ...accountForm });
      setShowAccountForm(false);
      setAccountForm({ propertyId: "", categoryId: "" });
      loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function activateAccount(accountId: string) {
    setActivatingAccountId(accountId);
    setError(null);
    try {
      await api.activateAccount(accountId);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setActivatingAccountId(null);
    }
  }

  function openAccountStatusForm() {
    if (!primaryAccount) return;
    setAccountStatus(primaryAccount.accountStatus);
    setAccountStatusError(null);
    setShowAccountStatusForm(true);
  }

  async function saveAccountStatus(e: FormEvent) {
    e.preventDefault();
    if (!primaryAccount || !accountStatus) return;
    setAccountStatusSaving(true);
    setAccountStatusError(null);
    try {
      const updated = await api.updateAccountStatus(primaryAccount.accountId, accountStatus);
      setCustomer((current) => current ? {
        ...current,
        accounts: current.accounts?.map((account) =>
          account.accountId === primaryAccount.accountId ? { ...account, ...updated } : account,
        ),
      } : current);
      setShowAccountStatusForm(false);
      setPortalSuccess(`Account status changed to ${accountStatus.toLowerCase()}.`);
    } catch (err: any) {
      setAccountStatusError(err.message ?? "Account status could not be updated.");
    } finally {
      setAccountStatusSaving(false);
    }
  }

  if (error) return (
    <div className="p-6">
      <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600">{error}</div>
    </div>
  );
  if (!customer) return (
    <div className="p-6 flex items-center gap-2 text-slate-400 text-sm">
      <svg className="animate-spin w-4 h-4 text-aqua-600" viewBox="0 0 24 24" fill="none">
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
      </svg>
      Loading…
    </div>
  );

  const displayName =
    customer.customerType === "ORGANIZATION"
      ? customer.organizationName
      : [customer.firstName, customer.middleName, customer.lastName].filter(Boolean).join(" ");
  const displayMoney = (value: unknown) => money(value);

  const TABS: { key: Tab; label: string }[] = [
    { key: "billing",          label: "Billing History" },
    { key: "payments",         label: "Payments" },
    { key: "service_requests", label: "Service Requests" },
    { key: "meters",           label: "Meters" },
    { key: "properties",       label: "Properties & Accounts" },
    { key: "documents",        label: `Documents (${customer.documents?.length ?? 0})` },
    { key: "activity",         label: `Activity (${Object.values(activityGroupCounts).reduce((sum, count) => sum + count, 0)})` },
  ];

  const primaryAccount  = customer.accounts?.[0];
  const primaryProperty = properties[0];
  const latestPayment = payments.find((payment) => payment.paymentStatus !== "REVERSED");
  const validPayments = payments.filter((payment) => payment.paymentStatus !== "REVERSED");
  const totalPaid = validPayments.reduce((sum, payment) => sum + Number(payment.amount), 0);
  const totalBilled = bills.reduce((sum, bill) => sum + Number(bill.totalAmountDue), 0);
  const activityFilters = ["ALL", ...Object.keys(ACTIVITY_GROUPS).filter((group) => Number(activityGroupCounts[group] ?? 0) > 0)];
  const activitiesByDay = activities.reduce<Array<{ day: string; items: CustomerActivity[] }>>((groups, item) => {
    const day = date(item.occurredAt);
    const current = groups[groups.length - 1];
    if (current?.day === day) current.items.push(item);
    else groups.push({ day, items: [item] });
    return groups;
  }, []);
  const protectedActivityValue = (field: string, value: string | null | undefined) => {
    if (value === null || value === undefined || value === "") return "—";
    if (!privacyMode) return value;
    if (["firstName", "middleName", "lastName", "organizationName"].includes(field)) return maskName(value);
    if (["phoneNumber", "alternativePhone"].includes(field)) return maskPhone(value);
    if (field === "emailAddress") return maskEmail(value);
    if (["nationalId", "registrationNumber"].includes(field)) return maskIdentifier(value);
    return value;
  };

  return (
    <div className="mx-auto w-full max-w-[1600px] px-5 py-5 lg:px-8">
      <SweetAlertToast message={portalSuccess} type="success" />
      {/* Customer identity and actions */}
      <div className="mb-5 flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 items-center gap-4">
          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-aqua-600 to-blue-700 text-lg font-bold text-white shadow-md">
            {privacyMode ? "CU" : initials(displayName)}
          </div>
          <div className="min-w-0">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <h1 className="truncate text-2xl font-bold tracking-tight text-slate-900">{privacyMode ? maskName(displayName) : displayName}</h1>
              <StatusBadge status={customer.status} />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-500">
              <span className="font-semibold text-slate-700">{customer.customerNumber}</span>
              {primaryAccount && <><span className="text-slate-300">•</span><span>{primaryAccount.accountNumber}</span></>}
              <span className="text-slate-300">•</span>
              <span>{customer.customerType === "INDIVIDUAL" ? "Individual customer" : "Organization"}</span>
            </div>
          </div>
        </div>
        {!editing && (
          <div className="flex flex-wrap items-center gap-2">
            {canManagePortal && (
              <>
                {customer.portalAccess && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200">
                    <span className="h-2 w-2 rounded-full bg-emerald-500" />
                    Portal login active
                  </span>
                )}
                <button
                  type="button"
                  onClick={openPortalForm}
                  className="rounded-lg border border-violet-200 bg-violet-50 px-4 py-2 text-sm font-semibold text-violet-700 transition-colors hover:bg-violet-100"
                >
                  {customer.portalAccess ? "Reset portal password" : "Create portal login"}
                </button>
                {customer.portalAccess && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab("properties");
                      setPortalError(null);
                      setShowPortalAccountForm(true);
                      setShowPortalAccountsModal(true);
                    }}
                    className="rounded-lg border border-aqua-200 bg-aqua-50 px-4 py-2 text-sm font-semibold text-aqua-800 transition-colors hover:bg-aqua-100"
                  >
                    Manage linked accounts
                  </button>
                )}
              </>
            )}
            {primaryAccount && (
              <Link
                to={`/payments/mpesa?accountId=${primaryAccount.accountId}`}
                className="rounded-lg border border-aqua-200 bg-aqua-50 px-4 py-2 text-sm font-semibold text-aqua-800 transition-colors hover:bg-aqua-100"
              >
                Request payment
              </Link>
            )}
            <button
              onClick={() => { setEditing(true); setFieldErrors({}); setError(null); }}
              className="rounded-lg bg-aqua-700 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-aqua-600"
            >
              Edit customer
            </button>
          </div>
        )}
      </div>

      {showPortalForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-start justify-between border-b border-slate-100 px-6 py-5">
              <div>
                <h2 className="text-xl font-bold text-slate-900">
                  {customer.portalAccess ? "Reset customer portal password" : "Create customer portal login"}
                </h2>
                <p className="mt-1 text-sm text-slate-500">{customer.customerNumber} · {privacyMode ? maskName(displayName) : displayName}</p>
              </div>
              <button type="button" onClick={() => { setShowPortalForm(false); setPortalResult(null); }} className="grid h-9 w-9 place-items-center rounded-full text-xl text-slate-400 hover:bg-slate-100" aria-label="Close">×</button>
            </div>

            {portalResult ? (
              <div className="space-y-5 px-6 py-6">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                  <p className="font-semibold text-emerald-800">Portal credentials are ready</p>
                  <p className="mt-1 text-sm text-emerald-700">Share them securely. The password is shown only here.</p>
                </div>
                <div className="overflow-hidden rounded-xl border border-slate-200">
                  {[["Username", portalResult.username], ["Phone", portalResult.phoneNumber], ["Temporary password", portalResult.password]].map(([label, value]) => (
                    <div key={label} className="flex items-center justify-between gap-4 border-b border-slate-100 px-4 py-3 last:border-0">
                      <span className="text-sm text-slate-500">{label}</span>
                      <span className="flex items-center gap-2 break-all text-right font-mono text-sm font-semibold text-slate-900">
                        {label === "Temporary password" && !showPortalPassword ? "••••••••••••" : value}
                        {label === "Temporary password" && (
                          <button
                            type="button"
                            onClick={() => setShowPortalPassword((visible) => !visible)}
                            className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                            aria-label={showPortalPassword ? "Hide temporary password" : "Show temporary password"}
                          >
                            <PasswordEyeIcon visible={showPortalPassword} />
                          </button>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="flex gap-3">
                  <button type="button" onClick={() => void navigator.clipboard.writeText(`Username: ${portalResult.username}\nPhone: ${portalResult.phoneNumber}\nPassword: ${portalResult.password}`).then(() => setPortalSuccess("Credentials copied securely."))} className="flex-1 rounded-lg bg-violet-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-violet-600">Copy credentials</button>
                  <button type="button" onClick={() => { setShowPortalForm(false); setPortalResult(null); setPortalForm({ phoneNumber: "", password: "", confirmation: "" }); }} className="rounded-lg border border-slate-200 px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Done</button>
                </div>
              </div>
            ) : (
              <form onSubmit={savePortalAccess} className="space-y-4 px-6 py-6">
                {customer.portalAccess && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                    <div className="flex items-center gap-2 font-semibold text-emerald-800">
                      <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
                      Portal password is already set
                    </div>
                    <p className="mt-1.5 text-sm leading-5 text-emerald-700">
                      The current password is protected and cannot be displayed. Only continue if you want to replace it with a new temporary password.
                    </p>
                  </div>
                )}
                <div className="rounded-xl border border-blue-100 bg-blue-50 p-4 text-sm text-blue-800">
                  Username: <strong>{customer.portalAccess?.username ?? preferredPortalUsername(customer.customerNumber)}</strong>. {customer.portalAccess
                    ? `${customer.portalAccess.linkedAccounts.filter((account) => account.accessStatus === "ACTIVE").length} active linked water account(s) are available in the app.`
                    : `All ${customer.accounts?.length ?? 0} customer water account(s) will be linked when the login is created.`}
                </div>
                <Field label="Portal phone number">
                  <input className={FIELD_CLS} value={portalForm.phoneNumber} onChange={(event) => setPortalForm((current) => ({ ...current, phoneNumber: event.target.value }))} placeholder="+254700000000" autoComplete="tel" />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label={customer.portalAccess ? "New temporary password" : "Temporary password"}>
                    <input type="password" className={FIELD_CLS} value={portalForm.password} onChange={(event) => setPortalForm((current) => ({ ...current, password: event.target.value }))} autoComplete="new-password" />
                  </Field>
                  <Field label={customer.portalAccess ? "Confirm new password" : "Confirm password"}>
                    <input type="password" className={FIELD_CLS} value={portalForm.confirmation} onChange={(event) => setPortalForm((current) => ({ ...current, confirmation: event.target.value }))} autoComplete="new-password" />
                  </Field>
                </div>
                <button type="button" onClick={generatePortalPassword} className="text-sm font-semibold text-violet-700 hover:text-violet-600">Generate {customer.portalAccess ? "a new " : "a "}strong password</button>
                {portalError && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{portalError}</div>}
                <div className="flex justify-end gap-3 border-t border-slate-100 pt-4">
                  <button type="button" onClick={() => setShowPortalForm(false)} className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
                  <button type="submit" disabled={portalSaving} className="rounded-lg bg-violet-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-violet-600 disabled:opacity-60">
                    {portalSaving ? "Saving…" : customer.portalAccess ? "Reset password" : "Create login"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {showAccountStatusForm && primaryAccount && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-start justify-between border-b border-slate-100 px-5 py-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Edit account status</h2>
                <p className="mt-1 text-xs text-slate-500">{primaryAccount.accountNumber}</p>
              </div>
              <button type="button" onClick={() => setShowAccountStatusForm(false)} className="grid h-8 w-8 place-items-center rounded-full text-xl text-slate-400 hover:bg-slate-100" aria-label="Close">×</button>
            </div>
            <form onSubmit={saveAccountStatus} className="space-y-4 p-5">
              <Field label="Account status">
                <SearchableSelect className={FIELD_CLS} value={accountStatus} onChange={(event) => setAccountStatus(event.target.value)}>
                  {ACCOUNT_STATUSES.map((status) => (
                    <option key={status} value={status}>{status.charAt(0) + status.slice(1).toLowerCase()}</option>
                  ))}
                </SearchableSelect>
              </Field>
              {accountStatusError && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{accountStatusError}</div>}
              <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
                <button type="button" onClick={() => setShowAccountStatusForm(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
                <button type="submit" disabled={accountStatusSaving || accountStatus === primaryAccount.accountStatus} className="rounded-lg bg-aqua-700 px-4 py-2 text-sm font-semibold text-white hover:bg-aqua-600 disabled:cursor-not-allowed disabled:opacity-50">
                  {accountStatusSaving ? "Saving…" : "Save status"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editingProperty && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="edit-property-title">
          <div className="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-start justify-between border-b border-slate-100 px-6 py-5">
              <div>
                <h2 id="edit-property-title" className="text-xl font-bold text-slate-900">Edit property area</h2>
                <p className="mt-1 text-sm text-slate-500">{editingProperty.propertyCode} · Update the service location and address details</p>
              </div>
              <button type="button" onClick={() => setEditingProperty(null)} className="grid h-9 w-9 place-items-center rounded-full text-xl text-slate-400 hover:bg-slate-100" aria-label="Close">×</button>
            </div>
            <form onSubmit={saveProperty} className="space-y-4 p-6">
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Zone *">
                  <SearchableSelect required className={FIELD_CLS} value={editPropertyForm.zoneId} onChange={(e) => setEditPropertyForm((form) => ({ ...form, zoneId: e.target.value, serviceAreaId: "", routeId: "" }))}>
                    <option value="">Select zone</option>
                    {zones.map((zone) => <option key={zone.zoneId} value={zone.zoneId}>{zone.zoneName}</option>)}
                  </SearchableSelect>
                </Field>
                <Field label="Service area">
                  <SearchableSelect className={FIELD_CLS} value={editPropertyForm.serviceAreaId} onChange={(e) => setEditPropertyForm((form) => ({ ...form, serviceAreaId: e.target.value }))}>
                    <option value="">Not assigned</option>
                    {editServiceAreas.map((area) => <option key={area.serviceAreaId} value={area.serviceAreaId}>{area.areaName}</option>)}
                  </SearchableSelect>
                </Field>
                <Field label="Meter-reading route">
                  <SearchableSelect className={FIELD_CLS} value={editPropertyForm.routeId} onChange={(e) => setEditPropertyForm((form) => ({ ...form, routeId: e.target.value }))}>
                    <option value="">Not assigned</option>
                    {editRoutes.map((route) => <option key={route.routeId} value={route.routeId}>{route.routeName}</option>)}
                  </SearchableSelect>
                </Field>
              </div>
              <Field label="Physical address *">
                <input required className={FIELD_CLS} value={editPropertyForm.physicalAddress} onChange={(e) => setEditPropertyForm((form) => ({ ...form, physicalAddress: e.target.value }))} />
              </Field>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Plot number">
                  <input className={FIELD_CLS} value={editPropertyForm.plotNumber} onChange={(e) => setEditPropertyForm((form) => ({ ...form, plotNumber: e.target.value }))} />
                </Field>
                <Field label="Building name">
                  <input className={FIELD_CLS} value={editPropertyForm.buildingName} onChange={(e) => setEditPropertyForm((form) => ({ ...form, buildingName: e.target.value }))} />
                </Field>
                <Field label="Occupancy">
                  <SearchableSelect className={FIELD_CLS} value={editPropertyForm.occupancyStatus} onChange={(e) => setEditPropertyForm((form) => ({ ...form, occupancyStatus: e.target.value }))}>
                    <option value="OWNER_OCCUPIED">Owner occupied</option>
                    <option value="TENANTED">Tenanted</option>
                    <option value="VACANT">Vacant</option>
                  </SearchableSelect>
                </Field>
              </div>
              {propertyError && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{propertyError}</div>}
              <div className="flex justify-end gap-3 border-t border-slate-100 pt-4">
                <button type="button" onClick={() => setEditingProperty(null)} className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
                <button type="submit" disabled={propertySaving} className="rounded-lg bg-aqua-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-aqua-600 disabled:opacity-60">{propertySaving ? "Saving…" : "Save property"}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Edit form (full width, shown instead of cards) ── */}
      {editing && (
        <form onSubmit={saveEdit} className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 mb-3 space-y-3 text-sm">
          <h2 className="font-semibold text-slate-700 mb-1">Edit Customer</h2>
          {customer.customerType === "INDIVIDUAL" ? (
            <div className="grid grid-cols-3 gap-3">
              <Field label="First Name" error={fieldErrors.firstName?.[0]}>
                <input className={FIELD_CLS} value={editForm.firstName} onChange={(e) => setEditForm((f) => ({ ...f, firstName: e.target.value }))} />
              </Field>
              <Field label="Middle Name" error={fieldErrors.middleName?.[0]}>
                <input className={FIELD_CLS} value={editForm.middleName} onChange={(e) => setEditForm((f) => ({ ...f, middleName: e.target.value }))} />
              </Field>
              <Field label="Last Name" error={fieldErrors.lastName?.[0]}>
                <input className={FIELD_CLS} value={editForm.lastName} onChange={(e) => setEditForm((f) => ({ ...f, lastName: e.target.value }))} />
              </Field>
            </div>
          ) : (
            <Field label="Organization Name" error={fieldErrors.organizationName?.[0]}>
              <input className={FIELD_CLS} value={editForm.organizationName} onChange={(e) => setEditForm((f) => ({ ...f, organizationName: e.target.value }))} />
            </Field>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label={customer.customerType === "ORGANIZATION" ? "Reg. Number" : "National ID"} error={fieldErrors.nationalId?.[0] ?? fieldErrors.registrationNumber?.[0]}>
              <input className={FIELD_CLS}
                value={customer.customerType === "ORGANIZATION" ? editForm.registrationNumber : editForm.nationalId}
                onChange={(e) => setEditForm((f) => customer.customerType === "ORGANIZATION"
                  ? { ...f, registrationNumber: e.target.value }
                  : { ...f, nationalId: e.target.value })}
              />
            </Field>
            <Field label="Status" error={fieldErrors.status?.[0]}>
              <SearchableSelect className={FIELD_CLS} value={editForm.status} onChange={(e) => setEditForm((f) => ({ ...f, status: e.target.value }))}>
                {["ACTIVE", "INACTIVE", "SUSPENDED", "CLOSED"].map((s) => <option key={s}>{s}</option>)}
              </SearchableSelect>
            </Field>
            <Field label="Phone" error={fieldErrors.phoneNumber?.[0]}>
              <input className={FIELD_CLS} value={editForm.phoneNumber} onChange={(e) => setEditForm((f) => ({ ...f, phoneNumber: e.target.value }))} />
            </Field>
            <Field label="Alternative Phone" error={fieldErrors.alternativePhone?.[0]}>
              <input className={FIELD_CLS} value={editForm.alternativePhone} onChange={(e) => setEditForm((f) => ({ ...f, alternativePhone: e.target.value }))} />
            </Field>
            <Field label="Email" error={fieldErrors.emailAddress?.[0]}>
              <input type="email" className={FIELD_CLS} value={editForm.emailAddress} onChange={(e) => setEditForm((f) => ({ ...f, emailAddress: e.target.value }))} />
            </Field>
            <Field label="Preferred Language" error={fieldErrors.preferredLanguage?.[0]}>
              <SearchableSelect className={FIELD_CLS} value={editForm.preferredLanguage} onChange={(e) => setEditForm((f) => ({ ...f, preferredLanguage: e.target.value }))}>
                <option value="EN">English</option>
                <option value="SW">Swahili</option>
              </SearchableSelect>
            </Field>
          </div>
          <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition ${editForm.smsOptOut ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-slate-50"}`}>
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 rounded border-slate-300 text-aqua-700 focus:ring-aqua-600"
              checked={Boolean(editForm.smsOptOut)}
              onChange={(event) => setEditForm((current) => ({ ...current, smsOptOut: event.target.checked }))}
            />
            <span>
              <span className="block font-semibold text-slate-800">Do not send SMS notifications</span>
              <span className="mt-1 block text-xs leading-5 text-slate-500">Exclude this customer from bill messages, balance reminders, broadcasts, invoices and every other customer-linked SMS. Email and in-app messages remain available.</span>
            </span>
          </label>
          <div className="flex gap-2 pt-1">
            <button type="submit" className="px-4 py-2 text-sm font-medium bg-aqua-700 hover:bg-aqua-600 text-white rounded-lg shadow-sm transition-colors">
              Save Changes
            </button>
            <button type="button" onClick={() => { setEditing(false); setFieldErrors({}); setError(null); }} className="px-4 py-2 text-sm border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors">
              Cancel
            </button>
          </div>
          <SweetAlertToast message={error} type="error" />
        </form>
      )}

      {/* ── Two-card row (view mode) ── */}
      {!editing && (
        <div className="mb-5 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              { label: "Outstanding balance", value: displayMoney(primaryAccount?.currentBalance), accent: Number(primaryAccount?.currentBalance ?? 0) > 0 ? "text-rose-600" : "text-emerald-600", note: primaryAccount?.accountNumber ?? "No linked account" },
              { label: "Total billed", value: displayMoney(totalBilled), accent: "text-slate-900", note: `${bills.length} invoice${bills.length === 1 ? "" : "s"}` },
              { label: "Payment records", value: displayMoney(totalPaid), accent: "text-emerald-600", note: `${validPayments.length} valid payment${validPayments.length === 1 ? "" : "s"} · includes migrated receipts` },
              { label: "Last payment", value: latestPayment ? displayMoney(latestPayment.amount) : "No payments", accent: "text-aqua-700", note: latestPayment ? `${date(latestPayment.paymentDate)} · ${latestPayment.channel?.channelName ?? "Payment"}` : "Nothing received yet" },
            ].map((item) => (
              <div key={item.label} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{item.label}</p>
                <p className={`mt-2 text-xl font-bold ${item.accent}`}>{item.value}</p>
                <p className="mt-1 truncate text-xs text-slate-500">{item.note}</p>
              </div>
            ))}
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="border-b border-slate-100 px-5 py-4">
                <h2 className="font-semibold text-slate-900">Customer information</h2>
                <p className="mt-0.5 text-xs text-slate-500">Identity and contact details</p>
              </div>
              <div className="grid gap-x-8 px-5 py-3 sm:grid-cols-2">
                <InfoRow label="Customer ID" value={customer.customerNumber} />
                <InfoRow label="Customer type" value={customer.customerType === "INDIVIDUAL" ? "Individual" : "Organization"} />
                <InfoRow label="Phone" value={privacyMode ? maskPhone(customer.phoneNumber) : customer.phoneNumber} />
                <InfoRow label="SMS notifications" value={customer.smsOptOut ? <StatusBadge status="OPTED OUT" /> : <StatusBadge status="ENABLED" />} />
                <InfoRow label="Email" value={privacyMode ? maskEmail(customer.emailAddress) : customer.emailAddress} />
                <InfoRow label="Address" value={privacyMode ? maskAddress(primaryProperty?.physicalAddress) : primaryProperty?.physicalAddress} />
                <InfoRow label="Registered" value={date(customer.registrationDate)} />
              </div>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
                <div>
                  <h2 className="font-semibold text-slate-900">Account overview</h2>
                  <p className="mt-0.5 text-xs text-slate-500">Billing configuration and account state</p>
                </div>
                {primaryAccount && canManageAccountStatus && (
                  <button type="button" onClick={openAccountStatusForm} className="shrink-0 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                    Edit status
                  </button>
                )}
              </div>
              {primaryAccount ? (
                <div className="grid gap-x-8 px-5 py-3 sm:grid-cols-2">
                  <InfoRow label="Account number" value={primaryAccount.accountNumber} />
                  <InfoRow label="Category" value={primaryAccount.category?.categoryName} />
                  <InfoRow label="Status" value={<StatusBadge status={primaryAccount.accountStatus} />} />
                  <InfoRow label="Billing cycle" value={billingCycleLabel(bills[0]?.billingCycle)} />
                  <InfoRow label="Last payment" value={latestPayment ? date(latestPayment.paymentDate) : undefined} />
                  <InfoRow label="Payment method" value={latestPayment?.channel?.channelName} />
                </div>
              ) : (
                <p className="px-5 py-8 text-sm text-slate-500">No account linked yet. Add a property and account from the Properties &amp; Accounts tab.</p>
              )}
            </section>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="mb-4 flex gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-sm">
        {TABS.map(({ key, label }) => (
          <button
            key={key}
            onClick={() => setActiveTab(key)}
            className={`whitespace-nowrap rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
              activeTab === key
                ? "bg-aqua-700 text-white shadow-sm"
                : "text-slate-500 hover:bg-slate-50 hover:text-slate-800"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tab: Billing History */}
      {activeTab === "billing" && (
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-col gap-2 border-b border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="font-semibold text-slate-900">Billing history</h2>
              <p className="mt-0.5 text-xs text-slate-500">Invoices raised across all linked customer accounts</p>
            </div>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">{bills.length} invoice{bills.length === 1 ? "" : "s"}</span>
          </div>
          {historyLoading ? (
            <div className="p-10 text-center text-sm text-slate-500">Loading billing records…</div>
          ) : bills.length === 0 ? (
            <div className="p-10 text-center">
              <p className="font-semibold text-slate-700">No invoices found</p>
              <p className="mt-1 text-sm text-slate-500">Bills will appear here after a billing batch is generated for this account.</p>
              <Link to="/billing/generate" className="mt-4 inline-flex rounded-lg bg-aqua-700 px-4 py-2 text-sm font-semibold text-white hover:bg-aqua-600">Open bill generation</Link>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-3 text-left">Invoice</th>
                    <th className="px-5 py-3 text-left">Period</th>
                    <th className="px-5 py-3 text-left">Account</th>
                    <th className="px-5 py-3 text-left">Issue / due</th>
                    <th className="px-5 py-3 text-right">Amount</th>
                    <th className="px-5 py-3 text-right">Outstanding</th>
                    <th className="px-5 py-3 text-left">Status</th>
                    <th className="px-5 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {bills.map((bill) => {
                    const outstanding = Math.max(0, Number(bill.totalAmountDue) - Number(bill.paidAmount ?? 0));
                    return (
                      <tr key={bill.billId} className="transition-colors hover:bg-slate-50/80">
                        <td className="px-5 py-4 font-semibold text-slate-900">{bill.billNumber}</td>
                        <td className="px-5 py-4 text-slate-600">{billingCycleLabel(bill.billingCycle)}</td>
                        <td className="px-5 py-4 text-slate-600">{bill.account?.accountNumber ?? "—"}</td>
                        <td className="px-5 py-4 text-slate-600">{date(bill.issueDate)}<div className="mt-0.5 text-xs text-slate-400">Due {date(bill.dueDate)}</div></td>
                        <td className="px-5 py-4 text-right font-semibold text-slate-800">{displayMoney(bill.totalAmountDue)}</td>
                        <td className={`px-5 py-4 text-right font-semibold ${outstanding > 0 ? "text-rose-600" : "text-emerald-600"}`}>{displayMoney(outstanding)}</td>
                        <td className="px-5 py-4"><StatusBadge status={bill.status} /></td>
                        <td className="px-5 py-4 text-right"><Link to={`/billing/invoices/${bill.billId}`} className="font-semibold text-aqua-700 hover:text-aqua-600 hover:underline">View invoice</Link></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Tab: Payments */}
      {activeTab === "payments" && (
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-col gap-2 border-b border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="font-semibold text-slate-900">Payment history</h2>
              <p className="mt-0.5 text-xs text-slate-500">Receipts, channels, allocation and transaction status</p>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">{displayMoney(totalPaid)} received</span>
              <Link to="/payments/register" className="rounded-lg bg-aqua-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-aqua-600">Payment register</Link>
            </div>
          </div>
          {historyLoading ? (
            <div className="p-10 text-center text-sm text-slate-500">Loading payment records…</div>
          ) : payments.length === 0 ? (
            <div className="p-10 text-center">
              <p className="font-semibold text-slate-700">No payments received</p>
              <p className="mt-1 text-sm text-slate-500">Cash, bank and M-Pesa transactions for this customer will appear here.</p>
              <Link to="/payments/record" className="mt-4 inline-flex rounded-lg bg-aqua-700 px-4 py-2 text-sm font-semibold text-white hover:bg-aqua-600">Record payment</Link>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[880px] text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-3 text-left">Reference</th>
                    <th className="px-5 py-3 text-left">Date</th>
                    <th className="px-5 py-3 text-left">Account</th>
                    <th className="px-5 py-3 text-left">Channel</th>
                    <th className="px-5 py-3 text-right">Amount</th>
                    <th className="px-5 py-3 text-left">Allocation</th>
                    <th className="px-5 py-3 text-left">Status</th>
                    <th className="px-5 py-3 text-right">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {payments.map((payment) => (
                    <tr key={payment.paymentId} className="transition-colors hover:bg-slate-50/80">
                      <td className="px-5 py-4 font-semibold text-slate-900">{payment.transactionReference}</td>
                      <td className="px-5 py-4 text-slate-600">{date(payment.paymentDate)}</td>
                      <td className="px-5 py-4 text-slate-600">{payment.account?.accountNumber ?? "—"}</td>
                      <td className="px-5 py-4 text-slate-600">{payment.channel?.channelName ?? "—"}</td>
                      <td className="px-5 py-4 text-right font-semibold text-slate-800">{displayMoney(payment.amount)}</td>
                      <td className="px-5 py-4"><StatusBadge status={payment.matchingStatus} /></td>
                      <td className="px-5 py-4"><StatusBadge status={payment.paymentStatus} /></td>
                      <td className="px-5 py-4 text-right">
                        {payment.receipt ? (
                          <Link to={`/payments/receipts/${payment.receipt.receiptId}`} className="font-semibold text-aqua-700 hover:text-aqua-600 hover:underline">
                            {payment.receipt.receiptNumber ?? "View receipt"}
                          </Link>
                        ) : <span className="text-slate-400">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Tab: Meters */}
      {activeTab === "meters" && (
        <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-700">Assigned meters</h2>
            <Link to="/meters/assign" className="text-xs font-semibold text-aqua-700 hover:underline">Assign meter</Link>
          </div>
          {meters.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">No active meters are assigned to this customer.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500"><tr><th className="px-4 py-3 text-left">Meter</th><th className="px-4 py-3 text-left">Account</th><th className="px-4 py-3 text-left">Type</th><th className="px-4 py-3 text-left">Size</th><th className="px-4 py-3 text-left">Installed</th><th className="px-4 py-3 text-left">Status</th></tr></thead>
                <tbody className="divide-y divide-slate-100">{meters.map((meter) => <tr key={meter.meterId}><td className="px-4 py-3 font-medium"><Link className="text-aqua-700 hover:underline" to={`/meters/${encodeId(meter.meterId)}`}>{meter.meterNumber}</Link></td><td className="px-4 py-3 text-slate-600">{meter.assignment?.account?.accountNumber ?? "—"}</td><td className="px-4 py-3 text-slate-600">{meter.meterType}</td><td className="px-4 py-3 text-slate-600">{Number(meter.meterSizeMm)} mm</td><td className="px-4 py-3 text-slate-600">{meter.installationDate ? new Date(meter.installationDate).toLocaleDateString() : "—"}</td><td className="px-4 py-3"><StatusBadge status={meter.status} /></td></tr>)}</tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tab: Properties & Accounts */}
      {activeTab === "properties" && (
        <div className="space-y-3">
          {/* Properties section */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-sm font-semibold text-slate-700">Properties</h2>
              <button onClick={() => setShowPropertyForm((v) => !v)} className="text-sm text-aqua-700 hover:text-aqua-600 font-medium">
                {showPropertyForm ? "Cancel" : "+ Add Property"}
              </button>
            </div>

            {showPropertyForm && (
              <form onSubmit={submitProperty} className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 mb-3 space-y-3 text-sm">
                <Field label="Zone *">
                  <SearchableSelect required className={FIELD_CLS} value={propertyForm.zoneId}
                    onChange={(e) => setPropertyForm((f) => ({ ...f, zoneId: e.target.value, serviceAreaId: "", routeId: "" }))}>
                    <option value="">Select zone</option>
                    {zones.map((z) => <option key={z.zoneId} value={z.zoneId}>{z.zoneName}</option>)}
                  </SearchableSelect>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Service Area">
                    <SearchableSelect className={FIELD_CLS} value={propertyForm.serviceAreaId} onChange={(e) => setPropertyForm((f) => ({ ...f, serviceAreaId: e.target.value }))}>
                      <option value="">None</option>
                      {serviceAreas.map((s) => <option key={s.serviceAreaId} value={s.serviceAreaId}>{s.areaName}</option>)}
                    </SearchableSelect>
                  </Field>
                  <Field label="Route">
                    <SearchableSelect className={FIELD_CLS} value={propertyForm.routeId} onChange={(e) => setPropertyForm((f) => ({ ...f, routeId: e.target.value }))}>
                      <option value="">None</option>
                      {routes.map((r) => <option key={r.routeId} value={r.routeId}>{r.routeName}</option>)}
                    </SearchableSelect>
                  </Field>
                </div>
                <Field label="Physical Address *">
                  <input required className={FIELD_CLS} value={propertyForm.physicalAddress} onChange={(e) => setPropertyForm((f) => ({ ...f, physicalAddress: e.target.value }))} />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Plot Number">
                    <input className={FIELD_CLS} value={propertyForm.plotNumber} onChange={(e) => setPropertyForm((f) => ({ ...f, plotNumber: e.target.value }))} />
                  </Field>
                  <Field label="Building Name">
                    <input className={FIELD_CLS} value={propertyForm.buildingName} onChange={(e) => setPropertyForm((f) => ({ ...f, buildingName: e.target.value }))} />
                  </Field>
                </div>
                <button className="px-4 py-2 text-sm font-medium bg-aqua-700 hover:bg-aqua-600 text-white rounded-lg shadow-sm transition-colors">
                  Create Property
                </button>
              </form>
            )}

            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
              {properties.length ? (
                <table className="w-full min-w-[860px] text-sm">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200">
                      <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide">Property Code</th>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide">Address</th>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide">Zone</th>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide">Service area / route</th>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide">Status</th>
                      <th className="px-4 py-2 text-right text-xs font-semibold text-slate-500 uppercase tracking-wide">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {properties.map((p) => (
                      <tr key={p.propertyId} className="hover:bg-slate-50 transition-colors">
                        <td className="px-4 py-2 font-medium text-aqua-700">{p.propertyCode}</td>
                        <td className="px-4 py-2 text-slate-600">{p.physicalAddress}</td>
                        <td className="px-4 py-2 text-slate-500">{p.zone?.zoneName ?? "—"}</td>
                        <td className="px-4 py-2 text-slate-500">
                          <div className="font-medium text-slate-700">{p.serviceArea?.areaName ?? "Not assigned"}</div>
                          <div className="mt-0.5 text-xs text-slate-400">{p.route?.routeName ?? "No reading route"}</div>
                        </td>
                        <td className="px-4 py-2">
                          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${p.status === "ACTIVE" ? "bg-green-100 text-green-700" : "bg-slate-100 text-slate-500"}`}>
                            {p.status.charAt(0) + p.status.slice(1).toLowerCase()}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right">
                          <button type="button" onClick={() => openPropertyEditor(p)} className="rounded-lg border border-aqua-200 bg-aqua-50 px-3 py-1.5 text-xs font-semibold text-aqua-800 hover:bg-aqua-100">Edit area</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="px-4 py-4 text-sm text-slate-400 text-center">No properties yet. Add one to open accounts.</p>
              )}
            </div>
          </div>

          {/* Portal account access */}
          {canManagePortal && showPortalAccountsModal && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm">
            <section className="max-h-[90vh] w-full max-w-6xl overflow-y-auto rounded-2xl border border-violet-200 bg-white shadow-2xl">
              <div className="flex flex-col gap-3 border-b border-violet-100 bg-violet-50/70 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-slate-900">Portal account access</h2>
                    {customer.portalAccess && (
                      <span className="rounded-full bg-white px-2 py-0.5 font-mono text-xs font-semibold text-violet-700 ring-1 ring-violet-200">
                        {customer.portalAccess.username}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-500">Control which water accounts are visible after this customer logs in.</p>
                </div>
                <div className="flex items-center gap-2">
                  {customer.portalAccess && (
                    <button
                      type="button"
                      onClick={() => { setShowPortalAccountForm((value) => !value); setPortalError(null); }}
                      className="rounded-lg bg-violet-700 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-600"
                    >
                      {showPortalAccountForm ? "Hide search" : "+ Link existing account"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => { setShowPortalAccountsModal(false); setPortalError(null); }}
                    className="grid h-9 w-9 place-items-center rounded-full text-xl text-slate-500 hover:bg-white"
                    aria-label="Close linked accounts"
                  >
                    ×
                  </button>
                </div>
              </div>

              {!customer.portalAccess ? (
                <div className="px-4 py-4 text-sm text-slate-600">
                  Create the portal login first. The customer&apos;s own accounts will be linked automatically.
                </div>
              ) : (
                <>
                  {showPortalAccountForm && (
                    <div className="border-b border-slate-100 bg-slate-50/70 p-4">
                      <form onSubmit={searchPortalAccounts} className="flex flex-col gap-2 sm:flex-row">
                        <input
                          className={`${FIELD_CLS} flex-1`}
                          value={portalAccountSearch}
                          onChange={(event) => setPortalAccountSearch(event.target.value)}
                          placeholder="Search account number or customer name"
                        />
                        <button type="submit" disabled={portalAccountSearching} className="rounded-lg border border-violet-200 bg-white px-4 py-2 text-sm font-semibold text-violet-700 hover:bg-violet-50 disabled:opacity-50">
                          {portalAccountSearching ? "Searching..." : "Search"}
                        </button>
                      </form>

                      {portalAccountResults.length > 0 && (
                        <form onSubmit={linkPortalAccount} className="mt-3 space-y-3 rounded-lg border border-slate-200 bg-white p-3">
                          <div className="grid gap-2 md:grid-cols-2">
                            {portalAccountResults.map((account) => {
                              const accountCustomerName = account.customer.customerType === "ORGANIZATION"
                                ? account.customer.organizationName
                                : [account.customer.firstName, account.customer.middleName, account.customer.lastName].filter(Boolean).join(" ");
                              const selected = portalLinkForm.accountId === String(account.accountId);
                              return (
                                <button
                                  key={account.accountId}
                                  type="button"
                                  onClick={() => {
                                    setPortalLinkForm((current) => ({ ...current, accountId: String(account.accountId) }));
                                    setPortalAccountConflict(null);
                                    setPortalError(null);
                                  }}
                                  className={`rounded-lg border p-3 text-left transition-colors ${selected ? "border-violet-500 bg-violet-50 ring-2 ring-violet-100" : "border-slate-200 hover:border-violet-300"}`}
                                >
                                  <div className="font-semibold text-slate-900">{account.accountNumber}</div>
                                  <div className="mt-0.5 text-xs text-slate-500">{account.customer.customerNumber} · {accountCustomerName || "Unnamed customer"}</div>
                                  <div className="mt-1 text-xs font-medium text-slate-600">Balance {displayMoney(account.currentBalance)} · {account.accountStatus}</div>
                                </button>
                              );
                            })}
                          </div>
                          <textarea
                            required
                            minLength={5}
                            value={portalLinkForm.reason}
                            onChange={(event) => setPortalLinkForm((current) => ({ ...current, reason: event.target.value }))}
                            className={`${FIELD_CLS} min-h-20`}
                            placeholder="Reason and ownership confirmation, for example: Same customer verified using national ID"
                          />
                          <div className="flex justify-end">
                            <button type="submit" disabled={!portalLinkForm.accountId || portalAccountSaving} className="rounded-lg bg-violet-700 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-600 disabled:opacity-50">
                              {portalAccountSaving ? "Linking..." : "Confirm account link"}
                            </button>
                          </div>
                        </form>
                      )}
                      {portalAccountResults.length === 0 && portalAccountSearch.trim().length >= 2 && !portalAccountSearching && (
                        <p className="mt-3 text-xs text-slate-500">No unlinked accounts match this search.</p>
                      )}
                    </div>
                  )}

                  {portalError && (
                    <div className="flex flex-col gap-3 border-b border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 sm:flex-row sm:items-center sm:justify-between">
                      <span>{portalError}</span>
                      {portalAccountConflict && (
                        <button
                          type="button"
                          disabled={portalAccountSaving}
                          onClick={() => void releasePortalAccountConflict()}
                          className="shrink-0 rounded-lg border border-red-300 bg-white px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-50"
                        >
                          {portalAccountSaving ? "Suspending..." : `Suspend access on ${portalAccountConflict.username}`}
                        </button>
                      )}
                    </div>
                  )}

                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[900px] text-sm">
                      <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                        <tr>
                          <th className="px-4 py-2.5 text-left">Water account</th>
                          <th className="px-4 py-2.5 text-left">Registered customer</th>
                          <th className="px-4 py-2.5 text-left">Service address</th>
                          <th className="px-4 py-2.5 text-right">Balance</th>
                          <th className="px-4 py-2.5 text-left">Portal access</th>
                          <th className="px-4 py-2.5 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(customer.portalAccess.linkedAccounts ?? []).map((access) => (
                          <tr key={access.accountId} className={access.accessStatus === "ACTIVE" ? "" : "bg-slate-50 opacity-75"}>
                            <td className="px-4 py-3">
                              <div className="font-semibold text-aqua-800">{access.accountNumber}</div>
                              <div className="text-xs text-slate-400">{access.accountStatus}</div>
                            </td>
                            <td className="px-4 py-3">
                              <div className="font-medium text-slate-700">{access.customerName}</div>
                              <div className="text-xs text-slate-400">{access.customerNumber}</div>
                            </td>
                            <td className="max-w-[260px] px-4 py-3 text-slate-600">{access.propertyAddress || "Not recorded"}</td>
                            <td className="px-4 py-3 text-right font-semibold text-slate-700">{displayMoney(access.currentBalance)}</td>
                            <td className="px-4 py-3">
                              <div className="flex flex-wrap gap-1.5">
                                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${access.accessStatus === "ACTIVE" ? "bg-emerald-100 text-emerald-700" : "bg-slate-200 text-slate-600"}`}>
                                  {access.accessStatus === "ACTIVE" ? "Active" : "Suspended"}
                                </span>
                                {access.isDefault && <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-700">Default</span>}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="flex justify-end gap-2">
                                {access.accessStatus === "ACTIVE" && !access.isDefault && (
                                  <button type="button" onClick={() => { setPortalAccountAction({ accountId: access.accountId, accountNumber: access.accountNumber, action: "SET_DEFAULT" }); setPortalAccountActionReason(""); setPortalError(null); }} className="rounded-md border border-violet-200 px-2.5 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-50">Set default</button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => { setPortalAccountAction({ accountId: access.accountId, accountNumber: access.accountNumber, action: access.accessStatus === "ACTIVE" ? "SUSPEND" : "ACTIVATE" }); setPortalAccountActionReason(""); setPortalError(null); }}
                                  className={`rounded-md border px-2.5 py-1.5 text-xs font-semibold ${access.accessStatus === "ACTIVE" ? "border-amber-200 text-amber-700 hover:bg-amber-50" : "border-emerald-200 text-emerald-700 hover:bg-emerald-50"}`}
                                >
                                  {access.accessStatus === "ACTIVE" ? "Remove access" : "Restore"}
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
            </div>
          )}

          {portalAccountAction && (
            <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm">
              <form onSubmit={savePortalAccountAction} className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
                <h3 className="text-lg font-bold text-slate-900">
                  {portalAccountAction.action === "SET_DEFAULT" ? "Set default account" : portalAccountAction.action === "SUSPEND" ? "Remove portal access" : "Restore portal access"}
                </h3>
                <p className="mt-1 text-sm text-slate-500">Account {portalAccountAction.accountNumber}. This change will be recorded in the customer activity history.</p>
                <textarea
                  autoFocus
                  required
                  minLength={5}
                  value={portalAccountActionReason}
                  onChange={(event) => setPortalAccountActionReason(event.target.value)}
                  className={`${FIELD_CLS} mt-4 min-h-24`}
                  placeholder="Reason for this access change"
                />
                <div className="mt-4 flex justify-end gap-2">
                  <button type="button" onClick={() => { setPortalAccountAction(null); setPortalAccountActionReason(""); }} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
                  <button type="submit" disabled={portalAccountSaving} className="rounded-lg bg-violet-700 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-600 disabled:opacity-50">
                    {portalAccountSaving ? "Saving..." : "Confirm change"}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Accounts section */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-sm font-semibold text-slate-700">Accounts</h2>
              {properties.length > 0 && (
                <button onClick={() => setShowAccountForm((v) => !v)} className="text-sm text-aqua-700 hover:text-aqua-600 font-medium">
                  {showAccountForm ? "Cancel" : "+ Add Account"}
                </button>
              )}
            </div>

            {showAccountForm && (
              <form onSubmit={submitAccount} className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 mb-3 space-y-3 text-sm">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Property *">
                    <SearchableSelect required className={FIELD_CLS} value={accountForm.propertyId} onChange={(e) => setAccountForm((f) => ({ ...f, propertyId: e.target.value }))}>
                      <option value="">Select property</option>
                      {properties.map((p) => <option key={p.propertyId} value={p.propertyId}>{p.propertyCode} — {p.physicalAddress}</option>)}
                    </SearchableSelect>
                  </Field>
                  <Field label="Customer Category *">
                    <SearchableSelect required className={FIELD_CLS} value={accountForm.categoryId} onChange={(e) => setAccountForm((f) => ({ ...f, categoryId: e.target.value }))}>
                      <option value="">Select category</option>
                      {categories.map((c) => <option key={c.categoryId} value={c.categoryId}>{c.categoryName}</option>)}
                    </SearchableSelect>
                  </Field>
                </div>
                <button className="px-4 py-2 text-sm font-medium bg-aqua-700 hover:bg-aqua-600 text-white rounded-lg shadow-sm transition-colors">
                  Create Account
                </button>
              </form>
            )}

            <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
              {customer.accounts?.length ? (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200">
                      <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide">Account No.</th>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide">Property</th>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide">Category</th>
                      <th className="px-4 py-2 text-right text-xs font-semibold text-slate-500 uppercase tracking-wide">Balance</th>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {customer.accounts.map((a) => (
                      <tr key={a.accountId} className="hover:bg-slate-50 transition-colors">
                        <td className="px-4 py-2 font-medium text-aqua-700">{a.accountNumber}</td>
                        <td className="px-4 py-2 text-slate-600">{a.property?.physicalAddress ?? "—"}</td>
                        <td className="px-4 py-2 text-slate-500">{a.category?.categoryName ?? "—"}</td>
                        <td className="px-4 py-2 text-right font-medium text-slate-700">
                          {Number(a.currentBalance).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        </td>
                        <td className="px-4 py-2">
                          <div className="flex items-center gap-2">
                          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                            a.accountStatus === "ACTIVE" || a.accountStatus === "OPEN" ? "bg-green-100 text-green-700" : "bg-slate-100 text-slate-500"
                          }`}>
                            {(a.accountStatus ?? "").charAt(0) + (a.accountStatus ?? "").slice(1).toLowerCase()}
                          </span>
                          {a.accountStatus === "PENDING" && (
                            <button
                              type="button"
                              disabled={activatingAccountId === String(a.accountId)}
                              onClick={() => void activateAccount(String(a.accountId))}
                              className="rounded-lg bg-aqua-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-aqua-600 disabled:opacity-50"
                            >
                              {activatingAccountId === String(a.accountId) ? "Activating..." : "Activate"}
                            </button>
                          )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="px-4 py-4 text-sm text-slate-400 text-center">No accounts yet.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tab: Documents */}
      {activeTab === "documents" && (
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-5 py-4">
            <h2 className="font-semibold text-slate-900">Customer documents</h2>
            <p className="mt-0.5 text-xs text-slate-500">Forms and identity documents attached during customer registration</p>
          </div>
          {!customer.documents?.length ? (
            <div className="p-10 text-center text-sm text-slate-500">No documents are attached to this customer.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-3 text-left">Document ID</th>
                    <th className="px-5 py-3 text-left">Title</th>
                    <th className="px-5 py-3 text-left">File</th>
                    <th className="px-5 py-3 text-left">Uploaded</th>
                    <th className="px-5 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {customer.documents.map((document) => (
                    <tr key={document.customerDocumentId} className="hover:bg-slate-50/80">
                      <td className="px-5 py-4 font-semibold text-slate-800">{document.documentReference ?? "—"}</td>
                      <td className="px-5 py-4 text-slate-700">{document.title}</td>
                      <td className="px-5 py-4 text-slate-500">
                        {document.fileName ?? "Document"}
                        {document.fileSize ? <span className="ml-1 text-xs">({Math.ceil(document.fileSize / 1024)} KB)</span> : null}
                      </td>
                      <td className="px-5 py-4 text-slate-500">{date(document.createdAt)}</td>
                      <td className="px-5 py-4 text-right">
                        <button
                          type="button"
                          disabled={documentLoadingId === String(document.customerDocumentId)}
                          onClick={() => void previewDocument(document)}
                          className="font-semibold text-aqua-700 hover:underline disabled:cursor-wait disabled:opacity-50"
                        >
                          {documentLoadingId === String(document.customerDocumentId) ? "Opening…" : "Preview"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Tab: Service Requests */}
      {activeTab === "service_requests" && (
        <section className="rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <h2 className="font-semibold text-slate-900">Customer service history</h2>
          <p className="mx-auto mt-2 max-w-xl text-sm text-slate-500">
            Review this customer&apos;s requests and complaints, or register a new issue against one of their accounts.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <Link
              to={`/service-requests?customerId=${customer?.customerId ?? rawId}`}
              className="rounded-lg border border-aqua-600 px-4 py-2 text-sm font-semibold text-aqua-700 hover:bg-aqua-50"
            >
              View service history
            </Link>
            <Link
              to="/service-requests/new"
              className="rounded-lg bg-aqua-700 px-4 py-2 text-sm font-semibold text-white hover:bg-aqua-600"
            >
              Register request
            </Link>
          </div>
        </section>
      )}

      {/* Tab: Activity */}
      {activeTab === "activity" && (
        <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-5 py-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <h2 className="font-semibold text-slate-900">Customer activity and remarks</h2>
                <p className="mt-0.5 text-xs text-slate-500">A single history of actions, profile changes and exact notification records across this customer&apos;s accounts</p>
                <p className="mt-1 text-xs font-semibold text-slate-600">Current profile: {privacyMode ? maskName(displayName) : displayName}</p>
              </div>
              <span className="w-fit rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">{activityTotal.toLocaleString()} record(s)</span>
            </div>
            <div className="mt-4 flex gap-2 overflow-x-auto pb-1" aria-label="Filter activity">
              {activityFilters.map((group) => {
                const meta = group === "ALL" ? { label: "All activity" } : ACTIVITY_GROUPS[group];
                const count = group === "ALL"
                  ? Object.values(activityGroupCounts).reduce((sum, value) => sum + value, 0)
                  : Number(activityGroupCounts[group] ?? 0);
                return (
                  <button key={group} type="button" onClick={() => setActivityFilter(group)} className={`whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${activityFilter === group ? "border-aqua-700 bg-aqua-700 text-white" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>
                    {meta.label} <span className={activityFilter === group ? "text-white/75" : "text-slate-400"}>{count}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {activityLoading ? (
            <div className="flex items-center justify-center gap-2 p-12 text-sm font-semibold text-slate-500">
              <span className="h-5 w-5 animate-spin rounded-full border-2 border-sky-200 border-t-sky-700" />
              Loading activity…
            </div>
          ) : activities.length === 0 ? (
            <div className="p-12 text-center">
              <p className="font-semibold text-slate-700">No activity in this group</p>
              <p className="mt-1 text-sm text-slate-500">Actions and staff remarks will appear here as work is recorded.</p>
            </div>
          ) : (
            <div className="px-5 py-5 sm:px-7">
              {activitiesByDay.map((day) => (
                <div key={day.day} className="mb-7 last:mb-0">
                  <div className="mb-3 flex items-center gap-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">{day.day}</h3>
                    <div className="h-px flex-1 bg-slate-100" />
                  </div>
                  <div className="space-y-3">
                    {day.items.map((item) => {
                      const meta = ACTIVITY_GROUPS[item.group] ?? ACTIVITY_GROUPS.CUSTOMER;
                      return (
                        <article key={item.id} className="relative rounded-xl border border-slate-200 bg-slate-50/40 p-4 pl-6">
                          <span className={`absolute left-0 top-5 h-8 w-1 rounded-r-full ${meta.dot}`} />
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <h4 className="font-semibold text-slate-900">{activityLabel(item.activityType)}</h4>
                                <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${meta.badge}`}>{meta.label}</span>
                                {item.status && <StatusBadge status={item.status} />}
                              </div>
                              {item.reference && <p className="mt-1 text-xs font-medium text-slate-500">Reference: {item.reference}</p>}
                            </div>
                            <time className="shrink-0 text-xs text-slate-400" dateTime={item.occurredAt}>{dateTime(item.occurredAt)}</time>
                          </div>
                           {(item.reason || item.details) && (
                            <div className="mt-3 grid gap-2 md:grid-cols-2">
                              {item.reason && (
                                <div className="rounded-lg border border-amber-100 bg-amber-50 px-3 py-2">
                                  <p className="text-[11px] font-bold uppercase tracking-wide text-amber-700">Reason</p>
                                  <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">{item.reason}</p>
                                </div>
                              )}
                              {item.details && (
                                <div className={`rounded-lg border border-slate-200 bg-white px-3 py-2 ${item.reason ? "" : "md:col-span-2"}`}>
                                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Remarks / details</p>
                                  <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">{item.details}</p>
                                </div>
                              )}
                             </div>
                           )}
                           {item.data?.kind === "NOTIFICATION" && (
                             <div className="mt-3 space-y-3">
                               <dl className="grid gap-x-5 gap-y-2 rounded-lg border border-fuchsia-100 bg-fuchsia-50/60 p-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
                                 <div><dt className="text-xs font-semibold text-slate-500">Notification type</dt><dd className="mt-0.5 font-medium text-slate-800">{activityLabel(item.data.notificationType ?? item.activityType)}</dd></div>
                                 <div><dt className="text-xs font-semibold text-slate-500">Channel</dt><dd className="mt-0.5 font-medium text-slate-800">{item.data.channel ?? "—"}</dd></div>
                                 <div><dt className="text-xs font-semibold text-slate-500">Delivery status</dt><dd className="mt-0.5 font-medium text-slate-800">{activityLabel(item.data.deliveryStatus ?? item.status ?? "unknown")}</dd></div>
                                 <div><dt className="text-xs font-semibold text-slate-500">Recipient</dt><dd className="mt-0.5 font-medium text-slate-800">{privacyMode ? (String(item.data.recipient ?? "").includes("@") ? maskEmail(item.data.recipient) : maskPhone(item.data.recipient)) : item.data.recipient ?? "—"}</dd></div>
                                 <div><dt className="text-xs font-semibold text-slate-500">Account</dt><dd className="mt-0.5 font-medium text-slate-800">{item.data.accountNumber ?? "—"}</dd></div>
                                 <div><dt className="text-xs font-semibold text-slate-500">Created</dt><dd className="mt-0.5 font-medium text-slate-800">{item.data.createdAt ? dateTime(item.data.createdAt) : "—"}</dd></div>
                                 <div><dt className="text-xs font-semibold text-slate-500">Sent</dt><dd className="mt-0.5 font-medium text-slate-800">{item.data.sentAt ? dateTime(item.data.sentAt) : "Not sent"}</dd></div>
                                 <div><dt className="text-xs font-semibold text-slate-500">Resend</dt><dd className="mt-0.5 font-medium text-slate-800">{item.data.isResend ? "Yes" : "No"}</dd></div>
                                 {item.data.originalNotificationId && <div className="sm:col-span-2"><dt className="text-xs font-semibold text-slate-500">Original notification ID</dt><dd className="mt-0.5 font-mono text-slate-800">{item.data.originalNotificationId}</dd></div>}
                               </dl>
                               <div className="rounded-lg border border-slate-200 bg-white px-3 py-3">
                                 <p className="text-[11px] font-bold uppercase tracking-wide text-fuchsia-700">Historical message actually sent</p>
                                 <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">{privacyMode ? "Historical message hidden while Privacy mode is enabled." : item.data.messageBody || "—"}</p>
                               </div>
                             </div>
                           )}
                           {item.data?.kind === "PROFILE_CHANGE" && (
                             <div className="mt-3 overflow-hidden rounded-lg border border-slate-200 bg-white">
                               <div className="border-b border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-500">Source: <span className="font-semibold text-slate-700">{activityLabel(item.data.source ?? "customer_profile")}</span></div>
                               <div className="overflow-x-auto">
                                 <table className="w-full min-w-[620px] text-sm">
                                   <thead className="bg-slate-50/70 text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-3 py-2">Field changed</th><th className="px-3 py-2">Previous value</th><th className="px-3 py-2">New value</th></tr></thead>
                                   <tbody className="divide-y divide-slate-100">
                                     {(item.data.changes ?? []).map((change) => (
                                       <tr key={change.field}><td className="px-3 py-2 font-semibold text-slate-700">{customerFieldLabel(change.field)}</td><td className="px-3 py-2 text-slate-600">{protectedActivityValue(change.field, change.previousValue)}</td><td className="px-3 py-2 text-slate-800">{protectedActivityValue(change.field, change.newValue)}</td></tr>
                                     ))}
                                   </tbody>
                                 </table>
                               </div>
                             </div>
                           )}
                           <p className="mt-3 text-xs text-slate-400">{item.actor ? `Recorded by ${item.actor}` : "System recorded"}</p>
                        </article>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
          {!activityLoading && activityTotal > 0 && (
            <div className="border-t border-slate-100 px-5 py-4">
              <Pagination
                page={activityPage}
                totalPages={activityPages}
                total={activityTotal}
                pageSize={ACTIVITY_PAGE_SIZE}
                onPageChange={(nextPage) => void loadActivity(nextPage, activityFilter).catch((e) => setError(e.message))}
                label="activity records"
              />
            </div>
          )}
        </section>
      )}

      {documentPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4" role="dialog" aria-modal="true" aria-label={`Preview ${documentPreview.document.title}`}>
          <div className="flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between gap-4 border-b border-slate-200 px-5 py-3">
              <div className="min-w-0">
                <h2 className="truncate font-semibold text-slate-900">{documentPreview.document.title}</h2>
                <p className="truncate text-xs text-slate-500">{documentPreview.document.fileName ?? documentPreview.document.documentReference ?? "Customer document"}</p>
              </div>
              <button type="button" onClick={() => setDocumentPreview(null)} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Close</button>
            </div>
            <iframe title={documentPreview.document.title} src={documentPreview.url} className="min-h-0 flex-1 bg-slate-100" />
          </div>
        </div>
      )}
    </div>
  );
}
