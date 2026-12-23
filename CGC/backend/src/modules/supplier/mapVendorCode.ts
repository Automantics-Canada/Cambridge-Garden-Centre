/**
 * Maps one Spruce vendor code to a supplier inside the caller's transaction.
 *
 * Shared by the Supplier page, which maps one code at a time, and the vendor
 * list import, which maps many or none. The caller re-matches the POs in
 * `poNumbers` once its transaction has committed.
 */
import { AuditActionType, AuditEntityType, type Prisma } from '@prisma/client';

export interface MapVendorCodeInput {
  supplierId: string;
  /** Already normalised; see normaliseVendorCode. */
  code: string;
  /** Null when a script did it rather than a signed-in person. */
  userId: string | null;
  /** Extra facts for the audit row, such as the file a code came from. */
  auditDetails?: Record<string, string | number | boolean>;
}

function failure(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

export async function mapVendorCode(tx: Prisma.TransactionClient, input: MapVendorCodeInput) {
  const { supplierId, code, userId, auditDetails } = input;

  const supplier = await tx.supplier.findUnique({ where: { id: supplierId }, select: { id: true, name: true, active: true } });
  if (!supplier) throw failure(404, 'Supplier not found');
  if (!supplier.active) throw failure(409, `${supplier.name} is inactive. Activate it first.`);

  const existing = await tx.supplierSpruceVendor.findUnique({
    where: { code },
    include: { supplier: { select: { name: true } } },
  });
  if (existing?.active && existing.supplierId !== supplierId) {
    throw failure(409, `${code} already belongs to ${existing.supplier.name}. Remove it there first.`);
  }
  if (existing?.active && existing.supplierId === supplierId) {
    return { mapping: existing, linkedLines: 0, poNumbers: [] as string[], changed: false };
  }

  const mapping = await tx.supplierSpruceVendor.upsert({
    where: { code },
    update: { supplierId, active: true },
    create: { code, supplierId },
  });

  const unlinked = await tx.order.findMany({
    where: { supplierId: null, vendorCode: { equals: code, mode: 'insensitive' } },
    select: { id: true, poNumber: true },
  });
  if (unlinked.length > 0) {
    await tx.order.updateMany({
      where: { id: { in: unlinked.map((line) => line.id) }, supplierId: null },
      data: { supplierId },
    });
  }

  await tx.auditLog.create({
    data: {
      entityType: AuditEntityType.SUPPLIER,
      entityId: supplierId,
      actionType: AuditActionType.SPRUCE_VENDOR_MAPPED,
      performedById: userId,
      details: {
        ...auditDetails,
        code,
        ...(existing ? { previousSupplierId: existing.supplierId, wasRetired: !existing.active } : {}),
        linkedLines: unlinked.length,
      } as Prisma.InputJsonValue,
    },
  });

  return {
    mapping,
    linkedLines: unlinked.length,
    poNumbers: unlinked.flatMap((line) => (line.poNumber ? [line.poNumber] : [])),
    changed: true,
  };
}
