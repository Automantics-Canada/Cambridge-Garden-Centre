/**
 * Loads the client's Spruce inventory list from a .csv or .xlsx file, for the
 * Inventory list on the Products page.
 *
 * Usage (from CGC/backend, run by a person):
 *
 *   DATABASE_URL=... npm run inventory:import -- items.csv
 *       Dry run. Prints the database host and name, what would change, and a
 *       plan code. Changes nothing.
 *
 *   DATABASE_URL=... npm run inventory:import -- items.csv --apply [--confirm-host=<host> --plan=<code>]
 *       Writes. Away from a loopback database, both the exact host and the
 *       plan code of a reviewed dry run are required, as in importVendorList.
 *
 * Columns: code, description, and optionally category and vendor (the Spruce
 * vendor code). All rows are saved or none. Stored items the file leaves out
 * are kept. Loading the list changes no order, rate, supplier or match.
 *
 * DATABASE_URL must be set in the environment, never read from a .env file.
 */
import { basename, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import type { Prisma, PrismaClient } from '@prisma/client';

import { SpreadsheetError } from '../lib/spreadsheet.js';
import { planInventoryList, type InventoryPlan } from '../modules/products/inventoryListPlan.js';
import { describeTarget, Refusal } from './flagQuotes.js';
import { assertMayWrite, parseOptions, readVendorList, type VendorListFile } from './importVendorList.js';

const USAGE =
  'Usage: DATABASE_URL=... npm run inventory:import -- <file.csv|file.xlsx> [--apply] [--confirm-host=<host>] [--plan=<code>]\n' +
  '       --apply writes only to a loopback database, or to the host --confirm-host names exactly\n' +
  '       and then only the plan a dry run printed.';

/** Plans the file against what is stored now. Writes nothing. */
export async function planInventory(db: Prisma.TransactionClient, file: VendorListFile): Promise<InventoryPlan> {
  const stored = await db.inventoryItem.findMany({
    select: { code: true, description: true, category: true, vendorCode: true },
  });
  return planInventoryList(file.rows, file.rowNumbers, stored);
}

/** Saves the plan in one transaction, planning it again first. */
export async function applyInventory(
  prisma: PrismaClient,
  file: VendorListFile,
  fileName: string,
  expected: string
): Promise<{ added: number; updated: number }> {
  return prisma.$transaction(
    async (tx) => {
      const plan = await planInventory(tx, file);
      if (plan.token !== expected) {
        throw new Refusal('Nothing was saved: the file or the stored items changed since that dry run. Run it again and review it.');
      }
      if (!plan.canApply) throw new Refusal('Nothing was saved: a row is in error, or there is nothing to do.');

      const rows = plan.rows.filter((row) => row.action === 'ADD' || row.action === 'UPDATE');
      // One statement, so a few thousand items do not take as many round trips.
      await tx.$executeRaw`
        INSERT INTO "InventoryItem" ("code", "description", "category", "vendorCode")
        SELECT * FROM unnest(
          ${rows.map((row) => row.code)}::text[],
          ${rows.map((row) => row.description)}::text[],
          ${rows.map((row) => row.category)}::text[],
          ${rows.map((row) => row.vendorCode)}::text[]
        )
        ON CONFLICT ("code") DO UPDATE SET
          "description" = EXCLUDED."description",
          "category" = EXCLUDED."category",
          "vendorCode" = EXCLUDED."vendorCode",
          "updatedAt" = CURRENT_TIMESTAMP`;

      const result = { added: plan.counts.ADD, updated: plan.counts.UPDATE };
      await tx.auditLog.create({
        data: {
          entityType: 'SYSTEM',
          entityId: 'inventory-list',
          actionType: 'SYSTEM_CONFIG_CHANGE',
          details: { source: 'inventory-list', fileName, ...result },
        },
      });
      return result;
    },
    { maxWait: 10_000, timeout: 60_000 }
  );
}

export function describeInventoryPlan(plan: InventoryPlan): string {
  const lines = plan.fileErrors.map((message) => `  ${message}`);
  // New items are only counted: a first load would print thousands of lines.
  for (const action of ['ERROR', 'UPDATE'] as const) {
    const rows = plan.rows.filter((row) => row.action === action);
    if (rows.length === 0) continue;
    lines.push(`\n${action}: ${rows.length}`);
    for (const row of rows) lines.push(`  row ${row.rowNumber}  ${row.code}  ${row.message}`);
  }
  const items = plan.rows.filter((row) => row.action !== 'ERROR');
  lines.push(
    `\nTo add: ${plan.counts.ADD}. To update: ${plan.counts.UPDATE}. Unchanged: ${plan.counts.UNCHANGED}. In error: ${plan.counts.ERROR}.`,
    `Items with no vendor: ${items.filter((row) => !row.vendorCode).length}. With no description: ${items.filter((row) => !row.description).length}.`,
    `Stored items not in this file, which are kept: ${plan.notInFile}.`
  );
  return lines.join('\n');
}

async function main(): Promise<number> {
  const options = parseOptions(process.argv.slice(2), USAGE);
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  if (!options.file) throw new Refusal(`Name the file to read.\n${USAGE}`);

  // Read before Prisma is loaded, which may read a .env file into the environment.
  const rawUrl = process.env.DATABASE_URL;
  const target = describeTarget(rawUrl);
  console.log(`Database: host=${target.host} port=${target.port} database=${target.database}`);
  console.log(`Mode: ${options.apply ? 'APPLY' : 'DRY RUN (nothing is changed; pass --apply to write)'}`);
  if (options.apply) assertMayWrite(target.host, options.confirmHost, options.plan);

  const file = await readVendorList(options.file);
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient({ datasourceUrl: rawUrl!, log: [] });
  try {
    const plan = await planInventory(prisma, file);
    console.log(describeInventoryPlan(plan));
    console.log(`\nPlan code: ${plan.token || 'none'}`);
    if (options.apply) {
      const saved = await applyInventory(prisma, file, basename(options.file), options.plan ?? plan.token);
      console.log(`\nSaved: ${saved.added} item(s) added, ${saved.updated} updated.`);
      return 0;
    }
    const failed = plan.fileErrors.length > 0 || plan.counts.ERROR > 0;
    console.log(
      failed
        ? 'Dry run. Nothing was changed, and nothing can be saved until every error is fixed.'
        : plan.canApply
          ? 'Dry run. Nothing was changed.'
          : 'Dry run. Every item is already stored; there is nothing to save.'
    );
    return failed ? 1 : 0;
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      if (error instanceof Refusal || error instanceof SpreadsheetError) {
        console.error(error.message);
        process.exit(2);
      }
      // Prisma's messages name the host and user at most, never the password.
      console.error(`Failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  );
}
