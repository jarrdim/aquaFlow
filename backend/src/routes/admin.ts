import { Router } from "express";
import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { requireAuth, requireRole } from "../middleware/auth";

export const adminRouter = Router();
adminRouter.use(requireAuth, requireRole("SYSTEM_ADMIN"));

const id = z.coerce.bigint().positive();
const fieldProfileInput = z.object({
  employeeNumber: z.string().trim().min(2).max(40),
  phoneNumber: z.string().trim().min(7).max(30),
});
const status = z.enum(["ACTIVE", "INACTIVE", "SUSPENDED", "PENDING"]);
const roleInput = z.object({
  roleCode: z.string().trim().min(2).max(80).transform((value) => value.toUpperCase().replace(/[^A-Z0-9]+/g, "_")),
  roleName: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).optional().nullable(),
  status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
});
const permissionInput = z.object({
  permissionCode: z.string().trim().min(2).max(100).transform((value) => value.toUpperCase().replace(/[^A-Z0-9]+/g, "_")),
  moduleName: z.string().trim().min(2).max(100),
  permissionName: z.string().trim().min(2).max(150),
  description: z.string().trim().max(500).optional().nullable(),
});

const handlePrismaError = (error: unknown, res: any) => {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    res.status(409).json({ error: "A record with the same unique value already exists" });
    return true;
  }
  return false;
};

adminRouter.get("/dashboard", async (_req, res) => {
  const [users, activeUsers, customerUsers, customersLoggedIn, roles, permissions] = await Promise.all([
    prisma.user.count({ where: { userType: { in: ["STAFF", "SYSTEM"] }, status: { not: "DELETED" } } }),
    prisma.user.count({ where: { userType: { in: ["STAFF", "SYSTEM"] }, status: "ACTIVE" } }),
    prisma.user.count({ where: { userType: "CUSTOMER", status: { not: "DELETED" } } }),
    prisma.user.count({ where: { userType: "CUSTOMER", status: { not: "DELETED" }, lastLoginAt: { not: null } } }),
    prisma.role.count({ where: { status: "ACTIVE" } }),
    prisma.permission.count(),
  ]);
  res.json({ users, activeUsers, customerUsers, customersLoggedIn, roles, permissions });
});

adminRouter.get("/users", async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const take = Math.min(100, Math.max(10, Number(req.query.take) || 25));
  const q = String(req.query.q ?? "").trim();
  const roleId = String(req.query.roleId ?? "").trim();
  const userStatus = String(req.query.status ?? "").trim();
  const where: Prisma.UserWhereInput = {
    userType: { in: ["STAFF", "SYSTEM"] },
    ...(q ? { OR: [
      { username: { contains: q, mode: "insensitive" } },
      { firstName: { contains: q, mode: "insensitive" } },
      { lastName: { contains: q, mode: "insensitive" } },
      { emailAddress: { contains: q, mode: "insensitive" } },
    ] } : {}),
    ...(userStatus ? { status: userStatus } : { status: { not: "DELETED" } }),
    ...(roleId ? { userRoles: { some: { roleId: BigInt(roleId), status: "ACTIVE" } } } : {}),
  };
  const activeRoleAssignment: Prisma.UserRoleWhereInput = {
    status: "ACTIVE",
    role: { status: "ACTIVE" },
  };
  const assignedWhere: Prisma.UserWhereInput = {
    AND: [where, { userRoles: { some: activeRoleAssignment } }],
  };
  const unassignedWhere: Prisma.UserWhereInput = {
    AND: [where, { userRoles: { none: activeRoleAssignment } }],
  };
  const [total, assigned] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.count({ where: assignedWhere }),
  ]);
  const pageOffset = (page - 1) * take;
  const assignedTake = Math.min(take, Math.max(0, assigned - pageOffset));
  const unassignedTake = take - assignedTake;
  const assignedSkip = Math.min(pageOffset, assigned);
  const unassignedSkip = Math.max(0, pageOffset - assigned);
  const userSelect: Prisma.UserSelect = {
    userId: true, username: true, firstName: true, lastName: true,
    emailAddress: true, phoneNumber: true, userType: true, status: true,
    twoFactorEnabled: true, lastLoginAt: true, createdAt: true,
    userRoles: { where: activeRoleAssignment, select: { role: true } },
    fieldOfficer: { select: { employeeNumber: true, phoneNumber: true, status: true } },
  };
  const [assignedUsers, unassignedUsers] = await Promise.all([
    assignedTake ? prisma.user.findMany({
      where: assignedWhere,
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
      skip: assignedSkip,
      take: assignedTake,
      select: userSelect,
    }) : Promise.resolve([]),
    unassignedTake ? prisma.user.findMany({
      where: unassignedWhere,
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
      skip: unassignedSkip,
      take: unassignedTake,
      select: userSelect,
    }) : Promise.resolve([]),
  ]);
  res.json({
    data: [...assignedUsers, ...unassignedUsers],
    total,
    assigned,
    unassigned: total - assigned,
    page,
    take,
    pages: Math.max(1, Math.ceil(total / take)),
  });
});

function nairobiDayStart(offsetDays = 0) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const start = new Date(`${values.year}-${values.month}-${values.day}T00:00:00.000+03:00`);
  start.setUTCDate(start.getUTCDate() + offsetDays);
  return start;
}

adminRouter.get("/customer-users", async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const take = Math.min(100, Math.max(10, Number(req.query.take) || 25));
  const q = String(req.query.q ?? "").trim();
  const userStatus = String(req.query.status ?? "").trim();
  const loginActivity = String(req.query.loginActivity ?? "").trim();
  const loginPeriod = String(req.query.loginPeriod ?? loginActivity).trim().toUpperCase();
  const todayStart = nairobiDayStart();
  const tomorrowStart = nairobiDayStart(1);
  const yesterdayStart = nairobiDayStart(-1);
  const loginPeriodFilter: Prisma.UserWhereInput | undefined =
    loginPeriod === "TODAY" ? { lastLoginAt: { gte: todayStart, lt: tomorrowStart } }
      : loginPeriod === "YESTERDAY" ? { lastLoginAt: { gte: yesterdayStart, lt: todayStart } }
        : loginPeriod === "LAST_7_DAYS" ? { lastLoginAt: { gte: nairobiDayStart(-6), lt: tomorrowStart } }
          : loginPeriod === "LAST_30_DAYS" ? { lastLoginAt: { gte: nairobiDayStart(-29), lt: tomorrowStart } }
            : loginPeriod === "LOGGED_IN" ? { lastLoginAt: { not: null } }
              : loginPeriod === "NEVER" ? { lastLoginAt: null }
                : undefined;
  const baseWhere: Prisma.UserWhereInput = {
    userType: "CUSTOMER",
    ...(q ? {
      OR: [
        { username: { contains: q, mode: "insensitive" } },
        { firstName: { contains: q, mode: "insensitive" } },
        { lastName: { contains: q, mode: "insensitive" } },
        { emailAddress: { contains: q, mode: "insensitive" } },
        { phoneNumber: { contains: q } },
        { customer: { is: { customerNumber: { contains: q, mode: "insensitive" } } } },
        { customerAccountAccess: { some: { account: { accountNumber: { contains: q, mode: "insensitive" } } } } },
      ],
    } : {}),
    ...(userStatus ? { status: userStatus } : { status: { not: "DELETED" } }),
  };
  const where: Prisma.UserWhereInput = {
    AND: [
      baseWhere,
      ...(loginPeriodFilter ? [loginPeriodFilter] : []),
    ],
  };
  const summaryWhere: Prisma.UserWhereInput = {
    userType: "CUSTOMER",
    status: { not: "DELETED" },
  };
  const [total, totalCustomerUsers, loggedIn, loggedInToday, loggedInYesterday, loggedInLast7Days, data] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.count({ where: summaryWhere }),
    prisma.user.count({ where: { ...summaryWhere, lastLoginAt: { not: null } } }),
    prisma.user.count({ where: { ...summaryWhere, lastLoginAt: { gte: todayStart, lt: tomorrowStart } } }),
    prisma.user.count({ where: { ...summaryWhere, lastLoginAt: { gte: yesterdayStart, lt: todayStart } } }),
    prisma.user.count({ where: { ...summaryWhere, lastLoginAt: { gte: nairobiDayStart(-6), lt: tomorrowStart } } }),
    prisma.user.findMany({
      where,
      orderBy: [{ lastLoginAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      skip: (page - 1) * take,
      take,
      select: {
        userId: true,
        username: true,
        firstName: true,
        lastName: true,
        emailAddress: true,
        phoneNumber: true,
        status: true,
        lastLoginAt: true,
        createdAt: true,
        customer: {
          select: {
            customerId: true,
            customerNumber: true,
            customerType: true,
            firstName: true,
            middleName: true,
            lastName: true,
            organizationName: true,
            phoneNumber: true,
            emailAddress: true,
            status: true,
          },
        },
        customerAccountAccess: {
          where: { status: "ACTIVE" },
          orderBy: [{ isDefault: "desc" }, { account: { accountNumber: "asc" } }],
          select: {
            accountId: true,
            isDefault: true,
            accessRole: true,
            account: { select: { accountNumber: true, accountStatus: true } },
          },
        },
      },
    }),
  ]);

  res.json({
    data,
    total,
    summary: {
      total: totalCustomerUsers,
      loggedIn,
      neverLoggedIn: totalCustomerUsers - loggedIn,
      loggedInToday,
      loggedInYesterday,
      loggedInLast7Days,
    },
    page,
    take,
    pages: Math.max(1, Math.ceil(total / take)),
  });
});

const userCreate = z.object({
  username: z.string().trim().min(3).max(80),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  emailAddress: z.string().trim().email(),
  phoneNumber: z.string().trim().max(30).optional().nullable(),
  password: z.string().min(8).max(200),
  userType: z.enum(["STAFF", "SYSTEM"]).default("STAFF"),
  status: status.default("ACTIVE"),
  twoFactorEnabled: z.boolean().default(false),
  roleIds: z.array(id).min(1),
  fieldProfile: fieldProfileInput.optional(),
});

adminRouter.post("/users", async (req, res) => {
  const parsed = userCreate.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { roleIds, password, fieldProfile, ...data } = parsed.data;
  try {
    const uniqueRoleIds = [...new Set(roleIds.map(String))].map(BigInt);
    const activeRoles = await prisma.role.findMany({
      where: { roleId: { in: uniqueRoleIds }, status: "ACTIVE" }, select: { roleId: true, roleCode: true },
    });
    if (activeRoles.length !== uniqueRoleIds.length) {
      return res.status(400).json({ error: "Every selected role must be active" });
    }
    const isReader = activeRoles.some((role) => role.roleCode === "METER_READER");
    if (isReader && (data.userType !== "STAFF" || !fieldProfile)) {
      return res.status(400).json({ error: "Meter readers need a staff account and field profile details" });
    }
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({ data: { ...data, phoneNumber: data.phoneNumber || null, passwordHash: await bcrypt.hash(password, 10) } });
      await tx.userRole.createMany({ data: uniqueRoleIds.map((roleId) => ({ userId: created.userId, roleId, assignedBy: BigInt(req.user!.userId) })) });
      if (isReader && fieldProfile) {
        await tx.fieldOfficer.create({ data: { userId: created.userId, ...fieldProfile, officerType: "METER_READER" } });
      }
      return created;
    });
    res.status(201).json(user);
  } catch (error) {
    if (!handlePrismaError(error, res)) throw error;
  }
});

const userUpdate = userCreate.omit({ password: true, roleIds: true, fieldProfile: true }).partial().extend({
  password: z
    .string()
    .min(8, "Password must contain at least 8 characters")
    .max(200, "Password must contain no more than 200 characters")
    .optional(),
});
adminRouter.patch("/users/:id", async (req, res) => {
  const userId = id.safeParse(req.params.id);
  const parsed = userUpdate.safeParse(req.body);
  if (!userId.success) return res.status(400).json({ error: "Invalid user ID" });
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  if (userId.data === BigInt(req.user!.userId) && parsed.data.status && parsed.data.status !== "ACTIVE") {
    return res.status(400).json({ error: "You cannot deactivate your own account" });
  }
  const existingUser = await prisma.user.findUnique({
    where: { userId: userId.data },
    select: { userType: true },
  });
  if (!existingUser) return res.status(404).json({ error: "User not found" });
  if (existingUser.userType === "CUSTOMER") {
    return res.status(400).json({ error: "Customer app users must be managed from the customer profile" });
  }
  const { password, ...data } = parsed.data;
  try {
    const user = await prisma.user.update({ where: { userId: userId.data }, data: { ...data, ...(password ? { passwordHash: await bcrypt.hash(password, 10) } : {}) } });
    res.json(user);
  } catch (error) {
    if (!handlePrismaError(error, res)) throw error;
  }
});

adminRouter.delete("/users/:id", async (req, res) => {
  const userId = id.safeParse(req.params.id);
  if (!userId.success) return res.status(400).json({ error: "Invalid user" });
  if (userId.data === BigInt(req.user!.userId)) {
    return res.status(400).json({ error: "You cannot delete your own account" });
  }

  const user = await prisma.user.findUnique({
    where: { userId: userId.data },
    select: { userId: true, userType: true, status: true },
  });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.userType === "CUSTOMER") {
    return res.status(400).json({ error: "Customer app users must be managed from the customer profile" });
  }
  if (user.status === "DELETED") {
    return res.status(409).json({ error: "This user has already been deleted" });
  }

  const deletedIdentity = `deleted-${user.userId.toString()}`;
  const deletedAt = new Date();
  const unusablePasswordHash = await bcrypt.hash(randomUUID(), 12);
  await prisma.$transaction(async (tx) => {
    await tx.customerAccountAccess.deleteMany({ where: { userId: user.userId } });
    await tx.userRole.updateMany({
      where: { userId: user.userId, status: "ACTIVE" },
      data: { status: "INACTIVE", effectiveTo: deletedAt },
    });
    await tx.fieldOfficer.updateMany({
      where: { userId: user.userId },
      data: { status: "INACTIVE", updatedAt: deletedAt },
    });
    await tx.user.update({
      where: { userId: user.userId },
      data: {
        username: deletedIdentity,
        firstName: "Deleted",
        lastName: "Account",
        emailAddress: `${deletedIdentity}@deleted.samdamte.invalid`,
        phoneNumber: null,
        passwordHash: unusablePasswordHash,
        customerId: null,
        twoFactorEnabled: false,
        status: "DELETED",
        updatedAt: deletedAt,
      },
    });
  });

  res.json({ message: "User deleted successfully" });
});

adminRouter.delete("/users/:id/permanent", async (req, res) => {
  const userId = id.safeParse(req.params.id);
  if (!userId.success) return res.status(400).json({ error: "Invalid user" });

  const user = await prisma.user.findUnique({
    where: { userId: userId.data },
    select: { userId: true, userType: true, status: true },
  });
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.userType === "CUSTOMER") {
    return res.status(400).json({ error: "Customer app users must be managed from the customer profile" });
  }
  if (user.status !== "DELETED") {
    return res.status(400).json({ error: "Only users already marked as deleted can be permanently removed" });
  }

  try {
    await prisma.$transaction(async (tx) => {
      await tx.customerAccountAccess.deleteMany({ where: { userId: user.userId } });
      await tx.userRole.deleteMany({ where: { userId: user.userId } });
      await tx.fieldOfficer.deleteMany({ where: { userId: user.userId } });
      await tx.user.delete({ where: { userId: user.userId } });
    });
    return res.json({ message: "Deleted user permanently removed" });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      return res.status(409).json({
        error: "This user cannot be permanently removed because protected transaction or audit history still references the account",
      });
    }
    throw error;
  }
});

adminRouter.put("/users/:id/roles", async (req, res) => {
  const userId = id.safeParse(req.params.id);
  const parsed = z.object({ roleIds: z.array(id), fieldProfile: fieldProfileInput.optional() }).safeParse(req.body);
  if (!userId.success || !parsed.success) return res.status(400).json({ error: "Invalid role selection" });
  const uniqueRoleIds = [...new Set(parsed.data.roleIds.map(String))].map(BigInt);
  const activeRoles = await prisma.role.findMany({
    where: { roleId: { in: uniqueRoleIds }, status: "ACTIVE" }, select: { roleId: true, roleCode: true },
  });
  if (activeRoles.length !== uniqueRoleIds.length) {
    return res.status(400).json({ error: "Every selected role must be active" });
  }
  const targetUser = await prisma.user.findUnique({
    where: { userId: userId.data },
    select: { userType: true },
  });
  if (!targetUser) return res.status(404).json({ error: "User not found" });
  if (targetUser.userType === "CUSTOMER") {
    return res.status(400).json({ error: "Roles can only be assigned to staff and system users" });
  }
  if (userId.data === BigInt(req.user!.userId)) {
    const adminRole = await prisma.role.findUnique({ where: { roleCode: "SYSTEM_ADMIN" } });
    if (adminRole && !uniqueRoleIds.includes(adminRole.roleId)) return res.status(400).json({ error: "You cannot remove your own system administrator role" });
  }
  const isReader = activeRoles.some((role) => role.roleCode === "METER_READER");
  const existingProfile = await prisma.fieldOfficer.findUnique({ where: { userId: userId.data } });
  if (isReader && (targetUser.userType !== "STAFF" || (!existingProfile && !parsed.data.fieldProfile))) {
    return res.status(400).json({ error: "Meter readers need a staff account and field profile details" });
  }
  try {
    await prisma.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId: userId.data } });
      if (uniqueRoleIds.length) {
        await tx.userRole.createMany({ data: uniqueRoleIds.map((roleId) => ({ userId: userId.data, roleId, assignedBy: BigInt(req.user!.userId) })) });
      }
      if (isReader && parsed.data.fieldProfile) {
        await tx.fieldOfficer.upsert({
          where: { userId: userId.data },
          create: { userId: userId.data, ...parsed.data.fieldProfile, officerType: "METER_READER" },
          update: { ...parsed.data.fieldProfile, status: "ACTIVE" },
        });
      }
    });
    res.json({ message: "User roles and field profile updated" });
  } catch (error) {
    if (!handlePrismaError(error, res)) throw error;
  }
});

adminRouter.get("/roles", async (req, res) => {
  const includeInactive = req.query.includeInactive === "true";
  const roles = await prisma.role.findMany({
    where: includeInactive ? undefined : { status: "ACTIVE" },
    orderBy: { roleName: "asc" },
    include: {
      rolePermissions: { include: { permission: true } },
      userRoles: {
        where: { status: "ACTIVE", user: { status: { not: "DELETED" } } },
        orderBy: { assignedAt: "desc" },
        select: {
          assignedAt: true,
          user: {
            select: {
              userId: true, username: true, firstName: true, lastName: true,
              emailAddress: true, status: true, lastLoginAt: true,
            },
          },
        },
      },
      _count: { select: { userRoles: { where: { status: "ACTIVE" } } } },
    },
  });
  res.json(roles.map(({ userRoles, ...role }) => ({
    ...role,
    assignedUsers: userRoles.map(({ user, assignedAt }) => ({ ...user, assignedAt })),
  })));
});

adminRouter.post("/roles", async (req, res) => {
  const parsed = roleInput.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  try { res.status(201).json(await prisma.role.create({ data: parsed.data })); }
  catch (error) { if (!handlePrismaError(error, res)) throw error; }
});

adminRouter.patch("/roles/:id", async (req, res) => {
  const roleId = id.safeParse(req.params.id);
  const parsed = roleInput.partial().safeParse(req.body);
  if (!roleId.success || !parsed.success) return res.status(400).json({ error: "Invalid role update" });
  try { res.json(await prisma.role.update({ where: { roleId: roleId.data }, data: parsed.data })); }
  catch (error) { if (!handlePrismaError(error, res)) throw error; }
});

adminRouter.put("/roles/:id/permissions", async (req, res) => {
  const roleId = id.safeParse(req.params.id);
  const parsed = z.object({ permissionIds: z.array(id) }).safeParse(req.body);
  if (!roleId.success || !parsed.success) return res.status(400).json({ error: "Invalid permission selection" });
  await prisma.$transaction(async (tx) => {
    await tx.rolePermission.deleteMany({ where: { roleId: roleId.data } });
    if (parsed.data.permissionIds.length) await tx.rolePermission.createMany({ data: parsed.data.permissionIds.map((permissionId) => ({ roleId: roleId.data, permissionId, grantedBy: BigInt(req.user!.userId) })) });
  });
  res.json({ message: "Role permissions updated" });
});

adminRouter.get("/permissions", async (_req, res) => res.json(await prisma.permission.findMany({ orderBy: [{ moduleName: "asc" }, { permissionName: "asc" }] })));
adminRouter.post("/permissions", async (req, res) => {
  const parsed = permissionInput.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  try { res.status(201).json(await prisma.permission.create({ data: parsed.data })); }
  catch (error) { if (!handlePrismaError(error, res)) throw error; }
});
adminRouter.patch("/permissions/:id", async (req, res) => {
  const permissionId = id.safeParse(req.params.id);
  const parsed = permissionInput.partial().safeParse(req.body);
  if (!permissionId.success || !parsed.success) return res.status(400).json({ error: "Invalid permission update" });
  try { res.json(await prisma.permission.update({ where: { permissionId: permissionId.data }, data: parsed.data })); }
  catch (error) { if (!handlePrismaError(error, res)) throw error; }
});
