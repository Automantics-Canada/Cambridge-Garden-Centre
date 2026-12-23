import type { Prisma } from '@prisma/client';
import { prisma } from '../../db/prisma.js';

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/**
 * The client's Spruce inventory list, a page at a time, with the supplier each
 * vendor code is mapped to now. `vendor=none` keeps the items with no vendor.
 */
export async function listInventoryItems(filters: Record<string, unknown>) {
  const take = Math.min(Math.max(parseInt(text(filters.limit), 10) || 50, 1), 100);
  const page = Math.min(Math.max(parseInt(text(filters.page), 10) || 1, 1), 100_000);
  const search = text(filters.search);

  const where: Prisma.InventoryItemWhereInput = {};
  if (filters.vendor === 'none') where.vendorCode = null;
  if (search) {
    const contains = { contains: search, mode: 'insensitive' as const };
    const named = await prisma.supplierSpruceVendor.findMany({
      where: { active: true, supplier: { name: contains } },
      select: { code: true },
    });
    where.OR = [
      { code: contains },
      { description: contains },
      { category: contains },
      { vendorCode: contains },
      { vendorCode: { in: named.map((entry) => entry.code) } },
    ];
  }

  const [items, total] = await Promise.all([
    prisma.inventoryItem.findMany({
      where,
      select: { code: true, description: true, category: true, vendorCode: true },
      orderBy: { code: 'asc' },
      take,
      skip: (page - 1) * take,
    }),
    prisma.inventoryItem.count({ where }),
  ]);

  const codes = [...new Set(items.flatMap((item) => (item.vendorCode ? [item.vendorCode] : [])))];
  const mapped = await prisma.supplierSpruceVendor.findMany({
    where: { code: { in: codes }, active: true },
    select: { code: true, supplier: { select: { id: true, name: true } } },
  });
  const supplierByCode = new Map(mapped.map((entry) => [entry.code, entry.supplier]));

  return {
    data: items.map((item) => ({ ...item, supplier: (item.vendorCode && supplierByCode.get(item.vendorCode)) || null })),
    pagination: { total, page, limit: take, totalPages: Math.max(1, Math.ceil(total / take)) },
  };
}
