// config/env.ts validates the environment at import time, so the placeholder
// config has to be loaded before anything under src/ is pulled in.
import './setupEnv.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { normaliseVendorCode } from '../src/modules/supplier/spruceVendors.service.js';

/**
 * The vendor-code check used when the office maps a code on the Supplier page.
 *
 * It has to accept every code the importer stores (trimmed, upper-cased, inner
 * spaces kept), or "Map here" offers a code the server then refuses. Some
 * Spruce codes carry a space or an ampersand; the codes here are invented.
 */
describe('normaliseVendorCode', () => {
  it('keeps compact codes as before', () => {
    assert.equal(normaliseVendorCode(' examplev01 '), 'EXAMPLEV01');
    assert.equal(normaliseVendorCode('ABC.D-1_2'), 'ABC.D-1_2');
  });

  it('accepts the spaces and ampersands Spruce prints inside codes', () => {
    assert.equal(normaliseVendorCode(' example c '), 'EXAMPLE C');
    assert.equal(normaliseVendorCode('examples&g'), 'EXAMPLES&G');
    assert.equal(normaliseVendorCode('R&DEXAMPLE'), 'R&DEXAMPLE');
  });

  it('matches what the importer stores for the same raw code', () => {
    const raw = '  Example C ';
    assert.equal(normaliseVendorCode(raw), raw.trim().toUpperCase());
  });

  it('still refuses what cannot be a code', () => {
    assert.equal(normaliseVendorCode(''), null);
    assert.equal(normaliseVendorCode('   '), null);
    assert.equal(normaliseVendorCode('&LEADING'), null);
    assert.equal(normaliseVendorCode('has/slash'), null);
    assert.equal(normaliseVendorCode('X'.repeat(33)), null);
    assert.equal(normaliseVendorCode(42), null);
  });
});
