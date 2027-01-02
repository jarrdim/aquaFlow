const TOKEN_KEY = "aquaflow_token";
const USER_KEY = "aquaflow_user";
let redirectingToLogin = false;

export type SessionUser = {
  userId: string;
  username: string;
  userType?: string;
  firstName?: string;
  lastName?: string;
  roles: string[];
  permissions?: string[];
};

export function setSessionUser(user: SessionUser) {
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}
export function getSessionUser(): SessionUser | null {
  try {
    const stored = localStorage.getItem(USER_KEY);
    if (stored) return JSON.parse(stored) as SessionUser;
    return null;
  } catch {
    return null;
  }
}
export function hasSession() {
  return getSessionUser() !== null;
}
export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  sessionStorage.removeItem("aquaflow_reading_queue");
}

function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

type RequestOptions = RequestInit & { timeoutMs?: number };

async function fetchWithReadRetry(path: string, options: RequestOptions) {
  const { timeoutMs = 30_000, ...fetchOptions } = options;
  const method = String(fetchOptions.method ?? "GET").toUpperCase();
  const maxAttempts = method === "GET" ? 4 : 1;
  const retryDelays = [250, 750, 1500];
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const timeoutController = new AbortController();
    const abortFromCaller = () => timeoutController.abort(fetchOptions.signal?.reason);
    const timeout = window.setTimeout(() => timeoutController.abort(), timeoutMs);
    fetchOptions.signal?.addEventListener("abort", abortFromCaller, { once: true });
    try {
      const response = await fetch(`/api${path}`, {
        ...fetchOptions,
        credentials: fetchOptions.credentials ?? "include",
        signal: timeoutController.signal,
      });
      const contentType = response.headers.get("content-type") ?? "";
      const transientServerFailure =
        [502, 503, 504].includes(response.status) ||
        (response.status === 500 && !contentType.includes("application/json"));
      if (
        method === "GET" &&
        transientServerFailure &&
        attempt < maxAttempts - 1
      ) {
        await wait(retryDelays[attempt]);
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (method !== "GET" || attempt === maxAttempts - 1) break;
      await wait(retryDelays[attempt]);
    } finally {
      window.clearTimeout(timeout);
      fetchOptions.signal?.removeEventListener("abort", abortFromCaller);
    }
  }

  throw new Error(
    lastError instanceof Error
      ? `Could not connect to the server. Please try again. (${lastError.message})`
      : "Could not connect to the server. Please try again.",
  );
}

async function request(path: string, options: RequestOptions = {}) {
  const requestOptions: RequestOptions = {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    },
  };
  const res = await fetchWithReadRetry(path, requestOptions);
  if (!res.ok) {
    const responseText = await res.text().catch(() => "");
    let body: any = {};
    try {
      body = responseText ? JSON.parse(responseText) : {};
    } catch {
      body = {};
    }

    // Treat a 401 from an authenticated request as a session boundary, clear
    // the local display record, and preserve the page for the next sign-in.
    if (res.status === 401 && hasSession() && path !== "/auth/login") {
      clearToken();
      if (!redirectingToLogin && window.location.pathname !== "/login") {
        redirectingToLogin = true;
        const next = `${window.location.pathname}${window.location.search}`;
        window.location.replace(
          `/login?reason=expired&next=${encodeURIComponent(next)}`,
        );
      }
      throw new Error("Your session has expired. Please sign in again.");
    }

    if (body.error) {
      // Zod flatten returns { fieldErrors: { field: string[] }, formErrors: string[] }
      // Parse it into a readable message and attach structured fieldErrors for inline display
      if (
        typeof body.error === "object" &&
        (body.error.fieldErrors || body.error.formErrors)
      ) {
        const msgs: string[] = [];
        for (const [field, errs] of Object.entries(
          body.error.fieldErrors ?? ({} as Record<string, string[]>),
        )) {
          const label = field
            .replace(/([A-Z])/g, " $1")
            .replace(/^./, (s) => s.toUpperCase());
          msgs.push(`${label}: ${(errs as string[]).join(", ")}`);
        }
        if ((body.error.formErrors as string[])?.length) {
          msgs.push(...(body.error.formErrors as string[]));
        }
        const err: any = new Error(msgs.join("\n") || "Validation failed");
        err.fieldErrors = body.error.fieldErrors ?? {};
        throw err;
      }
      const err: any = new Error(
        typeof body.error === "string"
          ? body.error
          : JSON.stringify(body.error),
      );
      err.status = res.status;
      if (body.code) err.code = body.code;
      if (body.details) err.details = body.details;
      throw err;
    }
    const plainResponse = responseText
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 500);
    const requestId =
      res.headers.get("x-request-id") ?? res.headers.get("cf-ray") ?? "";
    const details = plainResponse
      ? `: ${plainResponse}`
      : res.statusText
        ? `: ${res.statusText}`
        : "";
    const requestError: any = new Error(
      `HTTP ${res.status}${details}${requestId ? ` (request ${requestId})` : ""}`,
    );
    requestError.status = res.status;
    requestError.requestId = requestId;
    throw requestError;
  }
  if (res.status === 204) return null;
  return res.json();
}

async function protectedBlobUrl(path: string) {
  const normalized = path.startsWith("/api/") ? path.slice(4) : path;
  const response = await fetchWithReadRetry(normalized, {
    credentials: "include",
  });
  if (!response.ok) throw new Error("Protected content could not be loaded");
  return URL.createObjectURL(await response.blob());
}

export const api = {
  getPublicContact: () => request("/settings/public-contact"),
  getTurnstileConfig: () => request("/auth/turnstile-config"),
  login: (username: string, password: string, turnstileToken = "") =>
    request("/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password, ...(turnstileToken ? { turnstileToken } : {}) }),
    }),
  logout: () => request("/auth/logout", { method: "POST", body: "{}" }),
  listCustomers: (search = "", page = 1, status = "", meterAssignment = "") =>
    request(
      `/customers?search=${encodeURIComponent(search)}&page=${page}${status ? `&status=${encodeURIComponent(status)}` : ""}${meterAssignment ? `&meterAssignment=${encodeURIComponent(meterAssignment)}` : ""}`,
    ),
  getCustomer: (id: string) => request(`/customers/${id}`),
  getCustomerActivity: (id: string, page = 1, pageSize = 25, group = "") => {
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (group && group !== "ALL") query.set("group", group);
    return request(`/customers/${id}/activity?${query.toString()}`);
  },
  createCustomer: (data: Record<string, unknown>) =>
    request("/customers", { method: "POST", body: JSON.stringify(data) }),
  updateCustomer: (id: string, data: Record<string, unknown>) =>
    request(`/customers/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
  removeCustomer: (id: string) =>
    request(`/customers/${id}`, { method: "DELETE" }),
  clearMistakenCustomer: (id: string, data: { confirmation: string; reason: string }) =>
    request(`/customers/${id}/clear-mistake`, { method: "POST", body: JSON.stringify(data) }),
  createCustomerPortalAccess: (id: string, data: { phoneNumber: string; password: string }) =>
    request(`/customers/${id}/portal-access`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  linkCustomerPortalAccount: (id: string, accountId: string, reason: string) =>
    request(`/customers/${id}/portal-access/accounts`, {
      method: "POST",
      body: JSON.stringify({ accountId, reason }),
    }),
  releaseCustomerPortalAccountConflict: (id: string, accountId: string, reason: string) =>
    request(`/customers/${id}/portal-access/accounts/${accountId}/release-conflict`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),
  updateCustomerPortalAccount: (
    id: string,
    accountId: string,
    action: "SET_DEFAULT" | "ACTIVATE" | "SUSPEND",
    reason: string,
  ) =>
    request(`/customers/${id}/portal-access/accounts/${accountId}`, {
      method: "PATCH",
      body: JSON.stringify({ action, reason }),
    }),
  bulkUpdateCustomerStatus: (customerIds: string[], status: string) =>
    request("/customers/bulk-status", {
      method: "PATCH",
      body: JSON.stringify({ customerIds, status }),
    }),
  bulkImportCustomers: (customers: Record<string, unknown>[]) =>
    request("/customers/bulk-import", {
      method: "POST",
      body: JSON.stringify({ customers }),
    }),

  listZones: () => request("/lookups/zones"),
  listServiceAreas: (zoneId?: string) =>
    request(`/lookups/service-areas${zoneId ? `?zoneId=${zoneId}` : ""}`),
  listRoutes: (zoneId?: string) =>
    request(`/lookups/routes${zoneId ? `?zoneId=${zoneId}` : ""}`),
  listCategories: () => request("/lookups/customer-categories"),
  listServiceRequestTypes: () => request("/lookups/service-request-types"),
  listMeterCatalogue: () => request("/lookups/meter-catalogue"),

  listSetupRecords: (resource: string) => request(`/setups/${encodeURIComponent(resource)}`),
  getSetupLookups: () => request("/setups/lookups"),
  createSetupRecord: (resource: string, data: Record<string, unknown>) =>
    request(`/setups/${encodeURIComponent(resource)}`, { method: "POST", body: JSON.stringify(data) }),
  updateSetupRecord: (resource: string, id: string, data: Record<string, unknown>) =>
    request(`/setups/${encodeURIComponent(resource)}/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(data) }),
  deactivateSetupRecord: (resource: string, id: string) =>
    request(`/setups/${encodeURIComponent(resource)}/${encodeURIComponent(id)}`, { method: "DELETE" }),

  listProperties: (customerId?: string) =>
    request(`/properties${customerId ? `?customerId=${customerId}` : ""}`),
  createProperty: (data: Record<string, unknown>) =>
    request("/properties", { method: "POST", body: JSON.stringify(data) }),
  updateProperty: (id: string, data: Record<string, unknown>) =>
    request(`/properties/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  bulkImportProperties: (properties: Record<string, unknown>[]) =>
    request("/properties/bulk-import", {
      method: "POST",
      body: JSON.stringify({ properties }),
    }),

  createAccount: (data: Record<string, unknown>) =>
    request("/accounts", { method: "POST", body: JSON.stringify(data) }),
  activateAccount: (id: string) =>
    request(`/accounts/${id}/activate`, { method: "PATCH" }),
  updateAccountStatus: (id: string, accountStatus: string) =>
    request(`/accounts/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ accountStatus }),
    }),
  bulkImportAccounts: (accounts: Record<string, unknown>[]) =>
    request("/accounts/bulk-import", {
      method: "POST",
      body: JSON.stringify({ accounts }),
    }),
  bulkImportAccountBalances: (balances: Record<string, unknown>[]) =>
    request("/accounts/bulk-balance-import", {
      method: "POST",
      body: JSON.stringify({ balances }),
    }),
  previewAccountBalanceReconciliation: (accountNumber: string) =>
    request(`/accounts/${encodeURIComponent(accountNumber)}/balance-reconciliation`),
  reconcileAccountBalance: (accountNumber: string, reason: string) =>
    request(`/accounts/${encodeURIComponent(accountNumber)}/balance-reconciliation`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),
  listAccounts: (search = "", take = 8, accountId = "", accountIds: string[] = []) =>
    request(
      `/accounts?search=${encodeURIComponent(search)}&take=${encodeURIComponent(String(take))}${accountId ? `&accountId=${encodeURIComponent(accountId)}` : ""}${accountIds.length ? `&accountIds=${encodeURIComponent(accountIds.join(","))}` : ""}`,
    ),
  listActiveAccounts: () => request("/accounts?status=ACTIVE&all=true"),
  listReadingAccounts: () =>
    request("/accounts?statuses=ACTIVE%2CSUSPENDED&all=true"),
  accountStatusReport: () => request("/accounts?all=true"),

  meterDashboard: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/meters/dashboard${query ? `?${query}` : ""}`);
  },
  listMeters: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/meters${query ? `?${query}` : ""}`);
  },
  getMeter: (id: string) => request(`/meters/${id}`),
  getMeterHistory: (id: string) => request(`/meters/${id}/history`),
  updateMeter: (id: string, data: Record<string, unknown>) =>
    request(`/meters/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
  createMeter: (data: Record<string, unknown>) =>
    request("/meters", { method: "POST", body: JSON.stringify(data) }),
  bulkCreateMeters: (items: Record<string, unknown>[]) =>
    request("/meters/bulk", {
      method: "POST",
      body: JSON.stringify({ items }),
    }),
  bulkAssignMeters: (items: Record<string, unknown>[]) =>
    request("/meters/bulk-assign", {
      method: "POST",
      body: JSON.stringify({ items }),
    }),
  validateMeterImport: (items: Record<string, unknown>[]) =>
    request("/meters/bulk/validate", {
      method: "POST",
      body: JSON.stringify({ items }),
    }),
  updateMeterStatus: (id: string, data: Record<string, unknown>) =>
    request(`/meters/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
  updateMeterInstallation: (id: string, data: Record<string, unknown>) =>
    request(`/meters/${id}/installation`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
  listMeterAccounts: (q = "", accountId = "") => {
    const query = new URLSearchParams();
    if (q) query.set("q", q);
    if (accountId) query.set("accountId", accountId);
    const suffix = query.toString();
    return request(`/meters/accounts${suffix ? `?${suffix}` : ""}`);
  },
  listBoreholes: () => request("/meters/boreholes"),
  createBorehole: (data: Record<string, unknown>) =>
    request("/meters/boreholes", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  assignMeter: (data: Record<string, unknown>) =>
    request("/meters/assign", { method: "POST", body: JSON.stringify(data) }),
  listMeterAlerts: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/meters/alerts${query ? `?${query}` : ""}`);
  },
  dismissMeterAlert: (id: string) =>
    request(`/meters/alerts/${id}/dismiss`, { method: "PATCH" }),
  createMeterWorkOrder: (data: Record<string, unknown>) =>
    request("/meters/work-orders", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  listMeterReplacements: (status = "") =>
    request(`/meters/replacements${status ? `?status=${status}` : ""}`),
  getDirectReplacementOptions: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
    return request(`/meters/replacements/direct/options${query ? `?${query}` : ""}`);
  },
  createDirectMeterReplacement: (data: Record<string, unknown>) =>
    request("/meters/replacements/direct", { method: "POST", body: JSON.stringify(data) }),
  previewDirectMeterReplacement: (data: Record<string, unknown>) =>
    request("/meters/replacements/direct/preview", { method: "POST", body: JSON.stringify(data) }),
  getDirectMeterServiceOptions: (search = "") =>
    request(`/meters/service-actions/direct/options${search ? `?search=${encodeURIComponent(search)}` : ""}`),
  getEligibleDirectReconnections: () =>
    request("/meters/service-actions/direct/reconnection/eligible"),
  getDirectMeterServiceHistory: (page = 1, pageSize = 10, search = "") => {
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (search.trim()) query.set("search", search.trim());
    return request(`/meters/service-actions/direct/history?${query.toString()}`);
  },
  previewDirectMeterDisconnection: (data: Record<string, unknown>) =>
    request("/meters/service-actions/direct/disconnection/preview", { method: "POST", body: JSON.stringify(data) }),
  createDirectMeterDisconnection: (data: Record<string, unknown>) =>
    request("/meters/service-actions/direct/disconnect", { method: "POST", body: JSON.stringify(data) }),
  createDirectMeterReconnection: (data: Record<string, unknown>) =>
    request("/meters/service-actions/direct/reconnect", { method: "POST", body: JSON.stringify(data) }),
  createDirectReconnectionRequest: (data: Record<string, unknown>) =>
    request("/meters/service-actions/direct/reconnection/request", { method: "POST", body: JSON.stringify(data) }),
  requestDirectReconnectionStk: (data: Record<string, unknown>) =>
    request("/meters/service-actions/direct/reconnection/payment/stk", { method: "POST", body: JSON.stringify(data) }),
  refreshDirectReconnectionPayment: (accountId: string) =>
    request("/meters/service-actions/direct/reconnection/payment/status", { method: "POST", body: JSON.stringify({ accountId }) }),
  resetDirectReconnectionPayment: (data: Record<string, unknown>) =>
    request("/meters/service-actions/direct/reconnection/payment/reset", { method: "POST", body: JSON.stringify(data) }),
  applyDirectReconnectionCredit: (data: Record<string, unknown>) =>
    request("/meters/service-actions/direct/reconnection/payment/credit", { method: "POST", body: JSON.stringify(data) }),
  getMeterReplacement: (id: string) => request(`/meters/replacements/${id}`),
  createMeterReplacement: (data: Record<string, unknown>) =>
    request("/meters/replacements", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateMeterReplacement: (id: string, data: Record<string, unknown>) =>
    request(`/meters/replacements/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  decideMeterReplacement: (
    id: string,
    decision: "APPROVE" | "REJECT" | "RETURN",
    comments: string,
  ) =>
    request(`/meters/replacements/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ decision, comments }),
    }),

  readingDashboard: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/readings/dashboard/summary${query ? `?${query}` : ""}`);
  },
  listReadingPeriodGroups: () => request("/readings/period-groups"),
  createReadingPeriodGroup: (data: Record<string, unknown>) =>
    request("/readings/period-groups", { method: "POST", body: JSON.stringify(data) }),
  listReadingCycles: (status = "", billingPeriodGroupId = "") => {
    const query = new URLSearchParams(
      Object.entries({ status, billingPeriodGroupId }).filter(([, value]) => value),
    ).toString();
    return request(`/readings/cycles${query ? `?${query}` : ""}`);
  },
  createReadingCycle: (data: Record<string, unknown>) =>
    request("/readings/cycles", { method: "POST", body: JSON.stringify(data) }),
  updateReadingCycle: (id: string, data: Record<string, unknown>) =>
    request(`/readings/cycles/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
  updateReadingCycleStatus: (id: string, status: string) =>
    request(`/readings/cycles/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),
  assignReadingCyclePeriodGroup: (id: string, billingPeriodGroupId: string) =>
    request(`/readings/cycles/${id}/period-group`, {
      method: "PATCH",
      body: JSON.stringify({ billingPeriodGroupId }),
    }),
  listReadingOfficers: () => request("/readings/officers"),
  listReadingStaffCandidates: () => request("/readings/staff-candidates"),
  createReadingOfficer: (data: Record<string, unknown>) =>
    request("/readings/officers", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  listRouteAssignments: (cycleId = "") =>
    request(
      `/readings/assignments${cycleId ? `?cycleId=${encodeURIComponent(cycleId)}` : ""}`,
    ),
  assignReadingRoute: (data: Record<string, unknown>) =>
    request("/readings/assignments", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  assignReadingRoutesBulk: (data: Record<string, unknown>) =>
    request("/readings/assignments/bulk", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateRouteAssignmentStatus: (id: string, status: string) =>
    request(`/readings/assignments/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),
  deleteRouteAssignment: (id: string) =>
    request(`/readings/assignments/${id}`, { method: "DELETE" }),
  readingWorklist: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/readings/worklist${query ? `?${query}` : ""}`);
  },
  readingWorklistCapturedCount: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/readings/worklist/captured-count${query ? `?${query}` : ""}`);
  },
  listReadings: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/readings${query ? `?${query}` : ""}`);
  },
  pendingReadingCount: () => request("/readings/pending-count"),
  captureReading: (data: Record<string, unknown>) =>
    request("/readings", { method: "POST", body: JSON.stringify(data) }),
  syncReadings: (readings: Record<string, unknown>[]) =>
    request("/readings/sync", {
      method: "POST",
      body: JSON.stringify({ readings }),
    }),
  bulkImportCurrentReadings: (items: Record<string, unknown>[]) =>
    request("/readings/bulk-import-current", {
      method: "POST",
      body: JSON.stringify({ items }),
    }),
  decideReading: (
    id: string,
    decision: "APPROVED" | "REJECTED",
    comments: string,
  ) =>
    request(`/readings/${id}/decision`, {
      method: "PATCH",
      body: JSON.stringify({ decision, comments }),
    }),
  bulkDecideReadings: (
    readingIds: string[],
    decision: "APPROVED" | "REJECTED",
    comments: string,
  ) =>
    request("/readings/bulk-decision", {
      method: "PATCH",
      body: JSON.stringify({ readingIds, decision, comments }),
    }),
  resubmitRejectedReading: (id: string, currentReading: number, comments: string) =>
    request(`/readings/${encodeURIComponent(id)}/resubmit`, {
      method: "PATCH",
      body: JSON.stringify({ currentReading, comments }),
    }),
  readingProgress: (cycleId: string) =>
    request(
      `/readings/reports/progress?cycleId=${encodeURIComponent(cycleId)}`,
    ),
  dailyIncomeReport: (from: string, to: string, channelId = "", zoneId = "") => {
    const query = new URLSearchParams(
      Object.entries({ from, to, channelId, zoneId }).filter(([, value]) => value),
    ).toString();
    return request(`/reports/daily-income?${query}`);
  },
  meterReadingCoverageReport: (cycleId: string) =>
    request(`/reports/meter-reading-coverage?cycleId=${encodeURIComponent(cycleId)}`),
  tariffDashboard: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/tariffs/dashboard${query ? `?${query}` : ""}`);
  },
  listTariffs: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/tariffs${query ? `?${query}` : ""}`);
  },
  getTariff: (id: string) => request(`/tariffs/${id}`),
  createTariff: (data: Record<string, unknown>) =>
    request("/tariffs", { method: "POST", body: JSON.stringify(data) }),
  updateTariff: (id: string, data: Record<string, unknown>) =>
    request(`/tariffs/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
  saveTariffBands: (id: string, bands: Record<string, unknown>[]) =>
    request(`/tariffs/${id}/bands`, {
      method: "PUT",
      body: JSON.stringify({ bands }),
    }),
  simulateTariff: (id: string, data: Record<string, unknown>) =>
    request(`/tariffs/${id}/simulate`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  simulateTariffBulk: (id: string, fallbackConsumption: number) =>
    request(`/tariffs/${id}/simulate/bulk`, {
      method: "POST",
      body: JSON.stringify({ fallbackConsumption }),
    }),
  submitTariff: (id: string) =>
    request(`/tariffs/${id}/submit`, { method: "POST" }),
  listTariffApprovals: () => request("/tariffs/approvals"),
  decideTariff: (
    id: string,
    decision: "APPROVE" | "REJECT" | "RETURN",
    comments: string,
  ) =>
    request(`/tariffs/${id}/decision`, {
      method: "PATCH",
      body: JSON.stringify({ decision, comments }),
    }),
  activateTariff: (id: string, mode: "NOW" | "AUTO_ON_DATE", reason: string) =>
    request(`/tariffs/${id}/activate`, {
      method: "POST",
      body: JSON.stringify({ mode, reason }),
    }),
  listTariffAssignments: () => request("/tariffs/assignments"),

  billingDashboard: (billingCycleId = "", billingPeriodGroupId = "") =>
    request(
      `/billing/dashboard${billingCycleId ? `?billingCycleId=${encodeURIComponent(billingCycleId)}` : billingPeriodGroupId ? `?billingPeriodGroupId=${encodeURIComponent(billingPeriodGroupId)}` : ""}`,
    ),
  listBillingPeriodGroups: () => request("/billing/period-groups"),
  createBillingPeriodGroup: (data: Record<string, unknown>) =>
    request("/billing/period-groups", { method: "POST", body: JSON.stringify(data) }),
  updateBillingPeriodGroup: (id: string, data: Record<string, unknown>) =>
    request(`/billing/period-groups/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  listBillingCycles: (status = "") =>
    request(
      `/billing/cycles${status ? `?status=${encodeURIComponent(status)}` : ""}`,
    ),
  createBillingCycle: (data: Record<string, unknown>) =>
    request("/billing/cycles", { method: "POST", body: JSON.stringify(data) }),
  updateBillingCycleStatus: (id: string, status: string, reason: string) =>
    request(`/billing/cycles/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status, reason }),
    }),
  previewBills: (filters: Record<string, string | boolean> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters)
        .filter(([, value]) => value !== "" && value !== undefined)
        .map(([key, value]) => [key, String(value)]),
    ).toString();
    return request(`/billing/preview${query ? `?${query}` : ""}`);
  },
  generateBills: (data: Record<string, unknown>) =>
    request("/billing/generate", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  listBills: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/billing/bills${query ? `?${query}` : ""}`);
  },
  listBillApprovalQueue: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/billing/bills/approval-queue${query ? `?${query}` : ""}`);
  },
  listBillPostingCandidates: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/billing/bills/posting-candidates${query ? `?${query}` : ""}`);
  },
  listBillingPeriodRecords: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/billing/period-records${query ? `?${query}` : ""}`);
  },
  getBill: (id: string) => request(`/billing/bills/${id}`),
  listReadingCorrectionCandidates: (search = "") => request(`/billing/reading-corrections/candidates${search ? `?search=${encodeURIComponent(search)}` : ""}`),
  previewReadingCorrection: (data: Record<string, unknown>) => request("/billing/reading-corrections/preview", { method: "POST", body: JSON.stringify(data) }),
  correctReading: (data: Record<string, unknown>) => request("/billing/reading-corrections", { method: "POST", body: JSON.stringify(data) }),
  getDisconnectionReadingCorrection: (sourceId: string) => request(`/billing/reading-corrections/disconnections/${encodeURIComponent(sourceId)}`),
  previewDisconnectionReadingCorrection: (data: Record<string, unknown>) => request("/billing/reading-corrections/disconnections/preview", { method: "POST", body: JSON.stringify(data) }),
  correctDisconnectionReading: (data: Record<string, unknown>) => request("/billing/reading-corrections/disconnections", { method: "POST", body: JSON.stringify(data) }),
  getReplacementReadingCorrection: (sourceId: string) => request(`/billing/reading-corrections/replacements/${encodeURIComponent(sourceId)}`),
  previewReplacementReadingCorrection: (data: Record<string, unknown>) => request("/billing/reading-corrections/replacements/preview", { method: "POST", body: JSON.stringify(data) }),
  correctReplacementReading: (data: Record<string, unknown>) => request("/billing/reading-corrections/replacements", { method: "POST", body: JSON.stringify(data) }),
  listReadingCorrections: () => request("/billing/reading-corrections"),
  decideBills: (
    billIds: string[],
    decision: "APPROVE" | "REJECT" | "RETURN",
    comments: string,
  ) =>
    request("/billing/bills/decision", {
      method: "PATCH",
      body: JSON.stringify({ billIds, decision, comments }),
    }),
  postBillingCycle: (id: string, reason: string) =>
    request(`/billing/cycles/${id}/post`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),
  postBills: (billIds: string[], reason: string) =>
    request("/billing/bills/post", {
      method: "POST",
      body: JSON.stringify({ billIds, reason }),
    }),
  sendBillNotifications: (data: Record<string, unknown>) =>
    request("/billing/notifications", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  clearBillNotifications: (billIds: string[], reason: string) =>
    request("/billing/notifications/clear", {
      method: "PATCH",
      body: JSON.stringify({ billIds, reason }),
    }),
  getCustomerStatement: (accountId: string, from = "", to = "") =>
    request(
      `/billing/statements/${accountId}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    ),
  listBillingAdjustments: (status = "") =>
    request(
      `/billing/adjustments${status ? `?status=${encodeURIComponent(status)}` : ""}`,
    ),
  createBillingAdjustment: (data: Record<string, unknown>) =>
    request("/billing/adjustments", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  decideBillingAdjustment: (
    id: string,
    decision: "APPROVE" | "REJECT" | "RETURN",
    comments: string,
  ) =>
    request(`/billing/adjustments/${id}/decision`, {
      method: "PATCH",
      body: JSON.stringify({ decision, comments }),
    }),
  decideBillingAdjustments: (
    adjustmentIds: string[],
    decision: "APPROVE" | "REJECT" | "RETURN",
    comments: string,
  ) =>
    request("/billing/adjustments/decision", {
      method: "PATCH",
      body: JSON.stringify({ adjustmentIds, decision, comments }),
    }),
  listAccountAdjustments: (status = "", search = "") => {
    const query = new URLSearchParams(
      Object.entries({ status, search }).filter(([, value]) => value),
    ).toString();
    return request(`/billing/account-adjustments${query ? `?${query}` : ""}`);
  },
  createAccountAdjustment: (data: Record<string, unknown>) =>
    request("/billing/account-adjustments", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  decideAccountAdjustments: (
    adjustmentIds: string[],
    decision: "APPROVE" | "REJECT" | "RETURN",
    comments: string,
  ) =>
    request("/billing/account-adjustments/decision", {
      method: "PATCH",
      body: JSON.stringify({ adjustmentIds, decision, comments }),
    }),
  listBillingAlerts: (status = "OPEN") =>
    request(`/billing/alerts?status=${encodeURIComponent(status)}`),
  resolveBillingAlert: (id: string) =>
    request(`/billing/alerts/${id}/resolve`, { method: "PATCH" }),
  billingAudit: (billingCycleId = "") =>
    request(
      `/billing/audit${billingCycleId ? `?billingCycleId=${encodeURIComponent(billingCycleId)}` : ""}`,
    ),
  paymentDashboard: (from = "", to = "", all = false) => {
    const query = new URLSearchParams(
      Object.entries({ from, to, all: all ? "true" : "" }).filter(([, value]) => value),
    ).toString();
    return request(`/payments/dashboard/summary${query ? `?${query}` : ""}`);
  },
  listPaymentChannels: () => request("/payments/channels"),
  listManualInvoices: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
    return request(`/invoices${query ? `?${query}` : ""}`);
  },
  getManualInvoice: (id: string) => request(`/invoices/${id}`),
  createManualInvoice: (data: Record<string, unknown>) =>
    request("/invoices", { method: "POST", body: JSON.stringify(data) }),
  approveManualInvoice: (id: string) =>
    request(`/invoices/${id}/approve`, { method: "POST" }),
  issueManualInvoice: (id: string) =>
    request(`/invoices/${id}/issue`, { method: "POST" }),
  sendManualInvoiceNotification: (id: string, channels: string[]) =>
    request(`/invoices/${id}/notifications`, { method: "POST", body: JSON.stringify({ channels }) }),
  cancelManualInvoice: (id: string, reason: string) =>
    request(`/invoices/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) }),
  payManualInvoice: (id: string, data: Record<string, unknown>) =>
    request(`/invoices/${id}/payments`, { method: "POST", body: JSON.stringify(data) }),
  unmatchedPaymentCount: () => request("/payments/unmatched/count"),
  listUnmatchedPayments: () => request("/payments/unmatched"),
  createPaymentChannel: (data: Record<string, unknown>) =>
    request("/payments/channels", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updatePaymentChannel: (id: string, data: Record<string, unknown>) =>
    request(`/payments/channels/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
  listPaymentAccounts: (q = "", includeAll = false, preferPaymentHistory = false) => {
    const query = new URLSearchParams();
    if (q) query.set("q", q);
    if (includeAll) query.set("includeAll", "true");
    if (preferPaymentHistory) query.set("preferPaymentHistory", "true");
    const suffix = query.toString();
    return request(`/payments/accounts${suffix ? `?${suffix}` : ""}`);
  },
  paymentAccountCount: () => request("/payments/accounts/count"),
  listPayments: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/payments${query ? `?${query}` : ""}`);
  },
  listDailyCollections: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams({ ...filters, includeBillItems: "true" }).toString();
    return request(`/payments?${query}`);
  },
  recordPayment: (data: Record<string, unknown>) =>
    request("/payments/record", { method: "POST", body: JSON.stringify(data) }),
  importHistoricalReceipts: (receipts: Record<string, unknown>[]) =>
    request("/payments/historical-receipts/import", {
      method: "POST",
      body: JSON.stringify({ receipts }),
    }),
  ingestMpesaPayment: (data: Record<string, unknown>) =>
    request("/payments/mpesa", { method: "POST", body: JSON.stringify(data) }),
  getMpesaConfig: () => request("/payments/mpesa/config"),
  getMpesaC2bConfig: () => request("/payments/mpesa/c2b/config"),
  registerMpesaC2bUrls: () =>
    request("/payments/mpesa/c2b/register", { method: "POST" }),
  getPublicPaymentLink: (token: string) =>
    request(`/payments/public-link/${encodeURIComponent(token)}`),
  initiatePublicPayment: (
    token: string,
    data: { phoneNumber: string; amount: number },
  ) =>
    request(`/payments/public-link/${encodeURIComponent(token)}/stk`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  getPublicPaymentStatus: (token: string, id: string) =>
    request(
      `/payments/public-link/${encodeURIComponent(token)}/stk/${encodeURIComponent(id)}`,
    ),
  initiateMpesaStk: (data: Record<string, unknown>) =>
    request("/payments/mpesa/stk", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  listMpesaStkRequests: (accountId = "") =>
    request(
      `/payments/mpesa/stk${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ""}`,
    ),
  getMpesaStkRequest: (id: string) => request(`/payments/mpesa/stk/${id}`),
  allocatePayment: (id: string, allocations: Array<{ accountId: string; amount: number }>, reason: string) =>
    request(`/payments/${id}/allocate`, {
      method: "PATCH",
      body: JSON.stringify({ allocations, reason }),
    }),
  getReceipt: (id: string) => request(`/payments/receipts/${id}`),
  listPaymentReversals: (status = "") =>
    request(
      `/payments/reversals/list${status ? `?status=${encodeURIComponent(status)}` : ""}`,
    ),
  requestPaymentReversal: (data: Record<string, unknown>) =>
    request("/payments/reversals", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  decidePaymentReversal: (
    id: string,
    decision: "APPROVE" | "REJECT",
    comments: string,
  ) =>
    request(`/payments/reversals/${id}/decision`, {
      method: "PATCH",
      body: JSON.stringify({ decision, comments }),
    }),
  paymentAudit: () => request("/payments/audit/events"),
  listReconciliationBatches: () => request("/payments/reconciliation/batches"),
  createReconciliationBatch: (data: Record<string, unknown>) =>
    request("/payments/reconciliation/batches", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  notificationDashboard: () => request("/notifications/dashboard"),
  notificationQueueCount: () => request("/notifications/queue/count"),
  notificationTargets: () => request("/notifications/targets"),
  notificationAudience: (filters: Record<string, string>) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value !== ""),
    ).toString();
    return request(`/notifications/audience?${query}`);
  },
  notificationBroadcastAudience: () => request("/notifications/broadcast-audience"),
  sendGeneralSmsBroadcast: (data: Record<string, unknown>) =>
    request("/notifications/send-general-broadcast", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  mobileAppLaunchAudience: () => request("/notifications/mobile-app-launch/audience"),
  prepareMobileAppLaunch: (data: { selectionMode: "SELECTED" | "ALL"; customerIds: string[]; batchSize?: number }) =>
    request("/notifications/mobile-app-launch/prepare", {
      method: "POST",
      body: JSON.stringify({ confirmation: "GENERATE AND QUEUE", ...data }),
      timeoutMs: 120_000,
    }),
  listNotifications: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/notifications${query ? `?${query}` : ""}`);
  },
  sendNotification: (data: Record<string, unknown>) =>
    request("/notifications/send", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  sendBulkNotification: (data: Record<string, unknown>) =>
    request("/notifications/send-bulk", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  processNotifications: (notificationIds?: string[], batchSize = 200) =>
    request("/notifications/process", {
      method: "POST",
      body: JSON.stringify({ notificationIds, batchSize }),
      // Live providers receive a personalized request for each notification,
      // so an operator-selected batch can legitimately exceed 30 seconds.
      timeoutMs: 10 * 60_000,
    }),
  removeQueuedNotifications: (notificationIds: string[]) =>
    request("/notifications/queue", {
      method: "DELETE",
      body: JSON.stringify({ notificationIds }),
    }),
  retryNotification: (id: string) =>
    request(`/notifications/${id}/retry`, { method: "POST" }),
  resendNotification: (id: string) =>
    request(`/notifications/${id}/resend`, { method: "POST" }),
  listNotificationTemplates: () => request("/notifications/templates"),
  createNotificationTemplate: (data: Record<string, unknown>) =>
    request("/notifications/templates", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateNotificationTemplate: (id: string, data: Record<string, unknown>) =>
    request(`/notifications/templates/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
  listNotificationProviders: () => request("/notifications/providers"),
  createNotificationProvider: (data: Record<string, unknown>) =>
    request("/notifications/providers", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateNotificationProvider: (id: string, data: Record<string, unknown>) =>
    request(`/notifications/providers/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
  configureSmtpProvider: (id: string, data: Record<string, unknown>) =>
    request(`/notifications/providers/${id}/smtp`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  configureOnfonProvider: (id: string, data: Record<string, unknown>) =>
    request(`/notifications/providers/${id}/onfon`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  getOnfonBalance: (id: string) =>
    request(`/notifications/providers/${id}/onfon/balance`),
  testOnfonProvider: (id: string, recipient: string, message: string) =>
    request(`/notifications/providers/${id}/onfon/test`, {
      method: "POST",
      body: JSON.stringify({ recipient, message }),
    }),
  testNotificationProvider: (id: string, recipient: string) =>
    request(`/notifications/providers/${id}/test`, {
      method: "POST",
      body: JSON.stringify({ recipient }),
    }),
  arrearsDashboard: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/arrears/dashboard${query ? `?${query}` : ""}`);
  },
  listArrearsAccounts: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/arrears/accounts${query ? `?${query}` : ""}`);
  },
  getDebtProfile: (id: string, asOf = "") =>
    request(`/arrears/accounts/${id}${asOf ? `?asOf=${encodeURIComponent(asOf)}` : ""}`),
  sendArrearsReminders: (data: Record<string, unknown>) =>
    request("/arrears/reminders", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  listDebtNotices: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/arrears/notices${query ? `?${query}` : ""}`);
  },
  createDebtNotice: (data: Record<string, unknown>) =>
    request("/arrears/notices", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  requeueDebtNotice: (id: string) =>
    request(`/arrears/notices/${id}/requeue`, { method: "POST" }),
  deleteDebtNotice: (id: string) =>
    request(`/arrears/notices/${id}`, { method: "DELETE" }),
  deleteDebtNotices: (noticeIds: string[]) =>
    request("/arrears/notices", {
      method: "DELETE",
      body: JSON.stringify({ noticeIds }),
    }),
  decideDebtNotice: (
    id: string,
    decision: "APPROVE" | "REJECT" | "RETURN",
    comments: string,
  ) =>
    request(`/arrears/notices/${id}/decision`, {
      method: "PATCH",
      body: JSON.stringify({ decision, comments }),
    }),
  sendDebtNotice: (id: string) =>
    request(`/arrears/notices/${id}/send`, { method: "POST" }),
  decideDebtNotices: (
    noticeIds: string[],
    decision: "APPROVE" | "REJECT" | "RETURN",
    comments: string,
  ) =>
    request("/arrears/notices/decision", {
      method: "PATCH",
      body: JSON.stringify({ noticeIds, decision, comments }),
    }),
  listPaymentPlans: (status = "") =>
    request(`/arrears/plans${status ? `?status=${encodeURIComponent(status)}` : ""}`),
  createPaymentPlan: (data: Record<string, unknown>) =>
    request("/arrears/plans", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  decidePaymentPlan: (
    id: string,
    decision: "APPROVE" | "REJECT" | "RETURN",
    comments: string,
  ) =>
    request(`/arrears/plans/${id}/decision`, {
      method: "PATCH",
      body: JSON.stringify({ decision, comments }),
    }),
  cancelPaymentPlan: (id: string, reason: string) =>
    request(`/arrears/plans/${id}/cancel`, {
      method: "PATCH",
      body: JSON.stringify({ reason }),
    }),
  listPromisesToPay: (status = "") =>
    request(`/arrears/promises${status ? `?status=${encodeURIComponent(status)}` : ""}`),
  createPromiseToPay: (data: Record<string, unknown>) =>
    request("/arrears/promises", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updatePromiseStatus: (id: string, status: "KEPT" | "BROKEN" | "CANCELLED") =>
    request(`/arrears/promises/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),
  disconnectionEligible: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      [
        ...Object.entries(filters).filter(([, value]) => value),
        ["includeSummary", "true"],
      ],
    ).toString();
    return request(`/arrears/disconnections/eligible${query ? `?${query}` : ""}`);
  },
  listDisconnectionLists: (zoneId = "") => request(`/arrears/disconnections${zoneId ? `?zoneId=${encodeURIComponent(zoneId)}` : ""}`),
  createDisconnectionList: (data: Record<string, unknown>) =>
    request("/arrears/disconnections", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  decideDisconnectionList: (
    id: string,
    decision: "APPROVE" | "REJECT" | "RETURN",
    comments: string,
  ) =>
    request(`/arrears/disconnections/${id}/decision`, {
      method: "PATCH",
      body: JSON.stringify({ decision, comments }),
    }),
  decideDisconnectionLists: (
    disconnectionListIds: string[],
    decision: "APPROVE" | "REJECT" | "RETURN",
    comments: string,
  ) =>
    request("/arrears/disconnections/decision", {
      method: "PATCH",
      body: JSON.stringify({ disconnectionListIds, decision, comments }),
    }),
  listDebtWriteOffs: (status = "") =>
    request(`/arrears/write-offs${status ? `?status=${encodeURIComponent(status)}` : ""}`),
  createDebtWriteOff: (data: Record<string, unknown>) =>
    request("/arrears/write-offs", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  decideDebtWriteOff: (
    id: string,
    decision: "APPROVE" | "REJECT" | "RETURN",
    comments: string,
  ) =>
    request(`/arrears/write-offs/${id}/decision`, {
      method: "PATCH",
      body: JSON.stringify({ decision, comments }),
    }),
  debtRecoveryReport: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(
      Object.entries(filters).filter(([, value]) => value),
    ).toString();
    return request(`/arrears/recovery-report${query ? `?${query}` : ""}`);
  },
  arrearsAudit: (accountId = "") =>
    request(`/arrears/audit${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ""}`),
  adminDashboard: () => request("/admin/dashboard"),
  listAdminUsers: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
    return request(`/admin/users${query ? `?${query}` : ""}`);
  },
  listCustomerAppUsers: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
    return request(`/admin/customer-users${query ? `?${query}` : ""}`);
  },
  createAdminUser: (data: Record<string, unknown>) => request("/admin/users", { method: "POST", body: JSON.stringify(data) }),
  updateAdminUser: (id: string, data: Record<string, unknown>) => request(`/admin/users/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteAdminUser: (id: string) => request(`/admin/users/${id}`, { method: "DELETE" }),
  purgeAdminUser: (id: string) => request(`/admin/users/${id}/permanent`, { method: "DELETE" }),
  updateAdminUserRoles: (id: string, roleIds: string[], fieldProfile?: { employeeNumber: string; phoneNumber: string }) => request(`/admin/users/${id}/roles`, { method: "PUT", body: JSON.stringify({ roleIds, ...(fieldProfile ? { fieldProfile } : {}) }) }),
  listAdminRoles: () => request("/admin/roles"),
  createAdminRole: (data: Record<string, unknown>) => request("/admin/roles", { method: "POST", body: JSON.stringify(data) }),
  updateAdminRole: (id: string, data: Record<string, unknown>) => request(`/admin/roles/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  updateRolePermissions: (id: string, permissionIds: string[]) => request(`/admin/roles/${id}/permissions`, { method: "PUT", body: JSON.stringify({ permissionIds }) }),
  listAdminPermissions: () => request("/admin/permissions"),
  createAdminPermission: (data: Record<string, unknown>) => request("/admin/permissions", { method: "POST", body: JSON.stringify(data) }),
  updateAdminPermission: (id: string, data: Record<string, unknown>) => request(`/admin/permissions/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  serviceRequestDashboard: () => request("/service-requests/dashboard"),
  listServiceRequestTargets: (q = "") => request(`/service-requests/targets${q ? `?q=${encodeURIComponent(q)}` : ""}`),
  listServiceOfficers: () => request("/service-requests/officers"),
  listServiceRequests: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
    return request(`/service-requests${query ? `?${query}` : ""}`);
  },
  getServiceRequest: (id: string) => request(`/service-requests/${id}`),
  createServiceRequest: (data: Record<string, unknown>) => request("/service-requests", { method: "POST", body: JSON.stringify(data) }),
  assignServiceRequest: (id: string, data: Record<string, unknown>) => request(`/service-requests/${id}/assign`, { method: "PATCH", body: JSON.stringify(data) }),
  bulkAssignServiceRequests: (data: Record<string, unknown>) => request("/service-requests/bulk-assign", { method: "PATCH", body: JSON.stringify(data) }),
  updateServiceRequestStatus: (id: string, data: Record<string, unknown>) => request(`/service-requests/${id}/status`, { method: "PATCH", body: JSON.stringify(data) }),
  addServiceRequestComment: (id: string, comments: string) => request(`/service-requests/${id}/comments`, { method: "POST", body: JSON.stringify({ comments }) }),
  listReconnections: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
    return request(`/reconnections${query ? `?${query}` : ""}`);
  },
  getReconnection: (id: string) => request(`/reconnections/${id}`),
  decideReconnection: (id: string, data: Record<string, unknown>) =>
    request(`/reconnections/${id}/decision`, { method: "PATCH", body: JSON.stringify(data) }),
  createReconnectionWorkOrder: (id: string, data: Record<string, unknown>) =>
    request(`/reconnections/${id}/work-order`, { method: "POST", body: JSON.stringify(data) }),
  workOrderDashboard: () => request("/work-orders/dashboard"),
  workOrderLookups: () => request("/work-orders/lookups"),
  listWorkOrderTargets: (q = "", connectionApplicationId = "") => {
    const query = new URLSearchParams();
    if (q) query.set("q", q);
    if (connectionApplicationId) query.set("connectionApplicationId", connectionApplicationId);
    return request(`/work-orders/targets${query.size ? `?${query.toString()}` : ""}`);
  },
  listWorkOrders: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
    return request(`/work-orders${query ? `?${query}` : ""}`);
  },
  getWorkOrder: (id: string) => request(`/work-orders/${id}`),
  getProtectedBlobUrl: (path: string) => protectedBlobUrl(path),
  createWorkOrder: (data: Record<string, unknown>) => request("/work-orders", { method: "POST", body: JSON.stringify(data) }),
  assignWorkOrder: (id: string, data: Record<string, unknown>) => request(`/work-orders/${id}/assign`, { method: "PATCH", body: JSON.stringify(data) }),
  updateWorkOrderStatus: (id: string, data: Record<string, unknown>) => request(`/work-orders/${id}/status`, { method: "PATCH", body: JSON.stringify(data) }),
  requestWorkOrderReconnectionPayment: (id: string, data: Record<string, unknown> = {}) => request(`/work-orders/${id}/reconnection-payment`, { method: "POST", body: JSON.stringify(data) }),
  refreshWorkOrderReconnectionPayment: (id: string) => request(`/work-orders/${id}/reconnection-payment/status`, { method: "POST", body: "{}" }),
  recordWorkOrderReconnectionCash: (id: string, data: Record<string, unknown>) => request(`/work-orders/${id}/reconnection-payment/cash`, { method: "POST", body: JSON.stringify(data) }),
  addWorkOrderEvidence: (id: string, data: Record<string, unknown>) => request(`/work-orders/${id}/evidence`, { method: "POST", body: JSON.stringify(data) }),
  addWorkOrderConsumable: (id: string, data: Record<string, unknown>) => request(`/work-orders/${id}/consumables`, { method: "POST", body: JSON.stringify(data) }),
  verifyWorkOrder: (id: string, data: Record<string, unknown>) => request(`/work-orders/${id}/verify`, { method: "PATCH", body: JSON.stringify(data) }),
  closeWorkOrder: (id: string, notes: string) => request(`/work-orders/${id}/close`, { method: "PATCH", body: JSON.stringify({ notes }) }),
  connectionDashboard: () => request("/connections/dashboard"),
  connectionLookups: () => request("/connections/lookups"),
  listConnections: (filters: Record<string, string> = {}) => {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
    return request(`/connections${query ? `?${query}` : ""}`);
  },
  getConnection: (id: string) => request(`/connections/${id}`),
  createConnection: (data: Record<string, unknown>) =>
    request("/connections", { method: "POST", body: JSON.stringify(data) }),
  removeConnection: (id: string) =>
    request(`/connections/${id}`, { method: "DELETE" }),
  updateConnection: (id: string, data: Record<string, unknown>) =>
    request(`/connections/${id}/action`, { method: "PATCH", body: JSON.stringify(data) }),
  sendConnectionStk: (id: string, data: Record<string, unknown>) =>
    request(`/connections/${id}/stk`, { method: "POST", body: JSON.stringify(data) }),
  sendConnectionPaymentLink: (id: string) =>
    request(`/connections/${id}/payment-link`, { method: "POST", body: "{}" }),
  updateConnectionContact: (id: string, phoneNumber: string) =>
    request(`/connections/${id}/contact`, {
      method: "PATCH",
      body: JSON.stringify({ phoneNumber }),
    }),
  listConnectionC2bPayments: (id: string, reference = "") =>
    request(`/connections/${id}/c2b-payments${reference ? `?reference=${encodeURIComponent(reference)}` : ""}`),
  listConnectionCustomerCandidates: (id: string, search = "") =>
    request(`/connections/${id}/customer-candidates${search ? `?search=${encodeURIComponent(search)}` : ""}`),
  applyConnectionC2bPayment: (id: string, paymentId: string) =>
    request(`/connections/${id}/c2b-payments/${paymentId}/apply`, { method: "POST", body: "{}" }),
  linkConnectionCustomer: (id: string, customerId: string) =>
    request(`/connections/${id}/link-customer`, {
      method: "POST",
      body: JSON.stringify({ customerId }),
    }),
  getSystemSettings: () => request("/settings"),
  updateSystemSettings: (data: Record<string, unknown>) =>
    request("/settings", { method: "PUT", body: JSON.stringify(data) }),
};
