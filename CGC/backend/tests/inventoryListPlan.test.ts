import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { planInventoryList, type InventoryRecord } from '../src/modules/products/inventoryListPlan.js';

/** Codes and names are invented. */
const plan = (rows: string[][], stored: InventoryRecord[] = [], header = ['code', 'description', 'category', 'vendor']) => {
  const table = [header, ...rows];
  return planInventoryList(table, table.map((_, i) => i + 1), stored);
};
const paver: InventoryRecord = { code: 'PAV-1', description: 'Example Paver', category: 'Pavers', vendorCode: 'PAVE01' };

describe('planInventoryList', () => {
  it('adds items that share a description, and keeps blanks as no vendor', () => {
    const result = plan([['pav-1', 'Example  Paver', 'Pavers', 'pave01'], ['PAV-2', 'Example Paver', '', ''], ['DATE', '', '', '']]);
    assert.deepEqual(result.rows.map((r) => [r.action, r.code, r.description, r.category, r.vendorCode]), [
      ['ADD', 'PAV-1', 'Example Paver', 'Pavers', 'PAVE01'],
      ['ADD', 'PAV-2', 'Example Paver', null, null],
      ['ADD', 'DATE', '', null, null],
    ]);
    assert.equal(result.canApply, true);
  });

  it('says what changes, and counts the stored items the file leaves out', () => {
    const other = { ...paver, code: 'PAV-9' };
    const result = plan([['PAV-1', 'Example Paver', 'Pavers', 'NEWV01']], [paver, other]);
    assert.equal(result.rows[0]!.action, 'UPDATE');
    assert.equal(result.rows[0]!.message, 'vendorCode "PAVE01" becomes "NEWV01"');
    assert.equal(result.notInFile, 1);
  });

  it('has nothing to do for the same list, and clears nothing for a column left out', () => {
    assert.equal(plan([['PAV-1', 'Example Paver', 'Pavers', 'PAVE01']], [paver]).canApply, false);
    assert.equal(plan([['PAV-1', 'Example Paver']], [paver], ['code', 'description']).rows[0]!.action, 'UNCHANGED');
  });

  it('refuses a repeated code, a missing code and a vendor code it cannot store', () => {
    const result = plan([['PAV-1', 'A', '', ''], ['pav-1', 'B', '', ''], ['', 'C', '', ''], ['PAV-2', 'D', '', 'bad/code']]);
    assert.deepEqual(result.rows.map((r) => r.action), ['ADD', 'ERROR', 'ERROR', 'ERROR']);
    assert.equal(result.rows[1]!.message, 'Same code as row 2.');
    assert.equal(result.canApply, false);
  });

  it('refuses a file with a missing, repeated or unknown column, or no items', () => {
    assert.match(plan([], [], ['code']).fileErrors.join(), /Missing column: description/);
    assert.match(plan([], [], ['code', 'code', 'description']).fileErrors.join(), /given twice: code/);
    assert.match(plan([], [], ['code', 'description', 'price']).fileErrors.join(), /Unknown column: price/);
    assert.match(plan([]).fileErrors.join(), /no items/);
  });

  it('gives a different code when the file or the stored items change', () => {
    const row = [['PAV-1', 'Example Paver', 'Pavers', 'NEWV01']];
    const tokens = [plan(row).token, plan(row, [paver]).token, plan(row, [{ ...paver, vendorCode: null }]).token];
    assert.equal(new Set(tokens).size, 3);
  });
});
