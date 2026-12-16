'use strict';
// The patient list no longer carries members_json (household SSNs); only GET /{id} does. Opening a
// record shows the list row first, then the full row. Members must come from the full row and survive
// a save unchanged. Synthetic values only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, formDom } = require('./harness');

const MEMBERS = [
  { firstName: 'Testa', lastName: 'Member', relation: 'Spouse', dob: '1980-01-02', ssn: '900-11-2222' },
  { firstName: 'Testb', lastName: 'Member', relation: 'Child', dob: '2010-03-04', ssn: '900-33-4444' },
];
const pick = (m) => ({ firstName: m.firstName, lastName: m.lastName, dob: m.dob, ssn: m.ssn });

test('a list row without members_json opens with no members, not an error', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  const c = w.dbRowToClient({ id: 7, first_name: 'Zztest', last_name: 'Patient' });
  assert.strictEqual(c.members.length, 0);
  w.clearForm(); w.setFormData(c);
  assert.strictEqual(w.getFormData().members.length, 0);
});

test('members from the full record round-trip through the form into the save body', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  w.clearForm();
  w.setFormData(w.dbRowToClient({ id: 7, first_name: 'Zztest' }));                                   // list row
  w.setFormData(w.dbRowToClient({ id: 7, first_name: 'Zztest', members_json: JSON.stringify(MEMBERS) })); // full row
  const body = w.clientToDbRow(w.getFormData());
  const saved = JSON.parse(body.members_json);
  assert.strictEqual(saved.length, 2);
  assert.deepStrictEqual(saved.map(pick), MEMBERS.map(pick));
});
