import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { planVendorList, similarSuppliers, type VendorListFacts } from '../src/modules/supplier/vendorListPlan.js';
import { assertMayWrite, parseOptions } from '../src/scripts/importVendorList.js';
import { Refusal } from '../src/scripts/flagQuotes.js';

// Names and codes are invented.
const pavers = { id: 's1', name: 'Example Pavers', active: true };
const yard = { id: 's2', name: 'Other Yard Ltd.', active: true };
const closed = { id: 's3', name: 'Closed Quarry', active: false };

const facts = (extra: Partial<VendorListFacts> = {}): VendorListFacts => ({
  suppliers: [pavers, yard, closed],
  codes: [
    { code: 'YARD01', supplierId: 's2', active: true },
    { code: 'OLD01', supplierId: 's2', active: false },
  ],
  unlinkedLines: new Map([['PAVE01', 4]]),
  ...extra,
});

function plan(rows: string[][], given = facts(), header = ['code', 'supplier', 'type', 'create']) {
  const table = [header, ...rows];
  return planVendorList(table, table.map((_, i) => i + 1), given);
}
const only = (rows: string[][], given = facts()) => plan(rows, given).rows.at(-1)!;

describe('planning a vendor list', () => {
  it('maps a code to the supplier with that name, whatever the case, and counts the lines it links', () => {
    const row = only([[' pave01 ', 'example  PAVERS']]);
    assert.deepEqual([row.action, row.code, row.supplierId, row.linesToLink], ['MAP', 'PAVE01', 's1', 4]);
  });

  it('does nothing for a code already mapped, so a second run is harmless', () => {
    const result = plan([['YARD01', 'Other Yard Ltd.']]);
    assert.equal(result.rows[0]!.action, 'UNCHANGED');
    assert.equal(result.canApply, false);
  });

  it('refuses to move a code, revive a retired one, or use an inactive supplier', () => {
    assert.match(only([['YARD01', 'Example Pavers']]).message, /Already belongs to Other Yard Ltd\./);
    assert.match(only([['OLD01', 'Other Yard Ltd.']]).message, /retired from Other Yard Ltd\./);
    assert.match(only([['NEW01', 'Closed Quarry']]).message, /inactive/);
  });

  it('never uses a name that is only similar: it names the near ones', () => {
    const row = only([['PAVE01', 'Example Pavers Inc.']]);
    assert.equal(row.action, 'ERROR');
    assert.match(row.message, /Did you mean "Example Pavers"/);
    assert.match(only([['PAVE01', 'Example Pavers Inc.', '', 'yes']]).message, /Not added: it looks like "Example Pavers"/);
  });

  it('adds a supplier only when the row says so', () => {
    assert.equal(only([['GRAV01', 'Distant Gravel']]).action, 'ERROR');
    const row = only([['GRAV01', 'Distant Gravel', 'trucking', 'yes']]);
    assert.deepEqual([row.action, row.type, row.supplierId], ['CREATE', 'TRUCKING_COMPANY', null]);
  });

  it('adds a supplier once when several codes belong to it', () => {
    const result = plan([['GRAV01', 'Distant Gravel', '', 'yes'], ['GRAV02', 'distant gravel', '', 'yes'], ['GRAV03', 'Distant Gravel']]);
    assert.deepEqual(result.rows.map((r) => r.action), ['CREATE', 'MAP', 'MAP']);
    assert.match(result.rows[1]!.message, /added by row 2/);
  });

  it('refuses a repeated code, two suppliers with one name, and cells it cannot read', () => {
    assert.match(only([['PAVE01', 'Example Pavers'], ['pave01', 'Other Yard Ltd.']]).message, /Same code as row 2/);
    const twins = facts({ suppliers: [pavers, { ...pavers, id: 's9' }] , codes: [] });
    assert.match(only([['PAVE01', 'Example Pavers']], twins).message, /2 active suppliers/);
    assert.match(only([['CARD#501', 'Example Pavers']]).message, /not a vendor code/);
    assert.match(only([['PAVE01', '']]).message, /supplier is missing/);
    assert.match(only([['PAVE01', 'Example Pavers', 'bank']]).message, /Type "bank"/);
    assert.match(only([['PAVE01', 'Example Pavers', '', 'maybe']]).message, /Create "maybe"/);
  });

  it('saves nothing while one row is in error', () => {
    const result = plan([['PAVE01', 'Example Pavers'], ['NEW01', 'Nobody Knows']]);
    assert.deepEqual([result.counts.MAP, result.counts.ERROR, result.canApply], [1, 1, false]);
  });

  it('refuses a file with a missing, repeated or unknown column, or no rows', () => {
    assert.match(plan([['x']], facts(), ['code']).fileErrors.join(), /Missing column: supplier/);
    assert.match(plan([['x']], facts(), ['code', 'supplier', 'code']).fileErrors.join(), /given twice: code/);
    assert.match(plan([['x']], facts(), ['code', 'supplier', 'phone']).fileErrors.join(), /Unknown column: phone/);
    assert.match(plan([]).fileErrors.join(), /no vendors/);
  });

  it('changes its code when what would be written changes', () => {
    const rows = [['PAVE01', 'Example Pavers']];
    assert.equal(plan(rows).token, plan(rows).token);
    assert.notEqual(plan(rows).token, plan(rows, facts({ unlinkedLines: new Map() })).token);
  });

  it('does not call unrelated names similar', () => {
    assert.deepEqual(similarSuppliers('Distant Gravel', [pavers, yard, closed]), []);
    assert.deepEqual(similarSuppliers('Ltd.', [yard]), []);
  });
});

describe('vendor list options', () => {
  it('reads the file and the flags, and refuses anything else', () => {
    assert.deepEqual(parseOptions(['v.csv', '--apply', '--confirm-host=db.example', '--plan=abc']), {
      file: 'v.csv', apply: true, confirmHost: 'db.example', plan: 'abc', help: false,
    });
    assert.throws(() => parseOptions(['v.csv', '--aply']), Refusal);
    assert.throws(() => parseOptions(['v.csv', 'w.csv']), Refusal);
  });

  it('writes away from loopback only to the named host, with a reviewed plan', () => {
    assert.doesNotThrow(() => assertMayWrite('127.0.0.1', null, null));
    assert.throws(() => assertMayWrite('db.example', null, 'abc'), Refusal);
    assert.throws(() => assertMayWrite('db.example', 'other.example', 'abc'), Refusal);
    assert.throws(() => assertMayWrite('db.example', 'db.example', null), Refusal);
    assert.doesNotThrow(() => assertMayWrite('db.example', 'db.example', 'abc'));
  });
});
