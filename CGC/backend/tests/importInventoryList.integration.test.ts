import './setupEnv.js';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { prisma } from '../src/db/prisma.js';
import { listInventoryItems } from '../src/modules/products/inventory.service.js';
import { applyInventory, planInventory } from '../src/scripts/importInventoryList.js';
import { Refusal } from '../src/scripts/flagQuotes.js';

/**
 * Loading the inventory list against PostgreSQL and reading it back a page at
 * a time. Names and codes are invented.
 */
const confirmed = process.env.CGC_TEST_CONFIRM_DISPOSABLE === '1';
const loopback = (() => {
  try {
    return ['127.0.0.1', 'localhost', '::1'].includes(new URL(process.env.DATABASE_URL ?? '').hostname);
  } catch {
    return false;
  }
})();

const file = (...rows: string[][]) => {
  const all = [['code', 'description', 'category', 'vendor'], ...rows];
  return { rows: all, rowNumbers: all.map((_, i) => i + 1) };
};
const list = file(
  ['PAV-1', 'Example Paver', 'Pavers', 'PAVE01'],
  ['PAV-2', 'Example Paver', 'Pavers', 'RETIRED01'],
  ['SOIL-1', '', 'Soils', '']
);

describe('inventory list import (PostgreSQL)', { skip: !(confirmed && loopback) }, () => {
  before(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "InventoryItem", "Product", "AuditLog", "SupplierSpruceVendor", "Supplier", "User" RESTART IDENTITY CASCADE'
    );
    const supplier = await prisma.supplier.create({ data: { name: 'Distant Yard', type: 'SUPPLIER', emailDomains: [] } });
    await prisma.supplierSpruceVendor.createMany({
      data: [
        { code: 'PAVE01', supplierId: supplier.id },
        { code: 'RETIRED01', supplierId: supplier.id, active: false },
      ],
    });
  });

  after(() => prisma.$disconnect());

  it('saves nothing for a row in error or a plan that is not the reviewed one', async () => {
    const bad = file(['PAV-1', 'A', '', ''], ['PAV-1', 'B', '', '']);
    await assert.rejects(applyInventory(prisma, bad, 'i.csv', (await planInventory(prisma, bad)).token), Refusal);
    await assert.rejects(applyInventory(prisma, list, 'i.csv', 'stale'), Refusal);
    assert.equal(await prisma.inventoryItem.count(), 0);
  });

  it('saves the reviewed list with one audit row, and leaves products alone', async () => {
    const saved = await applyInventory(prisma, list, 'i.csv', (await planInventory(prisma, list)).token);
    assert.deepEqual(saved, { added: 3, updated: 0 });
    assert.equal(await prisma.auditLog.count({ where: { entityId: 'inventory-list' } }), 1);
    assert.equal(await prisma.product.count(), 0);
    assert.equal((await planInventory(prisma, list)).canApply, false);
  });

  it('updates only what changed and keeps items the file leaves out', async () => {
    const next = file(['SOIL-1', 'Example Soil', 'Soils', '']);
    const before = await prisma.inventoryItem.findUniqueOrThrow({ where: { code: 'SOIL-1' } });
    const saved = await applyInventory(prisma, next, 'i.csv', (await planInventory(prisma, next)).token);
    assert.deepEqual(saved, { added: 0, updated: 1 });
    const item = await prisma.inventoryItem.findUniqueOrThrow({ where: { code: 'SOIL-1' } });
    assert.equal(item.description, 'Example Soil');
    assert.deepEqual(item.createdAt, before.createdAt);
    assert.equal(await prisma.inventoryItem.count(), 3);
  });

  it('lists pages with the supplier a code is mapped to now, and not a retired one', async () => {
    const all = await listInventoryItems({});
    assert.deepEqual(all.data.map((i) => [i.code, i.supplier?.name ?? null]), [
      ['PAV-1', 'Distant Yard'], ['PAV-2', null], ['SOIL-1', null],
    ]);
    const second = await listInventoryItems({ limit: '2', page: '2' });
    assert.deepEqual(second.data.map((i) => i.code), ['SOIL-1']);
    assert.deepEqual(second.pagination, { total: 3, page: 2, limit: 2, totalPages: 2 });
  });

  it('finds items by code, vendor code or supplier name, and those with no vendor', async () => {
    const codes = async (filters: Record<string, unknown>) => (await listInventoryItems(filters)).data.map((i) => i.code);
    assert.deepEqual(await codes({ search: 'pav-2' }), ['PAV-2']);
    assert.deepEqual(await codes({ search: 'retired' }), ['PAV-2']);
    assert.deepEqual(await codes({ search: 'distant' }), ['PAV-1']);
    assert.deepEqual(await codes({ vendor: 'none' }), ['SOIL-1']);
    assert.deepEqual(await codes({ vendor: 'none', search: 'paver' }), []);
  });

  it('gives browser roles no access to the table', async () => {
    const rows = await prisma.$queryRaw<{ rls: boolean; anon: boolean; authenticated: boolean }[]>`
      SELECT c.relrowsecurity AS rls,
             has_table_privilege('anon', c.oid, 'SELECT') AS anon,
             has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated
      FROM pg_class c WHERE c.oid = 'public."InventoryItem"'::regclass`;
    assert.deepEqual(rows, [{ rls: true, anon: false, authenticated: false }]);
  });
});
