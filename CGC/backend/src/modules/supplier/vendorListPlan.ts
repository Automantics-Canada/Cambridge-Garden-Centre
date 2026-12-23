/**
 * Plans a list of Spruce vendor codes against the suppliers and mappings
 * already stored, without writing anything.
 *
 *   MAP        the code will point at an existing supplier
 *   CREATE     the supplier does not exist, the row says to add it, then map
 *   UNCHANGED  the code already points at that supplier
 *   ERROR      a person has to decide something first, and what
 *
 * A code decides whose invoice an order line is checked against, so nothing is
 * guessed: a name that only looks like a stored supplier is reported with the
 * near names, never used. The import saves nothing while any row is in error.
 *
 * Pure: the caller loads the stored facts and the file's rows.
 */
import { createHash } from 'node:crypto';
import { compareTwoStrings } from 'string-similarity';
import { normaliseVendorCode } from './vendorCode.js';

/** The file's columns. `type` and `create` may be left out. */
export const VENDOR_LIST_COLUMNS = ['code', 'supplier', 'type', 'create'] as const;
type VendorListColumn = (typeof VENDOR_LIST_COLUMNS)[number];

export type VendorSupplierType = 'SUPPLIER' | 'TRUCKING_COMPANY';
export type VendorListAction = 'MAP' | 'CREATE' | 'UNCHANGED' | 'ERROR';

export interface StoredSupplier {
  id: string;
  name: string;
  active: boolean;
}

export interface StoredVendorCode {
  code: string;
  supplierId: string;
  active: boolean;
}

export interface VendorListFacts {
  suppliers: readonly StoredSupplier[];
  codes: readonly StoredVendorCode[];
  /** Imported order lines with no supplier, by upper-case vendor code. */
  unlinkedLines: ReadonlyMap<string, number>;
}

export interface PlannedVendor {
  /** The row number in the file, header included, as Excel shows it. */
  rowNumber: number;
  code: string;
  supplierName: string;
  type: VendorSupplierType;
  action: VendorListAction;
  /** Null until created, or when in error. */
  supplierId: string | null;
  /** Order lines already imported that saving would give this supplier. */
  linesToLink: number;
  message: string;
}

export interface VendorListPlan {
  rows: PlannedVendor[];
  counts: Record<VendorListAction, number>;
  fileErrors: string[];
  canApply: boolean;
  /** Changes whenever what would be written changes. */
  token: string;
}

const nameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** The name without the words that vary between a supplier's own papers. */
function looseKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(incorporated|inc|limited|ltd|corporation|corp|company|co|the)\b/g, ' ')
    .replace(/\s+/g, '');
}

/** Stored suppliers a person might mean by this name, best first. */
export function similarSuppliers(name: string, suppliers: readonly StoredSupplier[]): StoredSupplier[] {
  const wanted = looseKey(name);
  if (!wanted) return [];
  return suppliers
    .map((supplier) => {
      const key = looseKey(supplier.name);
      const contained = Math.min(key.length, wanted.length) >= 4 && (key.includes(wanted) || wanted.includes(key));
      return { supplier, score: contained ? 1 : compareTwoStrings(key, wanted) };
    })
    .filter((entry) => entry.score >= 0.6)
    .sort((a, b) => b.score - a.score || a.supplier.name.localeCompare(b.supplier.name))
    .slice(0, 3)
    .map((entry) => entry.supplier);
}

function readType(raw: string): VendorSupplierType | null {
  const key = raw.toUpperCase().replace(/[^A-Z]/g, '');
  if (key === '' || key === 'SUPPLIER') return 'SUPPLIER';
  if (key === 'TRUCKING' || key === 'TRUCKINGCOMPANY') return 'TRUCKING_COMPANY';
  return null;
}

function readCreate(raw: string): boolean | null {
  const key = raw.toLowerCase();
  if (key === '' || key === 'no') return false;
  return key === 'yes' ? true : null;
}

export function planVendorList(
  table: readonly (readonly string[])[],
  rowNumbers: readonly number[],
  facts: VendorListFacts
): VendorListPlan {
  const plan: VendorListPlan = {
    rows: [],
    counts: { MAP: 0, CREATE: 0, UNCHANGED: 0, ERROR: 0 },
    fileErrors: [],
    canApply: false,
    token: '',
  };

  const header = (table[0] ?? []).map((cell) => cell.replace(/^\uFEFF/, '').trim().toLowerCase());
  for (const column of ['code', 'supplier'] as const) {
    if (!header.includes(column)) plan.fileErrors.push(`Missing column: ${column}.`);
  }
  for (const column of VENDOR_LIST_COLUMNS) {
    if (header.filter((cell) => cell === column).length > 1) plan.fileErrors.push(`Column given twice: ${column}.`);
  }
  const unknown = header.filter((cell) => cell && !(VENDOR_LIST_COLUMNS as readonly string[]).includes(cell));
  if (unknown.length > 0) plan.fileErrors.push(`Unknown column: ${unknown.join(', ')}. Use ${VENDOR_LIST_COLUMNS.join(', ')}.`);
  if (plan.fileErrors.length > 0) return plan;

  const byName = new Map<string, StoredSupplier[]>();
  for (const supplier of facts.suppliers) {
    const key = nameKey(supplier.name);
    byName.set(key, [...(byName.get(key) ?? []), supplier]);
  }
  const byId = new Map(facts.suppliers.map((supplier) => [supplier.id, supplier]));
  const stored = new Map(facts.codes.map((entry) => [entry.code, entry]));
  const seen = new Map<string, number>();
  /** Suppliers this file adds, by name: a later row may map to one. */
  const adding = new Map<string, { rowNumber: number; name: string; type: VendorSupplierType }>();

  for (let i = 1; i < table.length; i++) {
    const cell = (column: VendorListColumn) => {
      const index = header.indexOf(column);
      return index < 0 ? '' : (table[i]![index] ?? '').trim();
    };
    if (VENDOR_LIST_COLUMNS.every((column) => cell(column) === '')) continue;

    const rowNumber = rowNumbers[i] ?? i + 1;
    const supplierName = cell('supplier').replace(/\s+/g, ' ');
    const code = normaliseVendorCode(cell('code'));
    const type = readType(cell('type'));
    const create = readCreate(cell('create'));

    const row: PlannedVendor = {
      rowNumber,
      code: code ?? cell('code'),
      supplierName,
      type: type ?? 'SUPPLIER',
      action: 'ERROR',
      supplierId: null,
      linesToLink: 0,
      message: '',
    };
    plan.rows.push(row);

    if (!code) {
      row.message = cell('code') ? `"${cell('code')}" is not a vendor code this app can store.` : 'The code is missing.';
      continue;
    }
    const first = seen.get(code);
    if (first !== undefined) {
      row.message = `Same code as row ${first}.`;
      continue;
    }
    seen.set(code, rowNumber);
    if (!supplierName) {
      row.message = 'The supplier is missing.';
      continue;
    }
    if (type === null) {
      row.message = `Type "${cell('type')}" is not SUPPLIER or TRUCKING_COMPANY.`;
      continue;
    }
    if (create === null) {
      row.message = `Create "${cell('create')}" is not yes or no.`;
      continue;
    }

    const existing = stored.get(code);
    if (existing && !existing.active) {
      row.message =
        `This code was retired from ${byId.get(existing.supplierId)?.name ?? 'a supplier'}. ` +
        'If it is in use again, add it on the Supplier page.';
      continue;
    }

    const lines = facts.unlinkedLines.get(code) ?? 0;
    const linking = lines > 0 ? ` ${lines} imported order line(s) get this supplier.` : '';
    const matches = byName.get(nameKey(supplierName)) ?? [];
    const usable = matches.filter((supplier) => supplier.active);

    if (usable.length > 1) {
      row.message = `${usable.length} active suppliers are named "${supplierName}". Rename or deactivate one first.`;
      continue;
    }
    const supplier = usable[0];

    if (existing) {
      if (supplier && existing.supplierId === supplier.id) {
        row.action = 'UNCHANGED';
        row.supplierId = supplier.id;
        row.supplierName = supplier.name;
        row.message = 'Already mapped.';
      } else {
        row.message = `Already belongs to ${byId.get(existing.supplierId)?.name ?? 'another supplier'}. Remove it there first.`;
      }
      continue;
    }

    if (supplier) {
      row.action = 'MAP';
      row.supplierId = supplier.id;
      row.supplierName = supplier.name;
      row.linesToLink = lines;
      row.message = `Maps to ${supplier.name}.${linking}`;
      continue;
    }

    if (matches.length > 0) {
      row.message = `${matches[0]!.name} is inactive. Activate it first.`;
      continue;
    }

    const added = adding.get(nameKey(supplierName));
    if (added) {
      if (create && added.type !== type) {
        row.message = `Row ${added.rowNumber} adds ${added.name} with a different type.`;
        continue;
      }
      row.action = 'MAP';
      row.supplierName = added.name;
      row.type = added.type;
      row.linesToLink = lines;
      row.message = `Maps to ${added.name}, added by row ${added.rowNumber}.${linking}`;
      continue;
    }

    const near = similarSuppliers(supplierName, facts.suppliers);
    const nearText = near.map((entry) => `"${entry.name}"${entry.active ? '' : ' (inactive)'}`).join(', ');
    if (!create) {
      row.message = near.length > 0
        ? `No supplier has this exact name. Did you mean ${nearText}? Write the stored name in the file.`
        : 'No supplier has this name. Write the stored name, or put yes under create to add it.';
      continue;
    }
    if (near.length > 0) {
      row.message = `Not added: it looks like ${nearText}. Write that name, or add this supplier on the Supplier page if it is a different one.`;
      continue;
    }

    adding.set(nameKey(supplierName), { rowNumber, name: supplierName, type });
    row.action = 'CREATE';
    row.linesToLink = lines;
    row.message = `Adds ${supplierName} as a ${type === 'SUPPLIER' ? 'supplier' : 'trucking company'}, then maps the code.${linking}`;
  }

  if (plan.rows.length === 0) plan.fileErrors.push('The file has no vendors.');
  for (const row of plan.rows) plan.counts[row.action]++;
  plan.canApply = plan.fileErrors.length === 0 && plan.counts.ERROR === 0 && plan.counts.MAP + plan.counts.CREATE > 0;
  plan.token = createHash('sha256')
    .update(JSON.stringify(plan.rows.map((r) => [r.rowNumber, r.code, r.supplierName, r.type, r.action, r.supplierId, r.linesToLink])))
    .digest('hex')
    .slice(0, 16);
  return plan;
}
