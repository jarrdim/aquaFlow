export function preferredCustomerPortalUsername(customerNumber: string) {
  const normalized = customerNumber.trim().toUpperCase();
  const segments = normalized.split("-").filter(Boolean);
  const finalSegment = segments[segments.length - 1] ?? normalized;
  const digits = finalSegment.replace(/\D/g, "");
  const shortNumber = digits.replace(/^0+/, "") || "0";
  return `CUST-${shortNumber}`;
}

type UsernameOwner = { customerId: bigint | null } | null;

export async function resolveCustomerPortalUsername(
  customerNumber: string,
  customerId: bigint,
  findOwner: (username: string) => Promise<UsernameOwner>,
) {
  const preferred = preferredCustomerPortalUsername(customerNumber);
  const preferredOwner = await findOwner(preferred);
  if (!preferredOwner || preferredOwner.customerId === customerId) return preferred;

  const fallbackBase = `${preferred}-${customerId.toString()}`;
  let candidate = fallbackBase;
  let sequence = 2;
  while (true) {
    const owner = await findOwner(candidate);
    if (!owner || owner.customerId === customerId) return candidate;
    candidate = `${fallbackBase}-${sequence}`;
    sequence += 1;
  }
}
