import './setupEnv.js';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { prisma } from '../src/db/prisma.js';
import { applyVendorList, planFromDatabase, type VendorListFile } from '../src/scripts/importVendorList.js';
import { Refusal } from '../src/scripts/flagQuotes.js';

/**
 * Loading a vendor list against PostgreSQL: all rows or none, the lines
 * already imported linked, and an audit row for each code. Names, codes and
 * POs are invented.
 */
const confirmed = process.env.CGC_TEST_CONFIRM_DISPOSABLE === '1';
const loopback = (() => {
  try {
    return ['127.0.0.1', 'localhost', '::1'].includes(new URL(process.env.DATABASE_URL ?? '').hostname);
  } catch {
    return false;
  }
})();

const file = (...rows: string[][]): VendorListFile => {
  const all = [['code', 'supplier', 'type', 'create'], ...rows];
  return { rows: all, rowNumbers: all.map((_, i) => i + 1) };
};

describe('vendor list import (PostgreSQL)', { skip: !(confirmed && loopback) }, () => {
  let paversId: string;
  let otherId: string;

  before(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "AuditLog", "MatchResult", "SupplierSpruceVendor", "Order", "Supplier", "User" RESTART IDENTITY CASCADE'
    );
    paversId = (await prisma.supplier.create({ data: { name: 'Example Pavers', type: 'SUPPLIER', emailDomains: [] } })).id;
    otherId = (await prisma.supplier.create({ data: { name: 'Other Yard', type: 'SUPPLIER', emailDomains: [] } })).id;
    const line = (n: number, vendorCode: string, supplierId: string | null = null) =>
      prisma.order.create({
        data: {
          spruceOrderId: `9901-0001-L${n}`, customerName: 'A Customer', product: 'Synthetic Paver 60mm',
          quantity: 10, unit: 'SQFT', orderDate: new Date('2026-10-28'), poNumber: `9901-10000${n}`, vendorCode, supplierId,
        },
      });
    await line(1, 'PAVE01');
    await line(2, 'pave01');
    await line(3, 'PAVE01', otherId);
    await line(4, 'GRAV02');
  });

  after(() => prisma.$disconnect());

  const list = file(
    ['PAVE01', 'Example Pavers'],
    ['GRAV01', 'Distant Gravel', '', 'yes'],
    ['GRAV02', 'Distant Gravel']
  );

  it('previews the lines it would link and writes nothing', async () => {
    const plan = await planFromDatabase(prisma, list);
    assert.deepEqual(plan.rows.map((r) => [r.action, r.linesToLink]), [['MAP', 2], ['CREATE', 0], ['MAP', 1]]);
    assert.equal(await prisma.supplierSpruceVendor.count(), 0);
    assert.equal(await prisma.supplier.count(), 2);
  });

  it('saves nothing when a row is in error, or the plan is not the reviewed one', async () => {
    const bad = file(['GRAV01', 'Distant Gravel', '', 'yes'], ['PAVE01', 'Nobody Knows']);
    await assert.rejects(applyVendorList(prisma, bad, 'v.csv', null), Refusal);
    await assert.rejects(applyVendorList(prisma, list, 'v.csv', 'stale'), Refusal);
    assert.equal(await prisma.supplierSpruceVendor.count(), 0);
    assert.equal(await prisma.supplier.count(), 2);
  });

  it('saves the reviewed plan, links the lines and audits each code', async () => {
    const plan = await planFromDatabase(prisma, list);
    const saved = await applyVendorList(prisma, list, 'v.csv', plan.token);
    assert.deepEqual([saved.created, saved.mapped, saved.linkedLines], [1, 3, 3]);
    assert.deepEqual([...saved.poNumbers].sort(), ['9901-100001', '9901-100002', '9901-100004']);

    const gravel = await prisma.supplier.findFirstOrThrow({ where: { name: 'Distant Gravel' } });
    const orders = await prisma.order.findMany({ orderBy: { spruceOrderId: 'asc' } });
    assert.deepEqual(orders.map((o) => o.supplierId), [paversId, paversId, otherId, gravel.id], 'a line already linked keeps its supplier');

    const audit = await prisma.auditLog.findMany();
    assert.deepEqual(audit.map((a) => a.actionType), Array(3).fill('SPRUCE_VENDOR_MAPPED'));
    assert.ok(audit.every((a) => (a.details as { source?: string }).source === 'vendor-list'));
  });

  it('has nothing to do the second time', async () => {
    const plan = await planFromDatabase(prisma, list);
    assert.deepEqual([plan.counts.UNCHANGED, plan.counts.ERROR, plan.canApply], [3, 0, false]);
  });
});
