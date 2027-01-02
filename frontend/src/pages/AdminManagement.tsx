import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, getSessionUser } from "../lib/api";
import { CheckboxMultiSelect } from "../components/CheckboxMultiSelect";
import { SearchableSelect } from "../components/SearchableSelect";
import { SweetAlertToast } from "../components/SweetAlertToast";
import { encodeId } from "../lib/hashids";

type Role = {
  roleId: string;
  roleCode: string;
  roleName: string;
  description?: string;
  status: string;
  rolePermissions?: { permission: Permission }[];
  _count?: { userRoles: number };
  assignedUsers?: AssignedUser[];
};
type AssignedUser = {
  userId: string;
  username: string;
  firstName: string;
  lastName: string;
  emailAddress: string;
  status: string;
  lastLoginAt?: string;
  assignedAt: string;
};
type Permission = {
  permissionId: string;
  permissionCode: string;
  moduleName: string;
  permissionName: string;
  description?: string;
};
type User = {
  userId: string;
  username: string;
  firstName: string;
  lastName: string;
  emailAddress: string;
  phoneNumber?: string;
  userType: string;
  status: string;
  twoFactorEnabled: boolean;
  lastLoginAt?: string;
  userRoles: { role: Role }[];
  fieldOfficer?: { employeeNumber: string; phoneNumber: string; status: string } | null;
};
type CustomerAppUser = {
  userId: string;
  username: string;
  firstName: string;
  lastName: string;
  emailAddress: string;
  phoneNumber?: string;
  status: string;
  lastLoginAt?: string;
  createdAt: string;
  customer?: {
    customerId: string;
    customerNumber: string;
    customerType: string;
    firstName?: string;
    middleName?: string;
    lastName?: string;
    organizationName?: string;
    phoneNumber?: string;
    emailAddress?: string;
    status: string;
  };
  customerAccountAccess: {
    accountId: string;
    isDefault: boolean;
    accessRole: string;
    account: { accountNumber: string; accountStatus: string };
  }[];
};
const input =
  "w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-aqua-500 focus:ring-2 focus:ring-aqua-500/20";

function Shell({
  title,
  subtitle,
  children,
  action,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-[1600px] space-y-4 p-4 lg:px-6 lg:py-5">
      <div className="page-screen-header flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 lg:text-[26px]">
            {title}
          </h1>
          <p className="mt-1 text-[15px] text-slate-500">{subtitle}</p>
        </div>
        {action && <div className="flex flex-wrap gap-2">{action}</div>}
      </div>
      {children}
    </div>
  );
}
function Card({
  title,
  children,
}: {
  title: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-200 px-5 py-4 font-semibold text-slate-800">
        {title}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}
function Loader() {
  return (
    <div className="flex min-h-48 items-center justify-center gap-3 text-sm text-slate-500">
      <span className="h-6 w-6 animate-spin rounded-full border-2 border-aqua-600 border-t-transparent" />
      Loading administration data…
    </div>
  );
}
function Notice({ error, success }: { error: string; success: string }) {
  return (
    <>
      <SweetAlertToast message={error} type="error" />
      <SweetAlertToast message={success} type="success" />
    </>
  );
}
function NoAccess() {
  return (
    <Card title="Access restricted">
      <p className="text-sm text-slate-600">
        Only a System Administrator can manage users, roles and permissions.
      </p>
    </Card>
  );
}
const isAdmin = () => Boolean(getSessionUser()?.roles.includes("SYSTEM_ADMIN"));

function userInitials(user: Pick<AssignedUser, "firstName" | "lastName">) {
  return `${user.firstName?.[0] ?? ""}${user.lastName?.[0] ?? ""}`.toUpperCase() || "U";
}

export function AdminDashboard() {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    if (isAdmin())
      api
        .adminDashboard()
        .then(setData)
        .catch(() => setData({ error: true }));
  }, []);
  if (!isAdmin())
    return (
      <Shell title="Administration" subtitle="User access and system security">
        <NoAccess />
      </Shell>
    );
  return (
    <Shell
      title="Administration"
      subtitle="Manage system users, access roles and permission grants"
    >
      {!data ? (
        <Loader />
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-4">
            {[
              ["System users", data.users],
              ["Active system users", data.activeUsers],
              ["Customer app users", data.customerUsers],
              ["Customers logged in", data.customersLoggedIn],
              ["Roles", data.roles],
              ["Permissions", data.permissions],
            ].map(([label, value]) => (
              <div
                key={String(label)}
                className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
              >
                <div className="text-xs font-semibold uppercase text-slate-500">
                  {label}
                </div>
                <div className="mt-2 text-3xl font-bold text-slate-900">
                  {Number(value || 0).toLocaleString()}
                </div>
              </div>
            ))}
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            {[
              [
                "System users",
                "Create staff and administrator users, reset access and assign roles.",
                "/admin/users",
              ],
              [
                "Customer app users",
                "Review customer portal access and successful app logins.",
                "/admin/customer-users",
              ],
              [
                "Roles",
                "Define job roles and grant precise permissions.",
                "/admin/roles",
              ],
              [
                "Permission register",
                "Review and maintain the permission catalogue.",
                "/admin/permissions",
              ],
            ].map(([title, text, path]) => (
              <Link
                key={path}
                to={path}
                className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-aqua-300 hover:shadow"
              >
                <h2 className="font-bold text-slate-900">{title}</h2>
                <p className="mt-2 text-sm text-slate-500">{text}</p>
                <span className="mt-4 inline-block text-sm font-semibold text-aqua-700">
                  Open →
                </span>
              </Link>
            ))}
          </div>
        </>
      )}
    </Shell>
  );
}

export function UserAdministration() {
  const [roles, setRoles] = useState<Role[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [total, setTotal] = useState(0);
  const [assignedTotal, setAssignedTotal] = useState(0);
  const [unassignedTotal, setUnassignedTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [q, setQ] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [filterRole, setFilterRole] = useState("");
  const [selected, setSelected] = useState<User | null>(null);
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deletingUserId, setDeletingUserId] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const empty = {
    username: "",
    firstName: "",
    lastName: "",
    emailAddress: "",
    phoneNumber: "",
    password: "",
    userType: "STAFF",
    status: "ACTIVE",
    twoFactorEnabled: false,
    roleIds: [] as string[],
    employeeNumber: "",
    fieldPhoneNumber: "",
  };
  const [form, setForm] = useState(empty);
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [r, u] = await Promise.all([
        api.listAdminRoles(),
        api.listAdminUsers({
          q,
          status: filterStatus,
          roleId: filterRole,
          page: String(page),
          take: "25",
        }),
      ]);
      setRoles(r);
      setUsers(u.data);
      setTotal(u.total);
      setAssignedTotal(u.assigned ?? 0);
      setUnassignedTotal(u.unassigned ?? 0);
      setPages(u.pages);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [q, filterStatus, filterRole, page]);
  const orderedUsers = useMemo(
    () =>
      [...users].sort(
        (a, b) => Number(b.userRoles.length > 0) - Number(a.userRoles.length > 0),
      ),
    [users],
  );
  useEffect(() => {
    if (isAdmin()) load();
  }, [load]);
  const edit = (user: User) => {
    setSelected(user);
    setCreating(false);
    setForm({
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      emailAddress: user.emailAddress,
      phoneNumber: user.phoneNumber || "",
      password: "",
      userType: user.userType,
      status: user.status,
      twoFactorEnabled: user.twoFactorEnabled,
      roleIds: user.userRoles.map((item) => item.role.roleId),
      employeeNumber: user.fieldOfficer?.employeeNumber || "",
      fieldPhoneNumber: user.fieldOfficer?.phoneNumber || user.phoneNumber || "",
    });
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      const hasReaderRole = form.roleIds.some((roleId) => roles.find((role) => role.roleId === roleId)?.roleCode === "METER_READER");
      const fieldProfile = hasReaderRole ? { employeeNumber: form.employeeNumber.trim(), phoneNumber: form.fieldPhoneNumber.trim() } : undefined;
      if (hasReaderRole && (!fieldProfile?.employeeNumber || !fieldProfile.phoneNumber)) {
        setError("Enter an employee number and field phone number for the Meter Reader.");
        return;
      }
      if (creating)
        await api.createAdminUser({
          ...form,
          phoneNumber: form.phoneNumber || null,
          ...(fieldProfile ? { fieldProfile } : {}),
        });
      else if (selected) {
        await api.updateAdminUser(selected.userId, {
          username: form.username,
          firstName: form.firstName,
          lastName: form.lastName,
          emailAddress: form.emailAddress,
          phoneNumber: form.phoneNumber || null,
          userType: form.userType,
          status: form.status,
          twoFactorEnabled: form.twoFactorEnabled,
          ...(form.password ? { password: form.password } : {}),
        });
        await api.updateAdminUserRoles(selected.userId, form.roleIds, fieldProfile);
      }
      setSuccess(creating ? "User created." : "User updated.");
      setCreating(false);
      setSelected(null);
      setForm(empty);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  const remove = async (user: User) => {
    const name = `${user.firstName} ${user.lastName}`.trim() || user.username;
    if (
      !window.confirm(
        `Delete ${name}? They will no longer be able to sign in. Their identity will be anonymized, while audit and transaction history will remain.`,
      )
    ) return;

    setDeletingUserId(user.userId);
    setError("");
    setSuccess("");
    try {
      await api.deleteAdminUser(user.userId);
      if (selected?.userId === user.userId) setSelected(null);
      setSuccess(`${name} was deleted.`);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setDeletingUserId("");
    }
  };
  const purge = async (user: User) => {
    if (
      !window.confirm(
        "Permanently delete this account? This cannot be undone. The operation will be refused if protected transaction or audit history references this user.",
      )
    ) return;

    setDeletingUserId(user.userId);
    setError("");
    setSuccess("");
    try {
      await api.purgeAdminUser(user.userId);
      setSuccess("Deleted user was permanently removed.");
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setDeletingUserId("");
    }
  };
  if (!isAdmin())
    return (
      <Shell title="System user administration" subtitle="Manage staff and administrator access">
        <NoAccess />
      </Shell>
    );
  return (
    <Shell
      title="System user administration"
      subtitle="Create staff and administrator accounts, manage status and assign roles"
      action={
        <button
          className="inline-flex items-center gap-2 rounded-xl bg-aqua-700 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-aqua-800 focus:outline-none focus:ring-2 focus:ring-aqua-500 focus:ring-offset-2"
          onClick={() => {
            setCreating(true);
            setSelected(null);
            setForm(empty);
          }}
        >
          <span className="grid h-5 w-5 place-items-center rounded-full bg-white/15 text-base leading-none">+</span>
          Add user
        </button>
      }
    >
      <Notice error={error} success={success} />
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">System users</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-slate-900">{total.toLocaleString()}</p>
        </div>
        <div className="rounded-2xl border border-emerald-100 bg-emerald-50/60 p-4 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Roles assigned</p>
              <p className="mt-1 text-2xl font-bold tracking-tight text-emerald-950">{assignedTotal.toLocaleString()}</p>
            </div>
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-emerald-100 text-lg font-bold text-emerald-700">✓</span>
          </div>
        </div>
        <div className="rounded-2xl border border-amber-100 bg-amber-50/60 p-4 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">Needs a role</p>
              <p className="mt-1 text-2xl font-bold tracking-tight text-amber-950">{unassignedTotal.toLocaleString()}</p>
            </div>
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-amber-100 text-lg font-bold text-amber-700">!</span>
          </div>
        </div>
      </div>
      <Card
        title={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-base font-bold text-slate-900">System user directory</p>
              <p className="mt-0.5 text-xs font-normal text-slate-500">Only staff and system administrators are shown here.</p>
            </div>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">
              {total.toLocaleString()} {total === 1 ? "account" : "accounts"}
            </span>
          </div>
        }
      >
        <div className="mb-5 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
          <div className="grid gap-3 md:grid-cols-[minmax(260px,1fr)_210px_250px_auto]">
            <label className="relative block">
              <span className="sr-only">Search users</span>
              <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-slate-400">⌕</span>
              <input
                className={`${input} pl-9`}
                placeholder="Search by name, username or email"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setPage(1);
                }}
              />
            </label>
            <SearchableSelect
              aria-label="Filter by status"
              className={input}
              value={filterStatus}
              onChange={(e) => {
                setFilterStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All statuses</option>
              {["ACTIVE", "INACTIVE", "SUSPENDED", "PENDING", "DELETED"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </SearchableSelect>
            <SearchableSelect
              aria-label="Filter by role"
              className={input}
              value={filterRole}
              onChange={(e) => {
                setFilterRole(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All roles</option>
              {roles.map((r) => (
                <option key={r.roleId} value={r.roleId}>
                  {r.roleName}
                </option>
              ))}
            </SearchableSelect>
            {(q || filterStatus || filterRole) && (
              <button
                type="button"
                className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 transition hover:bg-white hover:text-slate-900"
                onClick={() => {
                  setQ("");
                  setFilterStatus("");
                  setFilterRole("");
                  setPage(1);
                }}
              >
                Clear
              </button>
            )}
          </div>
        </div>
        {loading ? (
          <Loader />
        ) : orderedUsers.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 px-6 py-12 text-center">
            <p className="font-semibold text-slate-800">No users found</p>
            <p className="mt-1 text-sm text-slate-500">Try changing the search or filters.</p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 shadow-sm">
            <table className="w-full min-w-[1080px] text-left text-sm">
              <thead className="bg-slate-50 text-[10px] uppercase tracking-[0.12em] text-slate-500">
                <tr>
                  {[
                    "User",
                    "Contact",
                    "Roles",
                    "Last login",
                    "Status",
                    "Action",
                  ].map((h) => (
                    <th key={h} className="whitespace-nowrap px-4 py-3.5 font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {orderedUsers.map((user) => (
                  <tr key={user.userId} className="transition hover:bg-aqua-50/40">
                    <td className="px-4 py-3">
                      <div className="flex min-w-48 items-center gap-3">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-aqua-100 text-xs font-bold text-aqua-700">
                          {userInitials(user)}
                        </span>
                        <div>
                          <div className="font-semibold text-slate-900">
                            {user.firstName} {user.lastName}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500">
                            @{user.username}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="max-w-64 truncate font-medium text-slate-700" title={user.emailAddress}>{user.emailAddress}</div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        {user.phoneNumber || "No phone"}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex min-w-52 max-w-sm flex-wrap gap-1.5">
                        {user.userRoles.length ? user.userRoles.map((x) => (
                          <span
                            key={x.role.roleId}
                            className="rounded-full border border-violet-100 bg-violet-50 px-2.5 py-1 text-xs font-medium text-violet-700"
                          >
                            {x.role.roleName}
                          </span>
                        )) : (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700">
                            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                            No role assigned
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-500">
                      {user.lastLoginAt
                        ? new Date(user.lastLoginAt).toLocaleString()
                        : "Never"}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold tracking-wide ${user.status === "ACTIVE" ? "bg-emerald-50 text-emerald-700" : user.status === "SUSPENDED" ? "bg-red-50 text-red-700" : user.status === "PENDING" ? "bg-amber-50 text-amber-700" : "bg-slate-100 text-slate-600"}`}
                      >
                        <span className="h-1.5 w-1.5 rounded-full bg-current opacity-70" />
                        {user.status}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2 whitespace-nowrap">
                        {user.status !== "DELETED" && (
                          <button
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-aqua-700 transition hover:border-aqua-200 hover:bg-aqua-50"
                            onClick={() => edit(user)}
                          >
                            Edit
                          </button>
                        )}
                        {user.status !== "DELETED" && user.userId !== getSessionUser()?.userId && (
                          <button
                            className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-red-600 transition hover:bg-red-50 disabled:opacity-50"
                            disabled={Boolean(deletingUserId)}
                            onClick={() => void remove(user)}
                          >
                            {deletingUserId === user.userId ? "Deleting…" : "Delete"}
                          </button>
                        )}
                        {user.status === "DELETED" && (
                          <button
                            className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-red-700 transition hover:bg-red-50 disabled:opacity-50"
                            disabled={Boolean(deletingUserId)}
                            onClick={() => void purge(user)}
                          >
                            {deletingUserId === user.userId ? "Removing…" : "Delete permanently"}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-500">
          <span>
            Page <strong className="font-semibold text-slate-700">{page}</strong> of {pages}
          </span>
          <div className="flex gap-2">
            <button
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Previous
            </button>
            <button
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              disabled={page >= pages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      </Card>
      {(creating || selected) && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/40 p-4 backdrop-blur-[2px]"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target !== event.currentTarget) return;
            setCreating(false);
            setSelected(null);
          }}
        >
          <form
            onSubmit={save}
            role="dialog"
            aria-modal="true"
            aria-labelledby="user-editor-title"
            className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 id="user-editor-title" className="text-xl font-bold">
                  {creating ? "Create user" : "Edit user"}
                </h2>
                <p className="text-sm text-slate-500">
                  Account identity and access roles
                </p>
              </div>
              <button
                type="button"
                aria-label="Close user form"
                className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-slate-200 text-xl text-slate-500 transition hover:bg-slate-50 hover:text-slate-900"
                onClick={() => {
                  setCreating(false);
                  setSelected(null);
                }}
              >
                ✕
              </button>
            </div>
            <div className="mt-6 grid gap-4 md:grid-cols-2">
              {[
                ["First name", "firstName"],
                ["Last name", "lastName"],
                ["Login username / email", "username"],
                ["Email", "emailAddress"],
                ["Phone", "phoneNumber"],
                [
                  creating ? "Temporary password" : "New password (optional)",
                  "password",
                ],
              ].map(([label, key]) => (
                <label
                  key={key}
                  className={
                    key === "emailAddress" || key === "password"
                      ? "md:col-span-2"
                      : ""
                  }
                >
                  <span className="mb-1 block text-sm font-medium">
                    {label}
                  </span>
                  <input
                    className={input}
                    required={
                      [
                        "firstName",
                        "lastName",
                        "username",
                        "emailAddress",
                      ].includes(key) ||
                      (creating && key === "password")
                    }
                    type={
                      key === "password"
                        ? "password"
                        : key === "emailAddress"
                          ? "email"
                          : "text"
                    }
                    minLength={key === "password" ? 8 : undefined}
                    maxLength={key === "password" ? 200 : undefined}
                    autoComplete={key === "password" ? "new-password" : undefined}
                    value={(form as any)[key]}
                    onChange={(e) =>
                      setForm({ ...form, [key]: e.target.value })
                    }
                  />
                  {key === "password" && (
                    <span className="mt-1 block text-xs text-slate-500">
                      {creating
                        ? "Use between 8 and 200 characters."
                        : "Leave blank to keep the current password, or enter 8 to 200 characters."}
                    </span>
                  )}
                </label>
              ))}
              <label>
                <span className="mb-1 block text-sm font-medium">Status</span>
                <SearchableSelect
                  className={input}
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value })}
                >
                  {["ACTIVE", "INACTIVE", "SUSPENDED", "PENDING"].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </SearchableSelect>
              </label>
              <label>
                <span className="mb-1 block text-sm font-medium">
                  User type
                </span>
                <SearchableSelect
                  className={input}
                  value={form.userType}
                  onChange={(e) =>
                    setForm({ ...form, userType: e.target.value })
                  }
                >
                  <option>STAFF</option>
                  <option>SYSTEM</option>
                </SearchableSelect>
              </label>
              <label className="md:col-span-2">
                <span className="mb-1 block text-sm font-medium">
                  Roles{creating ? " *" : ""}
                </span>
                <CheckboxMultiSelect
                  className={input}
                  placement="top"
                  placeholder="Select roles"
                  options={roles
                    .filter((r) => r.status === "ACTIVE")
                    .map((r) => ({ value: r.roleId, label: r.roleName }))}
                  value={form.roleIds}
                  onChange={(roleIds) => setForm({ ...form, roleIds })}
                />
              </label>
              {form.roleIds.some((roleId) => roles.find((role) => role.roleId === roleId)?.roleCode === "METER_READER") && (
                <div className="md:col-span-2 rounded-xl border border-sky-200 bg-sky-50 p-4">
                  <div className="font-semibold text-slate-800">Meter reader profile</div>
                  <p className="mb-3 text-xs text-slate-600">These details activate field app access and make this reader available for route assignments.</p>
                  <div className="grid gap-3 md:grid-cols-2">
                    <label className="text-sm font-medium">Employee number
                      <input className={`${input} mt-1`} required minLength={2} maxLength={40} value={form.employeeNumber} onChange={(e) => setForm({ ...form, employeeNumber: e.target.value })} />
                    </label>
                    <label className="text-sm font-medium">Field phone number
                      <input className={`${input} mt-1`} required minLength={7} maxLength={30} value={form.fieldPhoneNumber} onChange={(e) => setForm({ ...form, fieldPhoneNumber: e.target.value })} />
                    </label>
                  </div>
                  {selected?.fieldOfficer && <p className="mt-2 text-xs text-slate-600">Current field profile: {selected.fieldOfficer.status.toLowerCase()}. Saving will activate it.</p>}
                </div>
              )}
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-lg border px-4 py-2"
                onClick={() => {
                  setCreating(false);
                  setSelected(null);
                }}
              >
                Cancel
              </button>
              <button
                disabled={saving || (creating && !form.roleIds.length)}
                className="rounded-lg bg-aqua-700 px-4 py-2 font-semibold text-white disabled:opacity-50"
              >
                {saving ? "Saving…" : "Save user"}
              </button>
            </div>
          </form>
        </div>
      )}
    </Shell>
  );
}

function customerAppDisplayName(user: CustomerAppUser) {
  if (!user.customer) return `${user.firstName} ${user.lastName}`.trim();
  if (user.customer.customerType === "ORGANIZATION") {
    return user.customer.organizationName || `${user.firstName} ${user.lastName}`.trim();
  }
  return [user.customer.firstName, user.customer.middleName, user.customer.lastName]
    .filter(Boolean)
    .join(" ");
}

function customerAppInitials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "CU";
}

function nairobiDateKey(value: Date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value);
}

function customerLoginLabel(value: string) {
  const login = new Date(value);
  const now = new Date();
  const yesterday = new Date(now.getTime() - 86_400_000);
  const time = login.toLocaleTimeString("en-KE", {
    timeZone: "Africa/Nairobi",
    hour: "numeric",
    minute: "2-digit",
  });
  if (nairobiDateKey(login) === nairobiDateKey(now)) return `Today, ${time}`;
  if (nairobiDateKey(login) === nairobiDateKey(yesterday)) return `Yesterday, ${time}`;
  return login.toLocaleString("en-KE", {
    timeZone: "Africa/Nairobi",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function CustomerAppUsers() {
  const [users, setUsers] = useState<CustomerAppUser[]>([]);
  const [summary, setSummary] = useState({
    total: 0,
    loggedIn: 0,
    neverLoggedIn: 0,
    loggedInToday: 0,
    loggedInYesterday: 0,
    loggedInLast7Days: 0,
  });
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [q, setQ] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [loginPeriod, setLoginPeriod] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await api.listCustomerAppUsers({
        q,
        status: filterStatus,
        loginPeriod,
        page: String(page),
        take: "25",
      });
      setUsers(response.data);
      setSummary(response.summary);
      setTotal(response.total);
      setPages(response.pages);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [q, filterStatus, loginPeriod, page]);

  useEffect(() => {
    if (isAdmin()) void load();
  }, [load]);

  if (!isAdmin()) {
    return (
      <Shell title="Customer app users" subtitle="Review customer access and login activity">
        <NoAccess />
      </Shell>
    );
  }

  return (
    <Shell
      title="Customer app users"
      subtitle="Customer portal accounts are kept separate from staff and system administrators"
      action={
        <Link
          to="/customers"
          className="inline-flex items-center gap-2 rounded-xl bg-aqua-700 px-4 py-2.5 text-sm font-bold text-white shadow-lg shadow-sky-200/70 transition hover:-translate-y-0.5 hover:bg-aqua-800"
        >
          <span className="grid h-5 w-5 place-items-center rounded-full bg-white/15 text-base leading-none">+</span>
          Manage customers
        </Link>
      }
    >
      <Notice error={error} success="" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: "Customer app users", value: summary.total, detail: `${summary.loggedIn.toLocaleString()} have signed in`, period: "", tone: "border-slate-200 bg-white text-slate-900", icon: "users", iconTone: "bg-sky-100 text-sky-700" },
          { label: "Logged in today", value: summary.loggedInToday, detail: "Successful sign-ins today", period: "TODAY", tone: "border-emerald-100 bg-gradient-to-br from-emerald-50 to-white text-emerald-950", icon: "today", iconTone: "bg-emerald-100 text-emerald-700" },
          { label: "Active in 7 days", value: summary.loggedInLast7Days, detail: `${summary.loggedInYesterday.toLocaleString()} signed in yesterday`, period: "LAST_7_DAYS", tone: "border-violet-100 bg-gradient-to-br from-violet-50 to-white text-violet-950", icon: "trend", iconTone: "bg-violet-100 text-violet-700" },
          { label: "Never logged in", value: summary.neverLoggedIn, detail: "Access created but unused", period: "NEVER", tone: "border-amber-100 bg-gradient-to-br from-amber-50 to-white text-amber-950", icon: "idle", iconTone: "bg-amber-100 text-amber-700" },
        ].map((card) => (
          <button
            type="button"
            key={card.label}
            onClick={() => { setLoginPeriod(card.period); setPage(1); }}
            className={`group flex items-center gap-4 rounded-2xl border p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md ${card.tone} ${loginPeriod === card.period ? "ring-2 ring-aqua-500 ring-offset-2" : ""}`}
          >
            <span className={`grid h-12 w-12 shrink-0 place-items-center rounded-2xl ${card.iconTone}`}>
              {card.icon === "users" ? (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-6 w-6"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></svg>
              ) : card.icon === "today" ? (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-6 w-6"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 11h18" /><path d="m9 16 2 2 4-4" /></svg>
              ) : card.icon === "trend" ? (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-6 w-6"><path d="m3 17 6-6 4 4 8-8" /><path d="M15 7h6v6" /></svg>
              ) : (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-6 w-6"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
              )}
            </span>
            <span className="min-w-0">
              <span className="block text-[11px] font-extrabold uppercase tracking-[0.12em] opacity-65">{card.label}</span>
              <span className="mt-0.5 block text-2xl font-extrabold tracking-tight">{card.value.toLocaleString()}</span>
              <span className="mt-0.5 block truncate text-xs font-medium opacity-60">{card.detail}</span>
            </span>
          </button>
        ))}
      </div>

      <Card
        title={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-aqua-50 text-aqua-700 ring-1 ring-aqua-100">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-5 w-5"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" /><path d="m10 17 5-5-5-5M15 12H3" /></svg>
              </span>
              <div>
                <p className="text-base font-bold text-slate-900">Customer login activity</p>
                <p className="mt-0.5 text-xs font-normal text-slate-500">Explore successful customer app sign-ins and linked accounts.</p>
              </div>
            </div>
            <span className="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-600 ring-1 ring-slate-200">
              {total.toLocaleString()} {total === 1 ? "account" : "accounts"}
            </span>
          </div>
        }
      >
        <div className="mb-5 overflow-hidden rounded-2xl border border-slate-200 bg-slate-50/70">
          <div className="grid gap-3 p-3 md:grid-cols-[minmax(280px,1fr)_210px_auto]">
            <label className="relative block">
              <span className="sr-only">Search customer app users</span>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></svg>
              <input
                className={`${input} rounded-xl bg-white pl-10`}
                placeholder="Search customer, login ID or water account"
                value={q}
                onChange={(event) => { setQ(event.target.value); setPage(1); }}
              />
            </label>
            <SearchableSelect
              aria-label="Filter by account status"
              className={`${input} rounded-xl bg-white`}
              value={filterStatus}
              onChange={(event) => { setFilterStatus(event.target.value); setPage(1); }}
            >
              <option value="">All statuses</option>
              {['ACTIVE', 'INACTIVE', 'SUSPENDED', 'PENDING'].map((value) => <option key={value}>{value}</option>)}
            </SearchableSelect>
            {(q || filterStatus || loginPeriod) && (
              <button
                type="button"
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-600 shadow-sm transition hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                onClick={() => { setQ(""); setFilterStatus(""); setLoginPeriod(""); setPage(1); }}
              >
                Clear filters
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 bg-white/70 px-3 py-3">
            <span className="mr-1 text-[11px] font-extrabold uppercase tracking-wider text-slate-400">Login activity</span>
            {[
              ["", "All"],
              ["TODAY", "Today"],
              ["YESTERDAY", "Yesterday"],
              ["LAST_7_DAYS", "Last 7 days"],
              ["LAST_30_DAYS", "Last 30 days"],
              ["LOGGED_IN", "Ever logged in"],
              ["NEVER", "Never"],
            ].map(([value, label]) => (
              <button
                key={value || "ALL"}
                type="button"
                onClick={() => { setLoginPeriod(value); setPage(1); }}
                className={`rounded-full px-3 py-1.5 text-xs font-bold transition ${loginPeriod === value ? "bg-aqua-700 text-white shadow-sm" : "border border-slate-200 bg-white text-slate-600 hover:border-aqua-200 hover:bg-aqua-50 hover:text-aqua-800"}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <Loader />
        ) : users.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 px-6 py-12 text-center">
            <p className="font-semibold text-slate-800">No customer app users found</p>
            <p className="mt-1 text-sm text-slate-500">Try changing the search or filters.</p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50/90 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  {['Customer', 'App login', 'Linked accounts', 'Last login', 'Status', 'Action'].map((heading) => (
                    <th key={heading} className="whitespace-nowrap px-4 py-3.5 font-semibold">{heading}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {users.map((user) => {
                  const customerName = customerAppDisplayName(user);
                  return (
                    <tr key={user.userId} className="group transition hover:bg-sky-50/60">
                      <td className="px-4 py-3.5">
                        <div className="flex min-w-64 items-center gap-3">
                          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-aqua-100 to-violet-100 text-xs font-extrabold text-aqua-800 ring-1 ring-aqua-100">
                            {customerAppInitials(customerName)}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate font-bold text-slate-900">{customerName}</div>
                            <div className="mt-0.5 text-xs font-medium text-slate-500">{user.customer?.customerNumber || "Customer record unavailable"}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="inline-flex rounded-lg bg-slate-100 px-2 py-1 font-mono text-xs font-bold text-slate-700">{user.username}</div>
                        <div className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-500">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-3.5 w-3.5"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.69 2.8a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.9.33 1.84.56 2.8.69A2 2 0 0 1 22 16.92Z" /></svg>
                          {user.phoneNumber || user.customer?.phoneNumber || "No phone"}
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex min-w-48 flex-wrap gap-1.5" title={user.customerAccountAccess.map((access) => access.account.accountNumber).join(", ")}>
                          {user.customerAccountAccess.slice(0, 2).map((access) => (
                            <span key={access.accountId} className="inline-flex items-center gap-1.5 rounded-full border border-sky-100 bg-sky-50 px-2.5 py-1 text-xs font-bold text-sky-700">
                              <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />{access.account.accountNumber}
                            </span>
                          ))}
                          {user.customerAccountAccess.length > 2 && <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-600">+{user.customerAccountAccess.length - 2}</span>}
                          {!user.customerAccountAccess.length && <span className="text-xs font-medium text-slate-400">No active water account</span>}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5">
                        {user.lastLoginAt ? (
                          <div className="flex items-center gap-2.5">
                            <span className="relative flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4"><path d="m5 12 4 4L19 6" /></svg>
                            </span>
                            <div>
                              <div className="font-bold text-slate-800">{customerLoginLabel(user.lastLoginAt)}</div>
                              <div className="mt-0.5 text-[11px] font-semibold text-emerald-600">Successful app login</div>
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2.5">
                            <span className="grid h-9 w-9 place-items-center rounded-xl bg-amber-50 text-amber-600">
                              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-4 w-4"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
                            </span>
                            <div>
                              <div className="font-bold text-amber-700">Never logged in</div>
                              <div className="mt-0.5 text-[11px] text-slate-500">Access created {new Date(user.createdAt).toLocaleDateString("en-KE")}</div>
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold tracking-wide ${user.status === "ACTIVE" ? "bg-emerald-50 text-emerald-700" : user.status === "SUSPENDED" ? "bg-red-50 text-red-700" : "bg-slate-100 text-slate-600"}`}>
                          <span className="h-1.5 w-1.5 rounded-full bg-current opacity-70" />
                          {user.status}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        {user.customer ? (
                          <Link
                            to={`/customers/${encodeId(user.customer.customerId)}`}
                            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-aqua-700 shadow-sm transition group-hover:border-aqua-200 hover:bg-aqua-50"
                          >
                            View profile <span aria-hidden="true">→</span>
                          </Link>
                        ) : <span className="text-xs text-slate-400">Unavailable</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2.5 text-sm text-slate-500">
          <span>Page <strong className="font-bold text-slate-800">{page}</strong> of {pages} · {total.toLocaleString()} matching</span>
          <div className="flex gap-2">
            <button className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-bold text-slate-700 shadow-sm transition hover:border-aqua-200 hover:bg-aqua-50 disabled:opacity-40" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>← Previous</button>
            <button className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-bold text-slate-700 shadow-sm transition hover:border-aqua-200 hover:bg-aqua-50 disabled:opacity-40" disabled={page >= pages} onClick={() => setPage((value) => value + 1)}>Next →</button>
          </div>
        </div>
      </Card>
    </Shell>
  );
}

export function RoleAdministration() {
  const [roles, setRoles] = useState<Role[]>([]);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [selected, setSelected] = useState<Role | null>(null);
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [form, setForm] = useState({
    roleCode: "",
    roleName: "",
    description: "",
    status: "ACTIVE",
    permissionIds: [] as string[],
  });
  const load = async () => {
    setLoading(true);
    try {
      const [r, p] = await Promise.all([
        api.listAdminRoles(),
        api.listAdminPermissions(),
      ]);
      setRoles(r);
      setPermissions(p);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (isAdmin()) load();
  }, []);
  const edit = (r: Role) => {
    setSelected(r);
    setCreating(false);
    setForm({
      roleCode: r.roleCode,
      roleName: r.roleName,
      description: r.description || "",
      status: r.status,
      permissionIds: (r.rolePermissions || []).map(
        (x) => x.permission.permissionId,
      ),
    });
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      let role = selected;
      if (creating) role = await api.createAdminRole(form);
      else if (selected)
        role = await api.updateAdminRole(selected.roleId, form);
      await api.updateRolePermissions(role!.roleId, form.permissionIds);
      setSuccess("Role and permission grants saved.");
      setSelected(null);
      setCreating(false);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  if (!isAdmin())
    return (
      <Shell title="Role administration" subtitle="Manage access roles">
        <NoAccess />
      </Shell>
    );
  return (
    <Shell
      title="Role administration"
      subtitle="Define roles and grant only the permissions each job requires"
      action={
        <button
          className="rounded-lg bg-aqua-700 px-4 py-2.5 text-sm font-semibold text-white"
          onClick={() => {
            setCreating(true);
            setSelected(null);
            setForm({
              roleCode: "",
              roleName: "",
              description: "",
              status: "ACTIVE",
              permissionIds: [],
            });
          }}
        >
          + Add role
        </button>
      }
    >
      <Notice error={error} success={success} />
      {loading ? (
        <Loader />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(380px,0.8fr)]">
          <Card title={`${roles.length} role(s)`}>
            <div className="divide-y divide-slate-100">
              {roles.map((r) => (
                <button
                  key={r.roleId}
                  onClick={() => edit(r)}
                  className={`group flex w-full items-center justify-between gap-4 rounded-xl px-3 py-4 text-left transition ${selected?.roleId === r.roleId ? "bg-sky-50 ring-1 ring-inset ring-sky-200" : "hover:bg-slate-50"}`}
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900">
                      {r.roleName}
                    </div>
                    <div className="text-xs text-slate-500">
                      {r.roleCode} · {r.rolePermissions?.length || 0}{" "}
                      permissions
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    {!!r.assignedUsers?.length && (
                      <div className="flex -space-x-2" aria-label={`${r.assignedUsers.length} assigned users`}>
                        {r.assignedUsers.slice(0, 3).map((user, index) => (
                          <span
                            key={user.userId}
                            title={`${user.firstName} ${user.lastName}`}
                            className={`grid h-8 w-8 place-items-center rounded-full border-2 border-white text-[10px] font-extrabold text-white shadow-sm ${["bg-sky-600", "bg-violet-600", "bg-emerald-600"][index % 3]}`}
                          >
                            {userInitials(user)}
                          </span>
                        ))}
                      </div>
                    )}
                    <span className="whitespace-nowrap text-sm font-semibold text-slate-500 transition group-hover:text-sky-700">
                      {r.assignedUsers?.length ?? r._count?.userRoles ?? 0} {Number(r.assignedUsers?.length ?? r._count?.userRoles ?? 0) === 1 ? "user" : "users"} →
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </Card>
          <Card
            title={
              creating
                ? "Create role"
                : selected
                  ? `Edit ${selected.roleName}`
                  : "Select a role"
            }
          >
            {!creating && !selected ? (
              <p className="text-sm text-slate-500">
                Choose a role to inspect and update its grants.
              </p>
            ) : (
              <form onSubmit={save} className="space-y-4">
                <label className="block">
                  <span className="mb-1 block text-sm font-medium">
                    Role code
                  </span>
                  <input
                    className={input}
                    required
                    value={form.roleCode}
                    disabled={!creating}
                    onChange={(e) =>
                      setForm({ ...form, roleCode: e.target.value })
                    }
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-sm font-medium">
                    Role name
                  </span>
                  <input
                    className={input}
                    required
                    value={form.roleName}
                    onChange={(e) =>
                      setForm({ ...form, roleName: e.target.value })
                    }
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-sm font-medium">
                    Description
                  </span>
                  <textarea
                    className={input}
                    rows={3}
                    value={form.description}
                    onChange={(e) =>
                      setForm({ ...form, description: e.target.value })
                    }
                  />
                </label>
                {!creating && selected && (
                  <section className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50/70">
                    <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900">Assigned users</h3>
                        <p className="mt-0.5 text-xs text-slate-500">People currently receiving this role</p>
                      </div>
                      <span className="rounded-full bg-sky-100 px-2.5 py-1 text-xs font-extrabold text-sky-700">
                        {selected.assignedUsers?.length ?? 0}
                      </span>
                    </div>
                    {selected.assignedUsers?.length ? (
                      <div className="max-h-64 space-y-2 overflow-y-auto p-3">
                        {selected.assignedUsers.map((user, index) => (
                          <div key={user.userId} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
                            <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full text-xs font-extrabold text-white ${["bg-sky-600", "bg-violet-600", "bg-emerald-600", "bg-amber-600"][index % 4]}`}>
                              {userInitials(user)}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="truncate text-sm font-bold text-slate-900">{user.firstName} {user.lastName}</p>
                                <span className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase ${user.status === "ACTIVE" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>{user.status}</span>
                              </div>
                              <p className="mt-0.5 truncate text-xs text-slate-500">@{user.username} · {user.emailAddress}</p>
                            </div>
                            <div className="hidden shrink-0 text-right text-[11px] text-slate-400 sm:block">
                              <div>Last login</div>
                              <div className="mt-0.5 font-semibold text-slate-600">{user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleDateString() : "Never"}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="px-4 py-7 text-center">
                        <div className="mx-auto grid h-10 w-10 place-items-center rounded-full bg-slate-200 text-xs font-extrabold text-slate-500">0</div>
                        <p className="mt-2 text-sm font-semibold text-slate-700">No users assigned</p>
                        <p className="mt-1 text-xs text-slate-500">Assign this role from User administration.</p>
                      </div>
                    )}
                  </section>
                )}
                <label className="block">
                  <span className="mb-1 block text-sm font-medium">
                    Permission grants
                  </span>
                  <CheckboxMultiSelect
                    className={input}
                    placeholder="Select permissions"
                    options={permissions.map((p) => ({
                      value: p.permissionId,
                      label: `${p.moduleName} · ${p.permissionName}`,
                    }))}
                    value={form.permissionIds}
                    onChange={(permissionIds) =>
                      setForm({ ...form, permissionIds })
                    }
                  />
                </label>
                <button
                  disabled={saving}
                  className="w-full rounded-lg bg-aqua-700 px-4 py-2.5 font-semibold text-white"
                >
                  {saving ? "Saving…" : "Save role"}
                </button>
              </form>
            )}
          </Card>
        </div>
      )}
    </Shell>
  );
}

export function PermissionRegister() {
  const [items, setItems] = useState<Permission[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState({
    permissionCode: "",
    moduleName: "",
    permissionName: "",
    description: "",
  });
  const load = () =>
    api
      .listAdminPermissions()
      .then(setItems)
      .catch((e: any) => setError(e.message))
      .finally(() => setLoading(false));
  useEffect(() => {
    if (isAdmin()) load();
  }, []);
  const filtered = useMemo(
    () =>
      items.filter((p) =>
        `${p.permissionCode} ${p.moduleName} ${p.permissionName}`
          .toLowerCase()
          .includes(q.toLowerCase()),
      ),
    [items, q],
  );
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.createAdminPermission(form);
      setShow(false);
      setForm({
        permissionCode: "",
        moduleName: "",
        permissionName: "",
        description: "",
      });
      await load();
    } catch (e: any) {
      setError(e.message);
    }
  };
  if (!isAdmin())
    return (
      <Shell title="Permission register" subtitle="System permissions">
        <NoAccess />
      </Shell>
    );
  return (
    <Shell
      title="Permission register"
      subtitle="Maintain the catalogue used to grant access through roles"
      action={
        <button
          className="rounded-lg bg-aqua-700 px-4 py-2.5 text-sm font-semibold text-white"
          onClick={() => setShow(true)}
        >
          + Add permission
        </button>
      }
    >
      <Notice error={error} success="" />
      <Card title={`${filtered.length} permission(s)`}>
        <input
          className={`${input} mb-4`}
          placeholder="Search module, code or permission"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {loading ? (
          <Loader />
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {filtered.map((p) => (
              <div
                key={p.permissionId}
                className="rounded-xl border border-slate-200 p-4"
              >
                <div className="text-xs font-semibold uppercase text-aqua-700">
                  {p.moduleName}
                </div>
                <div className="mt-1 font-bold text-slate-900">
                  {p.permissionName}
                </div>
                <div className="mt-1 font-mono text-xs text-slate-500">
                  {p.permissionCode}
                </div>
                <p className="mt-2 text-sm text-slate-500">
                  {p.description || "No description"}
                </p>
              </div>
            ))}
          </div>
        )}
      </Card>
      {show && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/30 p-4">
          <form
            onSubmit={save}
            className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-6 shadow-2xl"
          >
            <h2 className="text-xl font-bold">Add permission</h2>
            {[
              ["Permission code", "permissionCode"],
              ["Module", "moduleName"],
              ["Permission name", "permissionName"],
              ["Description", "description"],
            ].map(([l, k]) => (
              <label key={k} className="block">
                <span className="mb-1 block text-sm font-medium">{l}</span>
                <input
                  className={input}
                  required={k !== "description"}
                  value={(form as any)[k]}
                  onChange={(e) => setForm({ ...form, [k]: e.target.value })}
                />
              </label>
            ))}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="rounded-lg border px-4 py-2"
                onClick={() => setShow(false)}
              >
                Cancel
              </button>
              <button className="rounded-lg bg-aqua-700 px-4 py-2 font-semibold text-white">
                Create
              </button>
            </div>
          </form>
        </div>
      )}
    </Shell>
  );
}
