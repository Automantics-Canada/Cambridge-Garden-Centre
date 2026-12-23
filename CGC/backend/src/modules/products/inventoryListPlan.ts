/**
 * Plans a Spruce inventory list against the items already stored, without
 * writing anything.
 *
 *   ADD        the item code is new
 *   UPDATE     the code is stored with other details
 *   UNCHANGED  stored exactly so
 *   ERROR      the row cannot be read; nothing is saved while one is
 *
 * Stored items the file leaves out are counted and kept: a partial export must
 * not remove the rest. Pure: the caller loads the stored items and the rows.
 */
import { createHash } from 'node:crypto';
import { normaliseVendorCode } from '../supplier/vendorCode.js';

/** The file's columns. `category` and `vendor` may be left out. */
export const INVENTORY_COLUMNS = ['code', 'description', 'category', 'vendor'] as const;
type InventoryColumn = (typeof INVENTORY_COLUMNS)[number];

export type InventoryAction = 'ADD' | 'UPDATE' | 'UNCHANGED' | 'ERROR';

export interface InventoryRecord {
  code: string;
  description: string;
  category: string | null;
  vendorCode: string | null;
}

export interface PlannedItem extends InventoryRecord {
  /** The row number in the file, header included, as Excel shows it. */
  rowNumber: number;
  action: InventoryAction;
  message: string;
}

export interface InventoryPlan {
  rows: PlannedItem[];
  counts: Record<InventoryAction, number>;
  /** Stored items that are not in the file. They are kept. */
  notInFile: number;
  fileErrors: string[];
  canApply: boolean;
  /** Changes whenever what would be written changes. */
  token: string;
}

const tidy = (value: string) => value.trim().replace(/\s+/g, ' ');

export function planInventoryList(
  table: readonly (readonly string[])[],
  rowNumbers: readonly number[],
  stored: readonly InventoryRecord[]
): InventoryPlan {
  const plan: InventoryPlan = {
    rows: [],
    counts: { ADD: 0, UPDATE: 0, UNCHANGED: 0, ERROR: 0 },
    notInFile: 0,
    fileErrors: [],
    canApply: false,
    token: '',
  };

  const header = (table[0] ?? []).map((cell) => cell.replace(/^\uFEFF/, '').trim().toLowerCase());
  for (const column of ['code', 'description'] as const) {
    if (!header.includes(column)) plan.fileErrors.push(`Missing column: ${column}.`);
  }
  for (const column of INVENTORY_COLUMNS) {
    if (header.filter((cell) => cell === column).length > 1) plan.fileErrors.push(`Column given twice: ${column}.`);
  }
  const unknown = header.filter((cell) => cell && !(INVENTORY_COLUMNS as readonly string[]).includes(cell));
  if (unknown.length > 0) plan.fileErrors.push(`Unknown column: ${unknown.join(', ')}. Use ${INVENTORY_COLUMNS.join(', ')}.`);
  if (plan.fileErrors.length > 0) return plan;

  const byCode = new Map(stored.map((item) => [item.code, item]));
  const hasCategory = header.includes('category');
  const hasVendor = header.includes('vendor');
  const seen = new Map<string, number>();

  for (let i = 1; i < table.length; i++) {
    const cell = (column: InventoryColumn) => {
      const index = header.indexOf(column);
      return index < 0 ? '' : tidy(table[i]![index] ?? '');
    };
    if (INVENTORY_COLUMNS.every((column) => cell(column) === '')) continue;

    const rowNumber = rowNumbers[i] ?? i + 1;
    const code = cell('code').toUpperCase();
    const existing = byCode.get(code);
    const vendorCode = normaliseVendorCode(cell('vendor'));
    const row: PlannedItem = {
      rowNumber,
      code,
      description: cell('description'),
      // A column the file does not have says nothing, so it clears nothing.
      category: hasCategory ? cell('category') || null : existing?.category ?? null,
      vendorCode: hasVendor ? vendorCode : existing?.vendorCode ?? null,
      action: 'ERROR',
      message: '',
    };
    plan.rows.push(row);

    if (!code) {
      row.message = 'The code is missing.';
      continue;
    }
    const first = seen.get(code);
    if (first !== undefined) {
      row.message = `Same code as row ${first}.`;
      continue;
    }
    seen.set(code, rowNumber);
    if (cell('vendor') && !vendorCode) {
      row.message = `"${cell('vendor')}" is not a vendor code this app can store.`;
      continue;
    }

    if (!existing) {
      row.action = 'ADD';
      continue;
    }
    const changes = (['description', 'category', 'vendorCode'] as const)
      .filter((field) => existing[field] !== row[field])
      .map((field) => `${field} "${existing[field] ?? ''}" becomes "${row[field] ?? ''}"`);
    row.action = changes.length > 0 ? 'UPDATE' : 'UNCHANGED';
    row.message = changes.join('; ');
  }

  if (plan.rows.length === 0) plan.fileErrors.push('The file has no items.');
  for (const row of plan.rows) plan.counts[row.action]++;
  plan.notInFile = stored.filter((item) => !seen.has(item.code)).length;
  plan.canApply = plan.fileErrors.length === 0 && plan.counts.ERROR === 0 && plan.counts.ADD + plan.counts.UPDATE > 0;
  plan.token = createHash('sha256')
    .update(JSON.stringify(plan.rows.map((r) => [r.code, r.description, r.category, r.vendorCode, r.action, r.message])))
    .digest('hex')
    .slice(0, 16);
  return plan;
}
