'use strict';
// Status and referral name in their own server columns: the page reads them from the columns when the
// server sends them (else from the old markers) and sends both fields on save. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./harness');

test('the columns are read when the server sends them', () => {
  const w = loadApp();
  const c = w.dbRowToClient({ id: 1, notes: 'Zz call back', status: 'Lost', lead_source: 'Referral', referred_by: 'Zz Friend' });
  assert.strictEqual(w.clientStatus(c), 'Lost');
  assert.strictEqual(w.clientNotesText(c), 'Zz call back');
  assert.strictEqual(c.f_leadSource, 'Referral: Zz Friend');
  const both = w.dbRowToClient({ id: 2, notes: '[STATUS:Pending]\nZz', status: 'Active' });
  assert.strictEqual(w.clientStatus(both), 'Active', 'the column wins');
  assert.strictEqual(w.clientNotesText(both), 'Zz');
  const other = w.dbRowToClient({ id: 3, lead_source: 'Datalot', referred_by: 'Zz Stale' });
  assert.strictEqual(other.f_leadSource, 'Datalot', 'only a referral gets a name');
});

test('an older server still works from the markers', () => {
  const w = loadApp();
  const c = w.dbRowToClient({ id: 1, notes: '[STATUS:Pending]\nZz', lead_source: 'Referral: Zz Pal' });
  assert.strictEqual(w.clientStatus(c), 'Pending');
  assert.strictEqual(c.f_leadSource, 'Referral: Zz Pal');
  const none = w.dbRowToClient({ id: 2, notes: 'Zz', status: null });
  assert.strictEqual(w.clientStatus(none), 'Active');
  assert.strictEqual(w.clientNotesText(none), 'Zz');
});

test('a save sends status and referral name as fields', () => {
  const w = loadApp();
  const row = w.clientToDbRow({ f_firstName: 'Zz', f_notes: '[STATUS:Terminated]\nZz', f_leadSource: 'Referral: Zz Friend' });
  assert.strictEqual(row.status, 'Terminated');
  assert.strictEqual(row.referred_by, 'Zz Friend');
  const plain = w.clientToDbRow({ f_firstName: 'Zz', f_notes: 'Zz', f_leadSource: 'Next Gen' });
  assert.strictEqual(plain.status, 'Active');
  assert.strictEqual(plain.referred_by, '');
});
