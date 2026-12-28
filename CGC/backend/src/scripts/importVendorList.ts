/**
 * Loads many Spruce vendor codes at once, from a .csv or .xlsx file.
 *
 * The Supplier page maps one code at a time. This is for a whole vendor list,
 * such as the one a client exports from Spruce when they start.
 *
 * Usage (from CGC/backend, run by a person):
 *
 *   DATABASE_URL=... npm run vendors:import -- vendors.csv
 *       Dry run. Prints the database host and name, what each row would do,
 *       and a plan code. Changes nothing.
 *
 *   DATABASE_URL=... npm run vendors:import -- vendors.csv --apply
 *       Writes, but only to a loopback database (127.0.0.1, localhost, ::1).
 *
 *   DATABASE_URL=... npm run vendors:import -- vendors.csv --apply --confirm-host=<host> --plan=<code>
 *       Writes to any other database, when <host> equals the host in
 *       DATABASE_URL exactly and <code> is the plan code of a dry run that a
 *       person reviewed. If anything changed since, the code differs and
 *       nothing is written.
 *
 * Columns: code, supplier, and optionally type (SUPPLIER or TRUCKING_COMPANY)
 * and create (yes adds a supplier that does not exist). `supplier` is the name
 * as stored in the app. Include only vendors whose orders the app handles: a
 * Spruce list also holds banks, staff and repair shops.
 *
 * All rows are saved or none. Order lines already imported with a code and no
 * supplier are linked, and their POs are matched again. A mapping is undone by
 * removing the code on the Supplier page; lines already linked keep their
 * supplier.
 *
 * DATABASE_URL must be set in the environment: the database is never read
 * from a .env file, so the script cannot pick up one nobody named.
 */
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import type { Prisma, PrismaClient } from '@prisma/client';

import { firstSheetWithRows, readSpreadsheet, SpreadsheetError } from '../lib/spreadsheet.js';
import { mapVendorCode } from '../modules/supplier/mapVendorCode.js';
import { planVendorList, type VendorListPlan } from '../modules/supplier/vendorListPlan.js';
import { describeTarget, Refusal } from './flagQuotes.js';

const LOOPBACK = ['127.0.0.1', 'localhost', '::1', '[::1]'];

const USAGE =
  'Usage: DATABASE_URL=... npm run vendors:import -- <file.csv|file.xlsx> [--apply] [--confirm-host=<host>] [--plan=<code>]\n' +
  '       --apply writes only to a loopback database, or to the host --confirm-host names exactly\n' +
  '       and then only the plan a dry run printed.';

export interface Options {
  file: string | null;
  apply: boolean;
  confirmHost: string | null;
  plan: string | null;
  help: boolean;
}

export function parseOptions(argv: string[], usage: string = USAGE): Options {
  const options: Options = { file: null, apply: false, confirmHost: null, plan: null, help: false };
  for (const arg of argv) {
    if (arg === '--apply') options.apply = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg.startsWith('--confirm-host=')) options.confirmHost = arg.slice('--confirm-host='.length).trim() || null;
    else if (arg.startsWith('--plan=')) options.plan = arg.slice('--plan='.length).trim() || null;
    else if (!arg.startsWith('-') && options.file === null) options.file = arg;
    else throw new Refusal(`Unknown argument: ${arg}\n${usage}`);
  }
  return options;
}

/** Throws unless a write to `host` names it and a reviewed dry run. */
export function assertMayWrite(host: string, confirmHost: string | null, plan: string | null): void {
  if (LOOPBACK.includes(host)) return;
  if (confirmHost !== host) {
    throw new Refusal(`Refusing --apply: ${host} is not a loopback database, so --confirm-host must equal it exactly.`);
  }
  if (!plan) {
    throw new Refusal(`Refusing --apply: ${host} is not a loopback database, so --plan must be the code a reviewed dry run printed.`);
  }
}

export interface VendorListFile {
  rows: string[][];
  rowNumbers: number[];
}

export async function readVendorList(path: string): Promise<VendorListFile> {
  const sheet = firstSheetWithRows(await readSpreadsheet(await readFile(path), { filename: basename(path) }));
  if (!sheet) throw new Refusal('The file has no rows.');
  // A cut cell could be a cut name or code.
  if (sheet.truncated) throw new Refusal('Some rows, columns or cells are too long to read in full.');
  return { rows: sheet.rows, rowNumbers: sheet.rowNumbers };
}

/** Plans the file against what is stored now. Writes nothing. */
export async function planFromDatabase(db: Prisma.TransactionClient, file: VendorListFile): Promise<VendorListPlan> {
  const suppliers = await db.supplier.findMany({ select: { id: true, name: true, active: true } });
  const codes = await db.supplierSpruceVendor.findMany({ select: { code: true, supplierId: true, active: true } });
  const lines = await db.order.groupBy({
    by: ['vendorCode'],
    where: { supplierId: null, vendorCode: { not: null } },
    _count: { _all: true },
  });
  const unlinkedLines = new Map<string, number>();
  for (const line of lines) {
    const code = line.vendorCode!.toUpperCase();
    unlinkedLines.set(code, (unlinkedLines.get(code) ?? 0) + line._count._all);
  }
  return planVendorList(file.rows, file.rowNumbers, { suppliers, codes, unlinkedLines });
}

/**
 * Saves the plan in one transaction, planning it again first: with `expected`
 * given, a plan that is no longer that one is refused.
 */
export async function applyVendorList(
  prisma: PrismaClient,
  file: VendorListFile,
  fileName: string,
  expected: string | null
): Promise<{ created: number; mapped: number; linkedLines: number; poNumbers: string[] }> {
  return prisma.$transaction(
    async (tx) => {
      const plan = await planFromDatabase(tx, file);
      if (expected && plan.token !== expected) {
        throw new Refusal('Nothing was saved: the file or the stored suppliers changed since that dry run. Run it again and review it.');
      }
      if (!plan.canApply) throw new Refusal('Nothing was saved: a row is in error, or there is nothing to do.');

      const created = new Map<string, string>();
      const result = { created: 0, mapped: 0, linkedLines: 0, poNumbers: [] as string[] };
      for (const row of plan.rows) {
        if (row.action !== 'MAP' && row.action !== 'CREATE') continue;
        const key = row.supplierName.toLowerCase();
        if (row.action === 'CREATE') {
          const supplier = await tx.supplier.create({
            data: { name: row.supplierName, type: row.type, emailDomains: [], keywords: [] },
            select: { id: true },
          });
          created.set(key, supplier.id);
          result.created++;
        }
        const supplierId = row.supplierId ?? created.get(key);
        if (!supplierId) throw new Error(`Row ${row.rowNumber} has no supplier to map to.`);
        const outcome = await mapVendorCode(tx, {
          supplierId,
          code: row.code,
          userId: null,
          auditDetails: {
            source: 'vendor-list',
            fileName,
            rowNumber: row.rowNumber,
            ...(row.action === 'CREATE' ? { supplierCreated: true } : {}),
          },
        });
        result.mapped++;
        result.linkedLines += outcome.linkedLines;
        result.poNumbers.push(...outcome.poNumbers);
      }
      return result;
    },
    { maxWait: 10_000, timeout: 60_000 }
  );
}

export function describePlan(plan: VendorListPlan): string {
  const lines = plan.fileErrors.map((message) => `  ${message}`);
  for (const action of ['ERROR', 'CREATE', 'MAP', 'UNCHANGED'] as const) {
    const rows = plan.rows.filter((row) => row.action === action);
    if (rows.length === 0) continue;
    lines.push(`\n${action}: ${rows.length}`);
    for (const row of rows) {
      lines.push(`  row ${row.rowNumber}  ${row.code}  ${action === 'ERROR' ? `"${row.supplierName}"  ` : ''}${row.message}`);
    }
  }
  return lines.join('\n');
}

async function main(): Promise<number> {
  const options = parseOptions(process.argv.slice(2));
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

  // The matching module needs the server's whole configuration. Loaded before
  // anything is written, so a missing setting stops the run instead of leaving
  // saved codes whose POs were never matched again.
  process.env.NODE_ENV ||= 'production';
  const matching = options.apply ? await import('../modules/matching/matching.service.js') : null;

  const { PrismaClient } = await import('@prisma/client');
  // describeTarget has refused an unset URL, so rawUrl is a string here.
  const prisma = new PrismaClient({ datasourceUrl: rawUrl!, log: [] });
  try {
    const plan = await planFromDatabase(prisma, file);
    console.log(describePlan(plan));
    console.log(`\nPlan code: ${plan.token || 'none'}`);

    if (!matching) {
      const failed = plan.fileErrors.length > 0 || plan.counts.ERROR > 0;
      console.log(
        failed
          ? 'Dry run. Nothing was changed, and nothing can be saved until every error is fixed.'
          : plan.canApply
            ? 'Dry run. Nothing was changed.'
            : 'Dry run. Every code is already mapped; there is nothing to save.'
      );
      return failed ? 1 : 0;
    }

    const saved = await applyVendorList(prisma, file, basename(options.file), options.plan ?? plan.token);
    console.log(`\nSaved: ${saved.mapped} code(s) mapped, ${saved.created} supplier(s) added, ${saved.linkedLines} order line(s) linked.`);
    const poNumbers = [...new Set(saved.poNumbers)];
    if (poNumbers.length > 0) {
      try {
        const counts = { tickets: 0, invoiceLines: 0 };
        // One call looks at a limited number of POs and ignores the rest.
        for (let i = 0; i < poNumbers.length; i += matching.RECOMPUTE_PO_LIMIT) {
          const part = await matching.recomputeForPoNumbers(poNumbers.slice(i, i + matching.RECOMPUTE_PO_LIMIT));
          counts.tickets += part.tickets;
          counts.invoiceLines += part.invoiceLines;
        }
        console.log(`Matched again: ${counts.tickets} ticket(s) and ${counts.invoiceLines} invoice line(s) on ${poNumbers.length} PO(s).`);
      } catch (error) {
        console.error(`The codes are saved, but matching ${poNumbers.length} PO(s) again failed: ${error instanceof Error ? error.message : String(error)}`);
        return 1;
      }
    }
    return 0;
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
