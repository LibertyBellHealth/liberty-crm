'use strict';
// Phase-0 quick fixes (2026-12-18). Synthetic values only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, formDom } = require('./harness');

const D = (y, m, d) => new Date(y, m - 1, d);

test('age is calendar age, in both date formats, and flips exactly on the birthday', () => {
  const w = loadApp();
  assert.strictEqual(w.ageFromDob('1961-12-18', D(2026, 12, 17)), 64);
  assert.strictEqual(w.ageFromDob('1961-12-18', D(2026, 12, 18)), 65);
  assert.strictEqual(w.ageFromDob('12/18/1961', D(2026, 12, 18)), 65);
  assert.strictEqual(w.ageFromDob('2000-02-29', D(2026, 2, 28)), 25);
  assert.strictEqual(w.ageFromDob('2000-02-29', D(2026, 3, 1)), 26);
  assert.strictEqual(w.ageFromDob('not a date'), null);
  assert.strictEqual(w.ageFromDob('2030-01-01', D(2026, 1, 1)), null);
});

test('"turning 65 this year" counts only people turning 65, not 64', () => {
  const w = loadApp();
  const today = D(2026, 6, 1);
  assert.strictEqual(w.turnsThisYear('1961-12-31', 65, today), true);
  assert.strictEqual(w.turnsThisYear('01/01/1961', 65, today), true);
  assert.strictEqual(w.turnsThisYear('1962-01-01', 65, today), false);   // turns 64
  assert.strictEqual(w.turnsThisYear('2000-05-05', 26, today), true);
  assert.strictEqual(w.turnsThisYear('2001-05-05', 26, today), false);   // turns 25
});

test('the client list filter and the report cards agree on turning 65', () => {
  const w = loadApp();
  const yr = new Date().getFullYear();
  w.clients = [
    { _id: 'a', f_firstName: 'A', f_lastName: 'Zztest', f_dob: (yr - 65) + '-12-31' },
    { _id: 'b', f_firstName: 'B', f_lastName: 'Zztest', f_dob: (yr - 64) + '-01-01' },
    { _id: 'c', f_firstName: 'C', f_lastName: 'Zztest', f_dob: '06/15/' + (yr - 65) },
  ];
  const ids = w.clients.filter((c) => w.turnsThisYear(c.f_dob, 65)).map((c) => c._id);
  assert.deepStrictEqual(ids, ['a', 'c']);
});

test('premium shows one dollar sign and sorts as a number', () => {
  const w = loadApp();
  assert.strictEqual(w.moneyShow('$1,215.61'), '$1,215.61');
  assert.strictEqual(w.moneyShow('99.00'), '$99.00');
  assert.strictEqual(w.moneyShow(''), '');
  assert.strictEqual(w.moneyNum('$1,215.61'), 1215.61);
  assert.ok(w.moneyNum('$99.00') < w.moneyNum('$1,215.61'));
});

test('phone search ignores formatting, and a name search is not turned into digits', () => {
  const w = loadApp();
  const c = { f_firstName: 'Ann', f_lastName: 'Zztest', f_phone: '(555) 010-1234' };
  assert.ok(w.phoneMatches(c, '5550101234'));
  assert.ok(w.phoneMatches(c, '555 010 1234'));
  assert.ok(w.phoneMatches(c, '555-010'));
  assert.ok(w.phoneMatches(c, '+1 555 010 1234'));
  assert.ok(!w.phoneMatches(c, '5559999'));
  assert.ok(!w.phoneMatches({ f_phone: '5550109999' }, 'ann'));
  w.clients = [c, { f_firstName: 'Bob', f_lastName: 'Zztest', f_phone: '5550109999' }];
  assert.strictEqual(w._searchClients('555 010 9999').length, 1);
  assert.strictEqual(w._searchClients('555 010 9999')[0].f_firstName, 'Bob');
});

test('a Medicare or Medicaid number on file counts, even with the box unticked', () => {
  const w = loadApp();
  assert.ok(w.hasMedicare({ f_medicareNum: '1EG4-TE5-MK72' }));
  assert.ok(!w.hasMedicare({ f_medicareNum: '  ' }));
  assert.ok(w.hasMedicaid({ f_medicaid: '12345' }));
  resetStorage(w); formDom(w); w.clearForm();
  w.setFormData({ f_firstName: 'Ann', f_medicareNum: '1EG4-TE5-MK72', f_hasMedicare: false });
  assert.strictEqual(w.document.getElementById('f_hasMedicare').checked, true);
  assert.strictEqual(w.getFormData().f_medicareNum, '1EG4-TE5-MK72');
});

test('dental waiver and previous carrier are saved with the dental row', () => {
  const w = loadApp();
  resetStorage(w); formDom(w); w.clearForm();
  w.addAncilRow({ type: 'Dental', planName: 'D1', premium: '$10.00', waiveDental: true, prevCarrier: 'Old Dental Co', prevMemberNum: 'M-1' });
  w.addAncilRow({ type: 'Vision', planName: 'V1' });
  const plans = w.getFormData().ancilPlans;
  assert.strictEqual(plans.length, 2);
  assert.strictEqual(plans[0].waiveDental, true);
  assert.strictEqual(plans[0].prevCarrier, 'Old Dental Co');
  assert.strictEqual(plans[0].prevMemberNum, 'M-1');
  assert.ok(!('waiveDental' in plans[1]));
  // ...and they come back when the record is reopened
  w.clearForm(); w.addAncilRow(plans[0]);
  const again = w.getFormData().ancilPlans[0];
  assert.strictEqual(again.waiveDental, true);
  assert.strictEqual(again.prevCarrier, 'Old Dental Co');
});

test('household dropdowns keep a value that is not on their list', () => {
  const w = loadApp();
  const html = w.mkSel('Married', 'married', ['', 'Yes', 'No'], { married: 'Div.' });
  const box = w.document.createElement('div'); box.innerHTML = html;
  assert.strictEqual(box.querySelector('select').value, 'Div.');
  const plain = w.mkSel('Married', 'married', ['', 'Yes', 'No'], { married: 'Yes' });
  box.innerHTML = plain;
  assert.strictEqual(box.querySelectorAll('option').length, 3);
});

test('a household member age is worked out from the DOB, not the stored number', () => {
  const w = loadApp();
  resetStorage(w); formDom(w); w.clearForm();
  const yr = new Date().getFullYear();
  w.addMemberRow({ firstName: 'Kid', lastName: 'Zztest', dob: (yr - 10) + '-01-01', age: 3 });
  const age = w.document.querySelector('#membersContainer [data-field="age"], [data-field="age"]').value;
  assert.strictEqual(age, '10');
});
