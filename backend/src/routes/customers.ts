import { Router } from "express";
import { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { isSystemAdmin, requireAuth, requireRole, requireRoleOrPermission, requireScopedPermission, SCOPED_STAFF_ROLES } from "../middleware/auth";
import {
  buildCustomerProfileChanges,
  compareCustomerActivityNewestFirst,
  customerActivityPagination,
  normalizeCustomerActivity,
} from "../lib/customerActivity";
import { resolveCustomerPortalUsername } from "../lib/customerPortalUsername";

export const customersRouter = Router();
customersRouter.use(requireAuth);
const customerViewAccess = requireScopedPermission(SCOPED_STAFF_ROLES, ["CUSTOMER_VIEW"]);
const customerManageAccess = requireScopedPermission(SCOPED_STAFF_ROLES, ["CUSTOMER_MANAGE"]);
const systemAdminAccess = requireRole("SYSTEM_ADMIN");
const customerStatuses = ["ACTIVE", "INACTIVE", "SUSPENDED", "CLOSED"] as const;

const clearMistakenCustomerSchema = z.object({
  confirmation: z.string().trim().min(1),
  reason: z.string().trim().min(10).max(1000),
});

function normalizeKenyanPhone(value: unknown) {
  if (typeof value !== "string") return value;
  const compact = value.trim().replace(/[\s()-]/g, "");
  if (compact.startsWith("0")) return `+254${compact.slice(1)}`;
  if (compact.startsWith("254")) return `+${compact}`;
  return compact;
}

// Mirrors ck_customer_identity in the DDL: individuals need a name,
// organizations need an org name. Enforced here too so we fail fast
// with a clean error instead of a raw Postgres constraint violation.
const createCustomerSchema = z
  .object({
    customerType: z.enum(["INDIVIDUAL", "ORGANIZATION"]),
    firstName: z.string().min(1).optional(),
    middleName: z.string().optional(),
    lastName: z.string().min(1).optional(),
    organizationName: z.string().min(1).optional(),
    nationalId: z.string().optional(),
    registrationNumber: z.string().optional(),
    phoneNumber: z.preprocess(
      normalizeKenyanPhone,
      z.string().regex(/^\+254\d{9}$/, "Phone number must use +254 followed by 9 digits"),
    ),
    alternativePhone: z.string().optional(),
    emailAddress: z.string().email().optional(),
    preferredLanguage: z.enum(["EN", "SW"]).default("EN"),
    smsOptOut: z.boolean().default(false),
    documents: z.array(z.object({
      documentReference: z.string().trim().min(1).max(100),
      title: z.string().trim().min(1).max(200),
      fileName: z.string().trim().min(1).max(255),
      mimeType: z.enum(["application/pdf", "image/jpeg", "image/png"]),
      fileSize: z.number().int().positive().max(5 * 1024 * 1024),
      data: z.string().startsWith("data:").max(7_000_000),
    })).max(6).default([]),
    connectionApplicationId: z.coerce.bigint().positive().optional(),
  })
  .refine(
    (data) =>
      data.customerType === "INDIVIDUAL"
        ? !!data.firstName && !!data.lastName
        : !!data.organizationName,
    { message: "INDIVIDUAL customers need first/last name; ORGANIZATION customers need organizationName" }
  );

customersRouter.get("/", customerViewAccess, async (req, res) => {
  const search = (req.query.search as string) ?? "";
  const requestedStatus = typeof req.query.status === "string"
    ? req.query.status.trim().toUpperCase()
    : "";
  const status = requestedStatus
    ? z.enum(customerStatuses).safeParse(requestedStatus)
    : null;
  if (status && !status.success) {
    return res.status(400).json({ error: "Invalid customer status" });
  }
  const meterAssignment = (req.query.meterAssignment as string) ?? "";
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Number(req.query.pageSize) || 20);

  const where: Record<string, unknown> = {};

  if (search) {
    where.OR = [
      { firstName: { contains: search, mode: "insensitive" as const } },
      { middleName: { contains: search, mode: "insensitive" as const } },
      { lastName: { contains: search, mode: "insensitive" as const } },
      { organizationName: { contains: search, mode: "insensitive" as const } },
      { customerNumber: { contains: search, mode: "insensitive" as const } },
      { phoneNumber: { contains: search } },
      { nationalId: { contains: search, mode: "insensitive" as const } },
      { registrationNumber: { contains: search, mode: "insensitive" as const } },
    ];
  }

  if (status?.success) {
    // Some upgraded databases contain legacy mixed-case values (for example,
    // "Inactive"). The directory renders those as Inactive, so filtering must
    // use the same case-insensitive interpretation.
    where.status = { equals: status.data, mode: "insensitive" as const };
  }

  const activeMeterAssignment = {
    meterAssignments: { some: { assignmentStatus: "ACTIVE" } },
  };
  if (meterAssignment === "ASSIGNED") {
    where.accounts = { some: activeMeterAssignment };
  } else if (meterAssignment === "UNASSIGNED") {
    where.accounts = { none: activeMeterAssignment };
  }

  const [items, total, withoutActiveMeter] = await Promise.all([
    prisma.customer.findMany({
      where,
      include: {
        accounts: {
          select: {
            accountId: true,
            accountNumber: true,
            meterAssignments: {
              where: { assignmentStatus: "ACTIVE" },
              select: {
                meterId: true,
                meter: { select: { meterNumber: true } },
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.customer.count({ where }),
    prisma.customer.count({
      where: {
        accounts: {
          none: {
            meterAssignments: { some: { assignmentStatus: "ACTIVE" } },
          },
        },
      },
    }),
  ]);

  res.json({
    items: items.map(({ accounts, ...customer }) => ({
      ...customer,
      status: customer.status.trim().toUpperCase(),
      accountCount: accounts.length,
      accounts: accounts.map((account) => ({
        accountId: account.accountId,
        accountNumber: account.accountNumber,
        hasActiveMeter: account.meterAssignments.length > 0,
      })),
      activeMeters: accounts.flatMap((account) =>
        account.meterAssignments.map((assignment) => ({
          meterId: assignment.meterId,
          meterNumber: assignment.meter.meterNumber,
        })),
      ),
    })),
    total,
    page,
    pageSize,
    summary: { withoutActiveMeter },
  });
});

customersRouter.delete("/:id", customerManageAccess, async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: "Invalid customer id" });
  const customerId = BigInt(req.params.id);

  try {
    const customer = await prisma.customer.findUnique({
      where: { customerId },
      select: { customerId: true, customerNumber: true },
    });
    if (!customer) return res.status(404).json({ error: "Customer not found" });

    const [dependencies] = await prisma.$queryRaw<Array<{ hasOperationalActivity: boolean }>>`
      SELECT (
        EXISTS (SELECT 1 FROM aquaflow.customer_accounts WHERE customer_id = ${customerId}) OR
        EXISTS (SELECT 1 FROM aquaflow.users WHERE customer_id = ${customerId}) OR
        EXISTS (SELECT 1 FROM aquaflow.service_requests WHERE customer_id = ${customerId}) OR
        EXISTS (SELECT 1 FROM aquaflow.new_connection_applications WHERE customer_id = ${customerId}) OR
        EXISTS (SELECT 1 FROM aquaflow.reconnection_requests WHERE customer_id = ${customerId}) OR
        EXISTS (
          SELECT 1 FROM aquaflow.notifications
          WHERE customer_id = ${customerId} AND notification_type <> 'NEW_CUSTOMER_WELCOME'
        ) OR
        EXISTS (
          SELECT 1
          FROM aquaflow.properties property
          WHERE property.owner_customer_id = ${customerId}
            AND (
              EXISTS (SELECT 1 FROM aquaflow.customer_accounts account WHERE account.property_id = property.property_id) OR
              EXISTS (SELECT 1 FROM aquaflow.work_orders work_order WHERE work_order.property_id = property.property_id)
            )
        )
      ) AS "hasOperationalActivity"`;
    if (dependencies?.hasOperationalActivity) {
      return res.status(409).json({
        error: "This customer has an account, login, service request, or other operational record and cannot be removed safely",
      });
    }

    const removed = await prisma.$transaction(async (tx) => {
      const properties = await tx.property.findMany({
        where: { ownerCustomerId: customerId },
        select: { propertyId: true },
      });

      // Retain delivery history without retaining a foreign key to the removed profile.
      await tx.notification.updateMany({
        where: { customerId, notificationType: "NEW_CUSTOMER_WELCOME" },
        data: { customerId: null },
      });
      // Explicit deletes support upgraded databases whose legacy foreign keys
      // predate the current ON DELETE CASCADE definitions.
      await tx.customerDocument.deleteMany({ where: { customerId } });
      await tx.customerProfileChange.deleteMany({ where: { customerId } });
      await tx.property.deleteMany({ where: { ownerCustomerId: customerId } });
      await tx.customer.delete({ where: { customerId } });
      return properties.length;
    });

    res.json({
      message: `${customer.customerNumber} removed${removed ? ` with ${removed} unused ${removed === 1 ? "property" : "properties"}` : ""}.`,
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      return res.status(409).json({ error: "This customer still has a linked operational record and cannot be removed safely" });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010" && error.meta?.code === "23503") {
      return res.status(409).json({ error: "This customer still has a linked operational record and cannot be removed safely" });
    }
    next(error);
  }
});

customersRouter.post("/:id/clear-mistake", systemAdminAccess, async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: "Invalid customer id" });
  const parsed = clearMistakenCustomerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: "Type the customer or account number and provide a reason of at least 10 characters",
    });
  }

  const customerId = BigInt(req.params.id);
  try {
    const customer = await prisma.customer.findUnique({
      where: { customerId },
      select: {
        customerId: true,
        customerNumber: true,
        createdAt: true,
        accounts: {
          select: {
            accountId: true,
            accountNumber: true,
            propertyId: true,
            openingBalance: true,
            currentBalance: true,
            createdAt: true,
          },
        },
      },
    });
    if (!customer) return res.status(404).json({ error: "Customer not found" });
    if (!customer.accounts.length) {
      return res.status(409).json({
        error: "This customer has no service account. Use the standard Remove action instead.",
      });
    }

    const confirmation = parsed.data.confirmation.toUpperCase();
    const validReferences = [
      customer.customerNumber,
      ...customer.accounts.map((account) => account.accountNumber),
    ].map((reference) => reference.toUpperCase());
    if (!validReferences.includes(confirmation)) {
      return res.status(400).json({ error: "The confirmation does not match this customer or any linked account number" });
    }

    const hasNonZeroBalance = customer.accounts.some(
      (account) => !account.openingBalance.isZero() || !account.currentBalance.isZero(),
    );
    if (hasNonZeroBalance) {
      return res.status(409).json({
        error: "This record has a non-zero opening or current balance and cannot be cleared",
      });
    }

    const accountIds = customer.accounts.map((account) => account.accountId);
    const propertyIds = Array.from(new Set(customer.accounts.map((account) => account.propertyId)));
    const linkedConnections = await prisma.newConnectionApplication.findMany({
      where: {
        OR: [
          { customerId },
          { accountId: { in: accountIds } },
        ],
      },
      select: {
        connectionApplicationId: true,
        applicationNumber: true,
        status: true,
        amountPaid: true,
        quotationTotal: true,
        paymentReference: true,
        workOrderId: true,
      },
    });
    const paidConnections = linkedConnections.filter(
      (application) => !application.amountPaid.isZero() || Boolean(application.paymentReference),
    );
    const unpaidConnections = linkedConnections.filter(
      (application) => application.amountPaid.isZero() && !application.paymentReference,
    );
    const linkedWorkOrderIds = linkedConnections.flatMap((application) =>
      application.workOrderId ? [application.workOrderId] : [],
    );
    const workOrderExclusionIds = linkedWorkOrderIds.length ? linkedWorkOrderIds : [BigInt(-1)];
    const [activity] = await prisma.$queryRaw<Array<{
      hasLogin: boolean;
      hasMeterHistory: boolean;
      hasBillingHistory: boolean;
      hasOtherWorkflow: boolean;
      hasNotificationHistory: boolean;
    }>>`
      SELECT
        (
          EXISTS (SELECT 1 FROM aquaflow.users WHERE customer_id = ${customerId}) OR
          EXISTS (SELECT 1 FROM aquaflow.customer_account_access WHERE account_id IN (${Prisma.join(accountIds)}))
        ) AS "hasLogin",
        (
          EXISTS (SELECT 1 FROM aquaflow.meter_assignments WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.meter_replacements WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.meter_readings WHERE account_id IN (${Prisma.join(accountIds)}))
        ) AS "hasMeterHistory",
        (
          EXISTS (SELECT 1 FROM aquaflow.bills WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.payments WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.receipts WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.suspense_payments WHERE resolved_account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.mpesa_stk_requests WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.payment_plans WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.promises_to_pay WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.debt_notices WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.disconnection_list_items WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.debt_write_offs WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.arrears_actions WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.account_balance_reconciliations WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.account_adjustments WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.manual_invoices WHERE account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.disconnection_postings WHERE account_id IN (${Prisma.join(accountIds)}))
        ) AS "hasBillingHistory",
        (
          EXISTS (SELECT 1 FROM aquaflow.service_requests WHERE customer_id = ${customerId} OR account_id IN (${Prisma.join(accountIds)})) OR
          EXISTS (SELECT 1 FROM aquaflow.reconnection_requests WHERE customer_id = ${customerId}) OR
          EXISTS (
            SELECT 1 FROM aquaflow.work_orders
            WHERE (account_id IN (${Prisma.join(accountIds)}) OR property_id IN (${Prisma.join(propertyIds)}))
              AND work_order_id NOT IN (${Prisma.join(workOrderExclusionIds)})
          )
        ) AS "hasOtherWorkflow",
        EXISTS (
          SELECT 1 FROM aquaflow.notifications
          WHERE (customer_id = ${customerId} OR account_id IN (${Prisma.join(accountIds)}))
            AND notification_type <> 'NEW_CUSTOMER_WELCOME'
        ) AS "hasNotificationHistory"`;
    const blockers = [
      activity?.hasLogin && "a customer portal login",
      activity?.hasMeterHistory && "meter or reading history",
      activity?.hasBillingHistory && "billing, payment, or debt history",
      activity?.hasOtherWorkflow && "a service request, reconnection, or unrelated work order",
      activity?.hasNotificationHistory && "non-welcome notification history",
    ].filter((blocker): blocker is string => Boolean(blocker));
    if (blockers.length) {
      return res.status(409).json({
        error: `This account cannot be cleared because it has ${blockers.join(", ")}`,
        blockers,
      });
    }

    const result = await prisma.$transaction(async (tx) => {
      const clearance = await tx.customerRecordClearance.create({
        data: {
          customerNumber: customer.customerNumber,
          accountNumbers: customer.accounts.map((account) => account.accountNumber),
          reason: parsed.data.reason,
          clearedBy: BigInt(req.user!.authUserId ?? req.user!.userId),
          snapshot: {
            customerId: customer.customerId.toString(),
            customerNumber: customer.customerNumber,
            customerCreatedAt: customer.createdAt.toISOString(),
            accounts: customer.accounts.map((account) => ({
              accountId: account.accountId.toString(),
              accountNumber: account.accountNumber,
              propertyId: account.propertyId.toString(),
              createdAt: account.createdAt.toISOString(),
            })),
            linkedConnectionWorkflows: linkedConnections.map((application) => ({
              connectionApplicationId: application.connectionApplicationId.toString(),
              applicationNumber: application.applicationNumber,
              status: application.status,
              amountPaid: application.amountPaid.toString(),
              paymentReference: application.paymentReference,
              workOrderId: application.workOrderId?.toString() ?? null,
            })),
          },
        },
      });

      if (unpaidConnections.length) {
        const applicationIds = unpaidConnections.map((application) => application.connectionApplicationId);
        // Explicit cleanup keeps this rollback compatible with older upgraded
        // databases that may not yet have every ON DELETE CASCADE constraint.
        await tx.$executeRaw`DELETE FROM aquaflow.field_inspection_photos WHERE connection_application_id IN (${Prisma.join(applicationIds)})`;
        await tx.$executeRaw`DELETE FROM aquaflow.field_inspection_reports WHERE connection_application_id IN (${Prisma.join(applicationIds)})`;
        await tx.newConnectionActivity.deleteMany({
          where: { connectionApplicationId: { in: applicationIds } },
        });
        await tx.newConnectionApplication.deleteMany({
          where: { connectionApplicationId: { in: applicationIds } },
        });
      }
      for (const application of paidConnections) {
        const resetStatus = application.quotationTotal.isZero() || application.amountPaid.gte(application.quotationTotal)
          ? "APPROVED"
          : "PARTIALLY_PAID";
        await tx.newConnectionApplication.update({
          where: { connectionApplicationId: application.connectionApplicationId },
          data: {
            customerId: null,
            accountId: null,
            workOrderId: null,
            status: resetStatus,
          },
        });
        await tx.newConnectionActivity.create({
          data: {
            connectionApplicationId: application.connectionApplicationId,
            activityType: "CUSTOMER_LINK_RESET",
            notes: `Mistaken customer ${customer.customerNumber} and accounts ${customer.accounts.map((account) => account.accountNumber).join(", ")} cleared. Existing payment retained; application reset to ${resetStatus}. Reason: ${parsed.data.reason}`,
            performedBy: BigInt(req.user!.authUserId ?? req.user!.userId),
          },
        });
      }
      if (linkedWorkOrderIds.length) {
        await tx.$executeRaw`DELETE FROM aquaflow.work_order_materials WHERE work_order_id IN (${Prisma.join(linkedWorkOrderIds)})`;
        await tx.$executeRaw`DELETE FROM aquaflow.field_work_order_completion_reports WHERE work_order_id IN (${Prisma.join(linkedWorkOrderIds)})`;
        await tx.$executeRaw`DELETE FROM aquaflow.field_disconnection_reports WHERE work_order_id IN (${Prisma.join(linkedWorkOrderIds)})`;
        await tx.$executeRaw`DELETE FROM aquaflow.field_reconnection_reports WHERE work_order_id IN (${Prisma.join(linkedWorkOrderIds)})`;
        await tx.$executeRaw`DELETE FROM aquaflow.work_order_consumables WHERE work_order_id IN (${Prisma.join(linkedWorkOrderIds)})`;
        await tx.$executeRaw`DELETE FROM aquaflow.work_order_evidence WHERE work_order_id IN (${Prisma.join(linkedWorkOrderIds)})`;
        await tx.$executeRaw`DELETE FROM aquaflow.work_order_updates WHERE work_order_id IN (${Prisma.join(linkedWorkOrderIds)})`;
        await tx.$executeRaw`DELETE FROM aquaflow.work_order_assignments WHERE work_order_id IN (${Prisma.join(linkedWorkOrderIds)})`;
        await tx.$executeRaw`UPDATE aquaflow.meter_alerts SET work_order_id = NULL WHERE work_order_id IN (${Prisma.join(linkedWorkOrderIds)})`;
        await tx.$executeRaw`DELETE FROM aquaflow.work_orders WHERE work_order_id IN (${Prisma.join(linkedWorkOrderIds)})`;
      }
      await tx.notification.updateMany({
        where: { customerId, notificationType: "NEW_CUSTOMER_WELCOME" },
        data: { customerId: null, accountId: null },
      });
      await tx.customerDocument.deleteMany({ where: { customerId } });
      await tx.customerProfileChange.deleteMany({ where: { customerId } });
      await tx.customerAccount.deleteMany({ where: { customerId } });
      await tx.property.deleteMany({
        where: {
          propertyId: { in: propertyIds },
          ownerCustomerId: customerId,
          accounts: { none: {} },
        },
      });
      await tx.customer.delete({ where: { customerId } });
      return clearance.clearanceId;
    });

    res.json({
      message: `${customer.customerNumber} and ${customer.accounts.length} mistaken ${customer.accounts.length === 1 ? "account" : "accounts"} cleared.${paidConnections.length ? ` ${paidConnections.map((application) => application.applicationNumber).join(", ")} kept with its existing payment and reset for fresh customer creation.` : ""}${unpaidConnections.length ? ` ${unpaidConnections.length} unpaid connection ${unpaidConnections.length === 1 ? "workflow was" : "workflows were"} removed.` : ""} Audit reference ${result}.`,
      clearanceId: result,
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2003" || (error.code === "P2010" && error.meta?.code === "23503"))) {
      return res.status(409).json({
        error: "A linked operational record still references this account, so nothing was cleared",
      });
    }
    next(error);
  }
});

customersRouter.get("/:id", customerViewAccess, async (req, res) => {
  const customer = await prisma.customer.findUnique({
    where: { customerId: BigInt(req.params.id) },
    include: {
      accounts: { include: { property: true, category: true } },
      documents: {
        select: {
          customerDocumentId: true, documentReference: true, title: true,
          fileName: true, mimeType: true, fileSize: true, createdAt: true,
        },
        orderBy: { createdAt: "desc" },
      },
      users: {
        where: { userType: "CUSTOMER" },
        select: {
          userId: true,
          username: true,
          phoneNumber: true,
          status: true,
          updatedAt: true,
          customerAccountAccess: {
            orderBy: [{ isDefault: "desc" }, { account: { accountNumber: "asc" } }],
            include: {
              account: {
                include: {
                  customer: {
                    select: {
                      customerId: true,
                      customerNumber: true,
                      customerType: true,
                      firstName: true,
                      middleName: true,
                      lastName: true,
                      organizationName: true,
                    },
                  },
                  property: { select: { physicalAddress: true } },
                },
              },
            },
          },
        },
        take: 1,
      },
    },
  });
  if (!customer) return res.status(404).json({ error: "Customer not found" });
  const { users, ...details } = customer;
  res.json({
    ...details,
    portalAccess: users[0] ? {
      username: users[0].username,
      phoneNumber: users[0].phoneNumber,
      status: users[0].status,
      updatedAt: users[0].updatedAt,
      linkedAccounts: users[0].customerAccountAccess.map((access) => ({
        accountId: access.accountId,
        accountNumber: access.account.accountNumber,
        accountStatus: access.account.accountStatus,
        currentBalance: access.account.currentBalance,
        customerId: access.account.customer.customerId,
        customerNumber: access.account.customer.customerNumber,
        customerName: access.account.customer.customerType === "ORGANIZATION"
          ? access.account.customer.organizationName || "Unnamed organization"
          : [access.account.customer.firstName, access.account.customer.middleName, access.account.customer.lastName].filter(Boolean).join(" "),
        propertyAddress: access.account.property.physicalAddress,
        accessRole: access.accessRole,
        accessStatus: access.status,
        isDefault: access.isDefault,
        verifiedAt: access.verifiedAt,
        createdAt: access.createdAt,
      })),
    } : null,
  });
});

const portalAccountLinkSchema = z.object({
  accountId: z.coerce.bigint().positive(),
  reason: z.string().trim().min(5).max(500),
});

const portalAccountActionSchema = z.object({
  action: z.enum(["SET_DEFAULT", "ACTIVATE", "SUSPEND"]),
  reason: z.string().trim().min(5).max(500),
});

async function customerPortalUser(customerId: bigint) {
  return prisma.user.findFirst({
    where: { customerId, userType: "CUSTOMER" },
    select: { userId: true, username: true },
  });
}

function portalAccessAuditChange(accountNumber: string, previousValue: string | null, newValue: string, reason: string) {
  return [
    { field: `portalAccountAccess:${accountNumber}`, previousValue, newValue },
    { field: "portalAccountAccessReason", previousValue: null, newValue: reason },
  ];
}

customersRouter.post(
  "/:id/portal-access/accounts",
  requireRoleOrPermission(["CUSTOMER_CARE_OFFICER"], ["CUSTOMER_MANAGE"]),
  async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: "Invalid customer id" });
  const parsed = portalAccountLinkSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const customerId = BigInt(req.params.id);

  try {
    const [portalUser, account] = await Promise.all([
      customerPortalUser(customerId),
      prisma.customerAccount.findUnique({
        where: { accountId: parsed.data.accountId },
        include: {
          customer: { select: { customerNumber: true } },
          property: { select: { physicalAddress: true } },
        },
      }),
    ]);
    if (!portalUser) return res.status(409).json({ error: "Create the customer portal login before linking accounts" });
    if (!account) return res.status(404).json({ error: "Water account not found" });

    const conflictingAccess = await prisma.customerAccountAccess.findFirst({
      where: {
        accountId: account.accountId,
        status: "ACTIVE",
        userId: { not: portalUser.userId },
      },
      select: { user: { select: { username: true } } },
    });
    if (conflictingAccess) {
      return res.status(409).json({
        error: `This account is already active on portal login ${conflictingAccess.user.username}. Suspend that access before linking it here.`,
        code: "PORTAL_ACCOUNT_CONFLICT",
        details: {
          accountId: account.accountId.toString(),
          username: conflictingAccess.user.username,
        },
      });
    }

    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.customerAccountAccess.findUnique({
        where: { userId_accountId: { userId: portalUser.userId, accountId: account.accountId } },
      });
      const activeCount = await tx.customerAccountAccess.count({
        where: { userId: portalUser.userId, status: "ACTIVE" },
      });
      const access = await tx.customerAccountAccess.upsert({
        where: { userId_accountId: { userId: portalUser.userId, accountId: account.accountId } },
        update: { status: "ACTIVE", accessRole: "OWNER", verifiedAt: new Date() },
        create: {
          userId: portalUser.userId,
          accountId: account.accountId,
          status: "ACTIVE",
          accessRole: "OWNER",
          verifiedAt: new Date(),
          isDefault: activeCount === 0,
        },
      });
      await tx.customerProfileChange.create({
        data: {
          customerId,
          action: existing ? "PORTAL_ACCOUNT_ACCESS_REACTIVATED" : "PORTAL_ACCOUNT_ACCESS_LINKED",
          source: "ADMIN_PORTAL_ACCESS",
          changes: portalAccessAuditChange(
            account.accountNumber,
            existing?.status ?? null,
            "ACTIVE",
            parsed.data.reason,
          ),
          changedBy: BigInt(req.user!.authUserId ?? req.user!.userId),
        },
      });
      return access;
    });

    res.status(201).json({
      message: `${account.accountNumber} is now available on ${portalUser.username}`,
      access: result,
    });
  } catch (error) {
    next(error);
  }
  },
);

customersRouter.post(
  "/:id/portal-access/accounts/:accountId/release-conflict",
  requireRoleOrPermission(["CUSTOMER_CARE_OFFICER"], ["CUSTOMER_MANAGE"]),
  async (req, res, next) => {
    if (!/^\d+$/.test(req.params.id) || !/^\d+$/.test(req.params.accountId)) {
      return res.status(400).json({ error: "Invalid customer or account id" });
    }
    const reasonResult = z.object({ reason: z.string().trim().min(5).max(500) }).safeParse(req.body);
    if (!reasonResult.success) return res.status(400).json({ error: reasonResult.error.flatten() });
    const customerId = BigInt(req.params.id);
    const accountId = BigInt(req.params.accountId);

    try {
      const targetUser = await customerPortalUser(customerId);
      if (!targetUser) return res.status(409).json({ error: "This customer does not have a portal login" });
      const conflict = await prisma.customerAccountAccess.findFirst({
        where: { accountId, status: "ACTIVE", userId: { not: targetUser.userId } },
        include: {
          account: { select: { accountNumber: true } },
          user: { select: { userId: true, username: true, customerId: true } },
        },
      });
      if (!conflict) return res.status(409).json({ error: "The conflicting portal access is no longer active. Search again and retry." });

      await prisma.$transaction(async (tx) => {
        const activeLinks = await tx.customerAccountAccess.findMany({
          where: { userId: conflict.userId, status: "ACTIVE" },
          orderBy: [{ isDefault: "desc" }, { account: { accountNumber: "asc" } }],
        });
        await tx.customerAccountAccess.update({
          where: { accessId: conflict.accessId },
          data: { status: "REVOKED", isDefault: false },
        });
        const replacement = activeLinks.find((item) => item.accountId !== conflict.accountId);
        if (conflict.isDefault && replacement) {
          await tx.customerAccountAccess.update({ where: { accessId: replacement.accessId }, data: { isDefault: true } });
        }
        const actorId = BigInt(req.user!.authUserId ?? req.user!.userId);
        if (conflict.user.customerId) {
          await tx.customerProfileChange.create({
            data: {
              customerId: conflict.user.customerId,
              action: "PORTAL_ACCOUNT_ACCESS_SUSPENDED_FOR_TRANSFER",
              source: "ADMIN_PORTAL_ACCESS",
              changes: portalAccessAuditChange(
                conflict.account.accountNumber,
                `ACTIVE on ${conflict.user.username}`,
                "REVOKED",
                reasonResult.data.reason,
              ),
              changedBy: actorId,
            },
          });
        }
        await tx.customerProfileChange.create({
          data: {
            customerId,
            action: "PORTAL_ACCOUNT_CONFLICT_RELEASED",
            source: "ADMIN_PORTAL_ACCESS",
            changes: portalAccessAuditChange(
              conflict.account.accountNumber,
              `ACTIVE on ${conflict.user.username}`,
              "AVAILABLE_TO_LINK",
              reasonResult.data.reason,
            ),
            changedBy: actorId,
          },
        });
      });

      res.json({ message: `${conflict.account.accountNumber} was suspended on ${conflict.user.username}. You can now link it here.` });
    } catch (error) {
      next(error);
    }
  },
);

customersRouter.patch(
  "/:id/portal-access/accounts/:accountId",
  requireRoleOrPermission(["CUSTOMER_CARE_OFFICER"], ["CUSTOMER_MANAGE"]),
  async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id) || !/^\d+$/.test(req.params.accountId)) {
    return res.status(400).json({ error: "Invalid customer or account id" });
  }
  const parsed = portalAccountActionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const customerId = BigInt(req.params.id);
  const accountId = BigInt(req.params.accountId);

  try {
    const portalUser = await customerPortalUser(customerId);
    if (!portalUser) return res.status(409).json({ error: "This customer does not have a portal login" });
    const access = await prisma.customerAccountAccess.findUnique({
      where: { userId_accountId: { userId: portalUser.userId, accountId } },
      include: { account: { select: { accountNumber: true } } },
    });
    if (!access) return res.status(404).json({ error: "This account is not linked to the portal login" });

    if (parsed.data.action === "ACTIVATE") {
      const conflictingAccess = await prisma.customerAccountAccess.findFirst({
        where: { accountId, status: "ACTIVE", userId: { not: portalUser.userId } },
        select: { user: { select: { username: true } } },
      });
      if (conflictingAccess) {
        return res.status(409).json({ error: `This account is already active on portal login ${conflictingAccess.user.username}` });
      }
    }

    await prisma.$transaction(async (tx) => {
      if (parsed.data.action === "SET_DEFAULT") {
        if (access.status !== "ACTIVE") throw new Error("DEFAULT_ACCOUNT_MUST_BE_ACTIVE");
        await tx.customerAccountAccess.updateMany({
          where: { userId: portalUser.userId, isDefault: true },
          data: { isDefault: false },
        });
        await tx.customerAccountAccess.update({
          where: { accessId: access.accessId },
          data: { isDefault: true },
        });
      } else if (parsed.data.action === "ACTIVATE") {
        const activeCount = await tx.customerAccountAccess.count({ where: { userId: portalUser.userId, status: "ACTIVE" } });
        await tx.customerAccountAccess.update({
          where: { accessId: access.accessId },
          data: { status: "ACTIVE", verifiedAt: new Date(), isDefault: activeCount === 0 },
        });
      } else {
        const activeLinks = await tx.customerAccountAccess.findMany({
          where: { userId: portalUser.userId, status: "ACTIVE" },
          orderBy: [{ isDefault: "desc" }, { account: { accountNumber: "asc" } }],
        });
        if (activeLinks.length <= 1) throw new Error("FINAL_ACTIVE_PORTAL_ACCOUNT");
        await tx.customerAccountAccess.update({
          where: { accessId: access.accessId },
          data: { status: "REVOKED", isDefault: false },
        });
        if (access.isDefault) {
          const replacement = activeLinks.find((item) => item.accountId !== access.accountId)!;
          await tx.customerAccountAccess.update({ where: { accessId: replacement.accessId }, data: { isDefault: true } });
        }
      }

      const nextValue = parsed.data.action === "SET_DEFAULT" ? "DEFAULT" : parsed.data.action === "ACTIVATE" ? "ACTIVE" : "REVOKED";
      await tx.customerProfileChange.create({
        data: {
          customerId,
          action: `PORTAL_ACCOUNT_${parsed.data.action}`,
          source: "ADMIN_PORTAL_ACCESS",
          changes: portalAccessAuditChange(
            access.account.accountNumber,
            access.isDefault ? "DEFAULT" : access.status,
            nextValue,
            parsed.data.reason,
          ),
          changedBy: BigInt(req.user!.authUserId ?? req.user!.userId),
        },
      });
    });

    res.json({ message: `${access.account.accountNumber} portal access updated` });
  } catch (error) {
    if (error instanceof Error && error.message === "FINAL_ACTIVE_PORTAL_ACCOUNT") {
      return res.status(409).json({ error: "The final active account cannot be removed. Suspend the portal login instead." });
    }
    if (error instanceof Error && error.message === "DEFAULT_ACCOUNT_MUST_BE_ACTIVE") {
      return res.status(409).json({ error: "Only an active linked account can be the default" });
    }
    next(error);
  }
  },
);

function customerActivityUnion(customerId: bigint) {
  return Prisma.sql`
    SELECT
      'customer-' || c.customer_id::text AS id,
      'CUSTOMER'::text AS "group",
      'CUSTOMER_REGISTERED'::text AS "activityType",
      c.customer_number::text AS reference,
      c.status::text AS status,
      'Customer profile registered'::text AS details,
      NULL::text AS reason,
      NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), '')::text AS actor,
      c.created_at AS "occurredAt",
      NULL::jsonb AS data
    FROM aquaflow.customers c
    LEFT JOIN aquaflow.users u ON u.user_id = c.created_by
    WHERE c.customer_id = ${customerId}

    UNION ALL
    SELECT
      'customer-change-' || cpc.customer_profile_change_id::text,
      'CUSTOMER', cpc.action, c.customer_number, c.status,
      'Customer profile updated', NULL,
      NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), cpc.created_at,
      jsonb_build_object('kind', 'PROFILE_CHANGE', 'source', cpc.source, 'changes', cpc.changes)
    FROM aquaflow.customer_profile_changes cpc
    JOIN aquaflow.customers c ON c.customer_id = cpc.customer_id
    LEFT JOIN aquaflow.users u ON u.user_id = cpc.changed_by
    WHERE cpc.customer_id = ${customerId}

    UNION ALL
    SELECT
      'notification-' || n.notification_id::text,
      'NOTIFICATION', n.notification_type, COALESCE(ca.account_number, n.notification_id::text),
      n.delivery_status, NULL, NULL,
      NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), n.created_at,
      jsonb_build_object(
        'kind', 'NOTIFICATION',
        'notificationType', n.notification_type,
        'channel', n.channel,
        'recipient', n.recipient,
        'deliveryStatus', n.delivery_status,
        'createdAt', n.created_at,
        'sentAt', n.sent_at,
        'accountNumber', ca.account_number,
        'messageBody', n.message_body,
        'isResend', CASE WHEN lower(COALESCE(n.metadata->>'resend', 'false')) = 'true' THEN true ELSE false END,
        'originalNotificationId', n.metadata->>'resentFromNotificationId'
      )
    FROM aquaflow.notifications n
    LEFT JOIN aquaflow.customer_accounts ca ON ca.account_id = n.account_id
    LEFT JOIN aquaflow.users u ON u.user_id = n.requested_by
    WHERE n.customer_id = ${customerId}
       OR n.account_id IN (SELECT account_id FROM customer_accounts)

    UNION ALL
    SELECT
      'service-' || sre.service_request_event_id::text,
      'SERVICE_REQUEST', sre.event_type, sr.request_number, COALESCE(sre.new_status, sr.status),
      NULLIF(CONCAT_WS(E'\n', sre.comments, CASE WHEN sre.event_type = 'STATUS_CHANGED' THEN sr.resolution END), ''),
      CASE WHEN sr.request_type = 'COMPLAINT' THEN sr.subject ELSE NULL END,
      NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), sre.created_at,
      NULL::jsonb
    FROM aquaflow.service_request_events sre
    JOIN aquaflow.service_requests sr ON sr.service_request_id = sre.service_request_id
    LEFT JOIN aquaflow.users u ON u.user_id = sre.performed_by
    WHERE sr.customer_id = ${customerId}

    UNION ALL
    SELECT
      'meter-' || me.event_id::text,
      'METER', me.event_type, m.meter_number, COALESCE(me.new_status, m.status),
      me.remarks, me.reason,
      NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), me.event_date,
      NULL::jsonb
    FROM aquaflow.meter_events me
    JOIN aquaflow.meters m ON m.meter_id = me.meter_id
    LEFT JOIN aquaflow.users u ON u.user_id = me.performed_by
    WHERE EXISTS (
      SELECT 1
      FROM aquaflow.meter_assignments ma
      JOIN customer_accounts ca ON ca.account_id = ma.account_id
      WHERE (ma.assignment_id = me.assignment_id)
         OR (me.assignment_id IS NULL
             AND ma.meter_id = me.meter_id
             AND me.event_date::date >= ma.assignment_date
             AND (ma.removal_date IS NULL OR me.event_date::date <= ma.removal_date))
    )

    UNION ALL
    SELECT
      'payment-' || pe.payment_event_id::text,
      'PAYMENT', pe.event_type, p.transaction_reference, COALESCE(pe.new_status, p.payment_status),
      COALESCE(pe.details, p.remarks), NULL,
      NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), pe.created_at,
      NULL::jsonb
    FROM aquaflow.payment_events pe
    JOIN aquaflow.payments p ON p.payment_id = pe.payment_id
    LEFT JOIN aquaflow.users u ON u.user_id = pe.performed_by
    WHERE p.account_id IN (SELECT account_id FROM customer_accounts)

    UNION ALL
    SELECT
      'payment-record-' || p.payment_id::text,
      'PAYMENT', 'PAYMENT_RECORDED', p.transaction_reference, p.payment_status,
      p.remarks, NULL,
      NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), p.created_at,
      NULL::jsonb
    FROM aquaflow.payments p
    LEFT JOIN aquaflow.users u ON u.user_id = p.received_by
    WHERE p.account_id IN (SELECT account_id FROM customer_accounts)
      AND NOT EXISTS (
        SELECT 1 FROM aquaflow.payment_events pe WHERE pe.payment_id = p.payment_id
      )

    UNION ALL
    SELECT
      'billing-' || be.billing_event_id::text,
      'BILLING', be.event_type, b.bill_number, COALESCE(be.new_status, b.status),
      be.details, NULL,
      NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), be.created_at,
      NULL::jsonb
    FROM aquaflow.billing_events be
    JOIN aquaflow.bills b ON b.bill_id = be.bill_id
    LEFT JOIN aquaflow.users u ON u.user_id = be.performed_by
    WHERE b.account_id IN (SELECT account_id FROM customer_accounts)

    UNION ALL
    SELECT
      'arrears-' || aa.arrears_action_id::text,
      'ACCOUNT', aa.action_type, ca.account_number, NULL,
      aa.details, NULL,
      NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), aa.created_at,
      NULL::jsonb
    FROM aquaflow.arrears_actions aa
    JOIN aquaflow.customer_accounts ca ON ca.account_id = aa.account_id
    LEFT JOIN aquaflow.users u ON u.user_id = aa.performed_by
    WHERE ca.customer_id = ${customerId}

    UNION ALL
    SELECT
      'reconciliation-' || abr.reconciliation_id::text,
      'ACCOUNT', 'BALANCE_RECONCILED', ca.account_number, NULL,
      NULL, abr.reason,
      NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), abr.created_at,
      NULL::jsonb
    FROM aquaflow.account_balance_reconciliations abr
    JOIN aquaflow.customer_accounts ca ON ca.account_id = abr.account_id
    LEFT JOIN aquaflow.users u ON u.user_id = abr.reconciled_by
    WHERE ca.customer_id = ${customerId}

    UNION ALL
    SELECT
      'connection-' || nca.connection_activity_id::text,
      'CONNECTION', nca.activity_type, app.application_number, app.status,
      nca.notes, NULL,
      NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), nca.performed_at,
      NULL::jsonb
    FROM aquaflow.new_connection_activities nca
    JOIN aquaflow.new_connection_applications app
      ON app.connection_application_id = nca.connection_application_id
    LEFT JOIN aquaflow.users u ON u.user_id = nca.performed_by
    WHERE app.customer_id = ${customerId}
  `;
}

customersRouter.get("/:id/activity", customerViewAccess, async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: "Invalid customer id" });
  const query = z.object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(10).max(100).default(25),
    group: z.enum(["CUSTOMER", "SERVICE_REQUEST", "METER", "PAYMENT", "BILLING", "ACCOUNT", "CONNECTION", "NOTIFICATION"]).optional(),
  }).safeParse(req.query);
  if (!query.success) return res.status(400).json({ error: query.error.flatten() });
  const customerId = BigInt(req.params.id);
  try {
    const exists = await prisma.customer.findUnique({
      where: { customerId },
      select: { customerId: true },
    });
    if (!exists) return res.status(404).json({ error: "Customer not found" });

    const base = customerActivityUnion(customerId);
    const groupFilter = query.data.group
      ? Prisma.sql`WHERE activity."group" = ${query.data.group}`
      : Prisma.empty;
    const offset = (query.data.page - 1) * query.data.pageSize;
    type ActivityRow = Parameters<typeof normalizeCustomerActivity>[0];
    const [activities, counts] = await Promise.all([
      prisma.$queryRaw<ActivityRow[]>(Prisma.sql`
        WITH customer_accounts AS (
          SELECT account_id FROM aquaflow.customer_accounts WHERE customer_id = ${customerId}
        ), activity AS (${base})
        SELECT * FROM activity
        ${groupFilter}
        ORDER BY "occurredAt" DESC, id DESC
        LIMIT ${query.data.pageSize} OFFSET ${offset}
      `),
      prisma.$queryRaw<Array<{ group: string; total: bigint }>>(Prisma.sql`
        WITH customer_accounts AS (
          SELECT account_id FROM aquaflow.customer_accounts WHERE customer_id = ${customerId}
        ), activity AS (${base})
        SELECT "group", COUNT(*)::bigint AS total
        FROM activity
        GROUP BY "group"
      `),
    ]);
    const groupCounts = Object.fromEntries(counts.map((row) => [row.group, Number(row.total)]));
    const total = query.data.group
      ? Number(groupCounts[query.data.group] ?? 0)
      : Object.values(groupCounts).reduce((sum, count) => sum + count, 0);
    res.json({
      items: activities
        .map(normalizeCustomerActivity)
        .sort(compareCustomerActivityNewestFirst),
      groupCounts,
      ...customerActivityPagination(total, query.data.page, query.data.pageSize),
    });
  } catch (error) {
    next(error);
  }
});

customersRouter.get("/:id/documents/:documentId/content", customerViewAccess, async (req, res, next) => {
  try {
    if (!/^\d+$/.test(req.params.id) || !/^\d+$/.test(req.params.documentId)) {
      return res.status(400).json({ error: "Invalid customer document reference" });
    }
    const document = await prisma.customerDocument.findFirst({
      where: {
        customerDocumentId: BigInt(req.params.documentId),
        customerId: BigInt(req.params.id),
      },
      select: { fileName: true, mimeType: true, fileData: true },
    });
    if (!document) return res.status(404).json({ error: "Customer document not found" });

    const match = document.fileData.match(/^data:(application\/pdf|image\/(?:jpeg|png));base64,([A-Za-z0-9+/=\r\n]+)$/);
    if (!match) return res.status(422).json({ error: "Document content is unavailable" });
    const mimeType = document.mimeType && ["application/pdf", "image/jpeg", "image/png"].includes(document.mimeType)
      ? document.mimeType
      : match[1];
    const fileName = (document.fileName || "customer-document")
      .replace(/[\r\n"]/g, "_");
    res.setHeader("Content-Type", mimeType);
    res.setHeader("Content-Disposition", `inline; filename="${fileName}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(Buffer.from(match[2], "base64"));
  } catch (error) {
    next(error);
  }
});

const customerPortalAccessSchema = z.object({
  password: z.string().min(8, "Password must contain at least 8 characters").max(200),
  phoneNumber: z.preprocess(
    normalizeKenyanPhone,
    z.string().regex(/^\+254\d{9}$/, "Phone number must use +254 followed by 9 digits"),
  ),
});

customersRouter.post(
  "/:id/portal-access",
  requireRoleOrPermission(["CUSTOMER_CARE_OFFICER"], ["CUSTOMER_MANAGE"]),
  async (req, res, next) => {
    const customerId = z.string().regex(/^\d+$/).safeParse(req.params.id);
    const parsed = customerPortalAccessSchema.safeParse(req.body);
    if (!customerId.success || !parsed.success) {
      return res.status(400).json({
        error: parsed.success ? "Invalid customer ID" : parsed.error.flatten(),
      });
    }

    const customer = await prisma.customer.findUnique({
      where: { customerId: BigInt(customerId.data) },
      include: { accounts: { orderBy: { accountNumber: "asc" } } },
    });
    if (!customer) return res.status(404).json({ error: "Customer not found" });
    if (customer.status !== "ACTIVE") {
      return res.status(409).json({ error: "Portal access can only be created for an active customer" });
    }
    if (!customer.accounts.length) {
      return res.status(409).json({ error: "Add a water account before creating portal access" });
    }

    const displayName = customer.organizationName ||
      [customer.firstName, customer.middleName, customer.lastName].filter(Boolean).join(" ") ||
      customer.customerNumber;
    const nameParts = displayName.trim().split(/\s+/);
    const passwordHash = await bcrypt.hash(parsed.data.password, 12);

    try {
      const result = await prisma.$transaction(async (tx) => {
        const portalUsername = await resolveCustomerPortalUsername(
          customer.customerNumber,
          customer.customerId,
          (username) => tx.user.findUnique({
            where: { username },
            select: { customerId: true },
          }),
        );
        const existing = await tx.user.findFirst({
          where: {
            OR: [
              { username: customer.customerNumber },
              { customerId: customer.customerId },
            ],
          },
        });
        const common = {
          username: portalUsername,
          firstName: nameParts[0] || "Customer",
          lastName: nameParts.slice(1).join(" ") || "Account",
          phoneNumber: parsed.data.phoneNumber,
          passwordHash,
          userType: "CUSTOMER" as const,
          customerId: customer.customerId,
          status: "ACTIVE" as const,
        };
        const user = existing
          ? await tx.user.update({ where: { userId: existing.userId }, data: common })
          : await tx.user.create({
              data: {
                ...common,
                emailAddress: `${customer.customerNumber.toLowerCase()}@customer.samdamte.local`,
              },
            });

        const currentAccess = await tx.customerAccountAccess.findMany({
          where: { userId: user.userId },
          orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
        });
        const currentAccountIds = new Set(currentAccess.map((access) => access.accountId.toString()));
        const preservedDefault = currentAccess.find((access) => access.status === "ACTIVE" && access.isDefault)
          ?? currentAccess.find((access) => access.status === "ACTIVE");
        const initialDefaultAccountId = preservedDefault?.accountId
          ?? (currentAccess.length === 0 ? customer.accounts[0]?.accountId : undefined);

        await Promise.all(customer.accounts
          .filter((account) => !currentAccountIds.has(account.accountId.toString()))
          .map((account) => tx.customerAccountAccess.create({
            data: {
              userId: user.userId,
              accountId: account.accountId,
              status: "ACTIVE",
              accessRole: "OWNER",
              verifiedAt: new Date(),
              isDefault: account.accountId === initialDefaultAccountId,
            },
          })));

        if (preservedDefault && !preservedDefault.isDefault) {
          await tx.customerAccountAccess.update({
            where: { accessId: preservedDefault.accessId },
            data: { isDefault: true },
          });
        }
        return { user, created: !existing };
      });

      res.json({
        username: result.user.username,
        phoneNumber: result.user.phoneNumber,
        status: result.user.status,
        created: result.created,
        linkedAccounts: customer.accounts.map((account) => account.accountNumber),
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return res.status(409).json({ error: "That phone number or portal identity is already assigned to another user" });
      }
      next(error);
    }
  },
);

// Editable subset — customerType and customerNumber are intentionally not
// editable here: changing type would violate ck_customer_identity retroactively,
// and the number is the durable reference used across bills/accounts (FRS rule #1).
//
// All optional text fields use the `optText` transform so that an empty string
// sent from the frontend is treated as "no change" rather than a validation
// failure — this prevents the common bug where the edit form serialises unused
// type-conditional fields (e.g. organizationName="") for an Individual customer.
const optText = z.string().optional().transform((v) => (v === "" ? undefined : v));

const updateCustomerSchema = z.object({
  firstName:          optText,
  middleName:         optText,
  lastName:           optText,
  organizationName:   optText,
  nationalId:         optText,
  registrationNumber: optText,
  phoneNumber:        z.preprocess(
    (value) => value === undefined ? undefined : normalizeKenyanPhone(value),
    z.string().regex(/^\+254\d{9}$/, "Phone number must use +254 followed by 9 digits").optional(),
  ),
  alternativePhone:   optText,
  emailAddress:       z
    .string()
    .email()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v === "" ? undefined : v)),
  preferredLanguage:  z.enum(["EN", "SW"]).optional(),
  smsOptOut:           z.boolean().optional(),
  status:             z.enum(["ACTIVE", "INACTIVE", "SUSPENDED", "CLOSED"]).optional(),
});

const bulkCustomerStatusSchema = z.object({
  customerIds: z.array(z.string().regex(/^\d+$/)).min(1).max(1000),
  status: z.enum(["ACTIVE", "INACTIVE", "SUSPENDED", "CLOSED"]),
});

const bulkCustomerRowSchema = z
  .object({
    customerNumber: z.string().trim().min(1).max(50),
    customerType: z.enum(["INDIVIDUAL", "ORGANIZATION"]),
    firstName: z.string().trim().optional(),
    middleName: z.string().trim().optional(),
    lastName: z.string().trim().optional(),
    organizationName: z.string().trim().optional(),
    nationalId: z.string().trim().optional(),
    registrationNumber: z.string().trim().optional(),
    phoneNumber: z.string().trim().min(1).max(30),
    alternativePhone: z.string().trim().optional(),
    emailAddress: z.preprocess(
      (value) =>
        typeof value === "string" && value.trim() === ""
          ? undefined
          : value,
      z.string().trim().email().optional(),
    ),
    preferredLanguage: z.enum(["EN", "SW"]).default("EN"),
    status: z.enum(["ACTIVE", "INACTIVE", "SUSPENDED", "CLOSED"]).default("ACTIVE"),
    registrationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .refine(
    (row) =>
      row.customerType === "INDIVIDUAL"
        ? Boolean(row.firstName)
        : Boolean(row.organizationName),
    { message: "Individual customers require a first name; organizations require an organization name" },
  );

const bulkCustomerImportSchema = z.object({
  customers: z.array(bulkCustomerRowSchema).min(1).max(1000),
});

customersRouter.post("/bulk-import", customerManageAccess, async (req, res, next) => {
  try {
  const parsed = bulkCustomerImportSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }

  const rows = parsed.data.customers;
  const duplicateErrors: string[] = [];
  const duplicateFields: Array<[keyof (typeof rows)[number], string]> = [
    ["customerNumber", "customer number"],
    ["nationalId", "national ID"],
    ["registrationNumber", "registration number"],
  ];

  for (const [field, label] of duplicateFields) {
    const seen = new Map<string, number>();
    rows.forEach((row, index) => {
      const value = row[field];
      if (typeof value !== "string" || !value) return;
      const key = value.toLocaleUpperCase();
      const first = seen.get(key);
      if (first !== undefined) {
        duplicateErrors.push(`Rows ${first + 2} and ${index + 2} use the same ${label} (${value}).`);
      } else {
        seen.set(key, index);
      }
    });
  }

  const existing = await prisma.customer.findMany({
    where: {
      OR: [
        { customerNumber: { in: rows.map((row) => row.customerNumber) } },
        { nationalId: { in: rows.map((row) => row.nationalId).filter((value): value is string => Boolean(value)) } },
        { registrationNumber: { in: rows.map((row) => row.registrationNumber).filter((value): value is string => Boolean(value)) } },
      ],
    },
    select: { customerNumber: true, nationalId: true, registrationNumber: true },
  });

  const existingNumbers = new Set(existing.map((row) => row.customerNumber));
  const existingNationalIds = new Set(existing.map((row) => row.nationalId).filter(Boolean));
  const existingRegistrationNumbers = new Set(existing.map((row) => row.registrationNumber).filter(Boolean));
  rows.forEach((row, index) => {
    if (existingNumbers.has(row.customerNumber)) duplicateErrors.push(`Row ${index + 2}: customer number ${row.customerNumber} already exists.`);
    if (row.nationalId && existingNationalIds.has(row.nationalId)) duplicateErrors.push(`Row ${index + 2}: national ID ${row.nationalId} already exists.`);
    if (row.registrationNumber && existingRegistrationNumbers.has(row.registrationNumber)) duplicateErrors.push(`Row ${index + 2}: registration number ${row.registrationNumber} already exists.`);
  });

  if (duplicateErrors.length) {
    return res.status(409).json({ error: duplicateErrors.slice(0, 100).join("\n") });
  }

  const result = await prisma.$transaction(async (tx) => {
    // Fail before the reverse proxy timeout if another session is holding a
    // lock (for example, an uncommitted operational reset transaction).
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '10s'");
    await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '45s'");
    return tx.customer.createMany({
      data: rows.map((row) => ({
      customerNumber: row.customerNumber,
      customerType: row.customerType,
      firstName: row.firstName || null,
      middleName: row.middleName || null,
      lastName: row.lastName || null,
      organizationName: row.organizationName || null,
      nationalId: row.nationalId || null,
      registrationNumber: row.registrationNumber || null,
      phoneNumber: row.phoneNumber,
      alternativePhone: row.alternativePhone || null,
      emailAddress: row.emailAddress || null,
      preferredLanguage: row.preferredLanguage,
      status: row.status,
      registrationDate: row.registrationDate
        ? new Date(`${row.registrationDate}T00:00:00.000Z`)
        : new Date(),
      createdBy: req.user ? BigInt(req.user.userId) : null,
      })),
    });
  });

  res.status(201).json({ imported: result.count });
  } catch (error) {
    console.error("Customer bulk import failed", error);
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      const target = Array.isArray(error.meta?.target)
        ? error.meta.target.join(", ")
        : String(error.meta?.target ?? "customer data");
      if (error.code === "P2002") {
        return res.status(409).json({
          error: `Customer import conflicts with an existing unique value (${target}).`,
        });
      }
      if (error.code === "P2003") {
        return res.status(409).json({
          error: "Customer import references a related record that does not exist.",
        });
      }
      if (error.code === "P2024") {
        return res.status(503).json({
          error: "The database connection pool timed out while importing customers.",
        });
      }
      return res.status(500).json({
        error: `Customer import database error (${error.code}). Check the backend log for details.`,
      });
    }
    next(error);
  }
});

customersRouter.patch("/bulk-status", customerManageAccess, async (req, res, next) => {
  const parsed = bulkCustomerStatusSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }

  try {
    const customerIds = parsed.data.customerIds.map((id) => BigInt(id));
    const previous = await prisma.customer.findMany({
      where: { customerId: { in: customerIds }, status: { not: parsed.data.status } },
      select: { customerId: true, status: true },
    });
    const now = new Date();
    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.customer.updateMany({
        where: { customerId: { in: previous.map((customer) => customer.customerId) } },
        data: { status: parsed.data.status, updatedAt: now },
      });
      if (previous.length) {
        await tx.customerProfileChange.createMany({
          data: previous.map((customer) => ({
            customerId: customer.customerId,
            action: "CUSTOMER_PROFILE_UPDATED",
            source: "CUSTOMER_BULK_STATUS_API",
            changes: [{ field: "status", previousValue: customer.status, newValue: parsed.data.status }],
            changedBy: req.user ? BigInt(req.user.userId) : null,
            createdAt: now,
          })),
        });
      }
      return updated;
    });
    res.json({ updated: result.count, status: parsed.data.status });
  } catch (error) {
    next(error);
  }
});

customersRouter.patch("/:id", customerManageAccess, async (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: "Invalid customer id" });
  const parsed = updateCustomerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  // Drop undefined values so Prisma leaves those columns untouched
  const data = Object.fromEntries(
    Object.entries(parsed.data).filter(([, v]) => v !== undefined)
  );

  try {
    const customerId = BigInt(req.params.id);
    const customer = await prisma.$transaction(async (tx) => {
      const previous = await tx.customer.findUnique({ where: { customerId } });
      if (!previous) return null;
      const changes = buildCustomerProfileChanges(previous, data);
      if (!changes.length) return previous;
      const now = new Date();
      const updated = await tx.customer.update({
        where: { customerId },
        data: { ...data, updatedAt: now },
      });
      await tx.customerProfileChange.create({
        data: {
          customerId,
          action: "CUSTOMER_PROFILE_UPDATED",
          source: "CUSTOMER_PROFILE_API",
          changes,
          changedBy: req.user ? BigInt(req.user.userId) : null,
          createdAt: now,
        },
      });
      return updated;
    });
    if (!customer) return res.status(404).json({ error: "Customer not found" });
    res.json(customer);
  } catch (error) {
    next(error);
  }
});

customersRouter.post(
  "/",
  requireScopedPermission(SCOPED_STAFF_ROLES, ["CUSTOMER_MANAGE", "CONNECTION_PROCESS"]),
  async (req, res) => {
  const parsed = createCustomerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const data = parsed.data;

  try {
    const isScopedStaff = !isSystemAdmin(req) && Boolean(
      req.user?.roles.some((role) => SCOPED_STAFF_ROLES.includes(role)),
    );
    if (isScopedStaff) {
      const canManageCustomers = Boolean(await prisma.rolePermission.count({
        where: {
          permission: { permissionCode: "CUSTOMER_MANAGE" },
          role: {
            status: "ACTIVE",
            userRoles: { some: { userId: BigInt(req.user!.userId), status: "ACTIVE" } },
          },
        },
      }));
      if (!canManageCustomers) {
        if (!data.connectionApplicationId) {
          return res.status(403).json({ error: "Customer creation is allowed only from an approved new connection" });
        }
        const application = await prisma.newConnectionApplication.findUnique({
          where: { connectionApplicationId: data.connectionApplicationId },
          select: { status: true, customerId: true },
        });
        if (!application) return res.status(404).json({ error: "Connection application not found" });
        if (application.status !== "APPROVED" || application.customerId) {
          return res.status(409).json({ error: "Only an approved application without a linked customer can create a customer" });
        }
      }
    }
    const customer = await prisma.$transaction(async (tx) => {
      // Serialize number allocation and derive the next value from the highest
      // number for this year. A row count is unsafe after imports/deletions and
      // allows concurrent requests to select the same customer number.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('aquaflow-customer-number'))::text AS lock`;
      const year = new Date().getFullYear();
      const pattern = `CUST-${year}-%`;
      const [sequence] = await tx.$queryRaw<Array<{ maxSequence: number }>>`
        SELECT COALESCE(
          MAX(CAST(substring(customer_number FROM '[0-9]+$') AS INTEGER)),
          0
        )::INTEGER AS "maxSequence"
        FROM aquaflow.customers
        WHERE customer_number LIKE ${pattern}`;
      const customerNumber = `CUST-${year}-${String(sequence.maxSequence + 1).padStart(5, "0")}`;

      return tx.customer.create({
        data: {
          customerNumber,
          customerType: data.customerType,
          firstName: data.firstName,
          middleName: data.middleName,
          lastName: data.lastName,
          organizationName: data.organizationName,
          nationalId: data.nationalId,
          registrationNumber: data.registrationNumber,
          phoneNumber: data.phoneNumber,
          alternativePhone: data.alternativePhone,
          emailAddress: data.emailAddress,
          preferredLanguage: data.preferredLanguage,
          smsOptOut: data.smsOptOut,
          createdBy: req.user ? BigInt(req.user.userId) : null,
          documents: data.documents.length ? {
            create: data.documents.map((document) => ({
              documentReference: document.documentReference,
              title: document.title,
              fileName: document.fileName,
              mimeType: document.mimeType,
              fileSize: document.fileSize,
              fileData: document.data,
              uploadedBy: req.user ? BigInt(req.user.userId) : null,
            })),
          } : undefined,
        },
      });
    });

    res.status(201).json(customer);
  } catch (error: any) {
    if (error?.code === "P2002") {
      const fields = Array.isArray(error?.meta?.target)
        ? error.meta.target.join(", ")
        : "customer identity";
      return res.status(409).json({
        error: `A customer with the same ${fields.replace(/_/g, " ")} already exists. Search for and link that customer instead.`,
      });
    }
    console.error("Customer creation failed", error);
    return res.status(500).json({ error: "Customer creation failed. No customer was saved." });
  }
});
