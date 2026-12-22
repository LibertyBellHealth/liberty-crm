'use strict';
// The full-application import (tools/applications_to_spreadsheet.py → import screen). Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage } = require('./harness');

const HEAD = ['Application file', 'First Name', 'Last Name', 'Date of Birth', 'Plan Name', 'Carrier', 'Network', 'Premium', 'Insured',
  'Second Address', 'Second Address Is For', 'Routing Number', 'Waive Dental', 'Medicare #',
  'Dental Plan', 'Dental Premium', 'Vision Plan', 'Vision Premium', 'Dental Effective', 'Ancillary Effective',
  'Person 2 First Name', 'Person 2 Date of Birth', 'Person 2 SSN', 'Person 2 Insured', 'Person 4 First Name',
  'Doctor 1', 'Doctor 3', 'Medication 2', 'Medication 2 Mg'];

function app() { const w = loadApp(); resetStorage(w); return w; }

test('a full-application row becomes the whole client', () => {
  const w = app();
  w.eval("carriers=[{name:'Zz Blue'},{name:'Zz Blue Cross'}]");
  const m = w._fullAppMapping(HEAD);
  Object.assign(m, { f_firstName: 'First Name', f_lastName: 'Last Name', f_dob: 'Date of Birth', f_planName: 'Plan Name', f_planCarrier: 'Carrier', f_premium: 'Premium' });
  const row = { 'Application file': 'a.pdf', 'First Name': 'Zzann', 'Last Name': 'Zztest', 'Date of Birth': '03/04/1980', 'Plan Name': 'Zz Blue Cross Silver',
    'Carrier': '', 'Network': 'HMO', 'Premium': '10.00', 'Insured': 'Yes', 'Second Address': 'PO Box 1', 'Second Address Is For': 'Billing',
    'Routing Number': '011000015', 'Waive Dental': 'Yes', 'Medicare #': '', 'Dental Plan': 'Zz Dent', 'Dental Premium': '20.00', 'Vision Plan': 'Zz Eye',
    'Vision Premium': '5.00', 'Dental Effective': '01/01/2027', 'Ancillary Effective': '2027-02-01', 'Person 2 First Name': 'Zzbo',
    'Person 2 Date of Birth': '05/06/2015', 'Person 2 SSN': '900-11-2222', 'Person 2 Insured': 'CHIP', 'Person 4 First Name': 'Zzcy',
    'Doctor 1': 'Dr. Zza', 'Doctor 3': 'Dr. Zzc', 'Medication 2': 'Zzmed', 'Medication 2 Mg': '5' };
  const d = w._importRowToData(row, m);
  assert.strictEqual(d.f_dob, '1980-03-04');
  assert.strictEqual(d.f_type, 'HMO');
  assert.ok(!d.f_planCarrier, 'the import leaves the carrier to the server (stable batch id)');
  assert.strictEqual(w._carrierFromPlanName('Zz Blue Cross Silver'), 'Zz Blue Cross', 'the longest carrier that starts the plan name');
  assert.strictEqual(d.f_waiveDental, true);
  assert.strictEqual(d.f_sameAddress, false);
  assert.strictEqual(d.f_addressPurpose, 'Billing');
  assert.strictEqual(d.f_hasMedicare, false);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(d.members)), [{ firstName: 'Zzbo', dob: '2015-05-06', ssn: '900-11-2222', insured: 'CHIP' }, { firstName: 'Zzcy' }]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(d.doctors.map((x) => x.name))), ['Dr. Zza', 'Dr. Zzc']);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(d.meds)), [{ name: 'Zzmed', mg: '5', frequency: '' }]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(d.ancilPlans.map((a) => [a.type, a.planName, a.premium, a.effective]))),
    [['Dental', 'Zz Dent', '20.00', '2027-01-01'], ['Vision', 'Zz Eye', '5.00', '2027-02-01']]);
  const body = w.clientToDbRow(d);
  assert.strictEqual(JSON.parse(body.members_json).length, 2);
  assert.strictEqual(body.routing, '011000015');
  assert.ok(!('cvv' in body));
});

test('a carrier in the file is kept; no carrier is invented from a partial word', () => {
  const w = app();
  w.eval("carriers=[{name:'Zz Blue'}]");
  const m = Object.assign(w._fullAppMapping(HEAD), { f_planName: 'Plan Name', f_planCarrier: 'Carrier' });
  assert.strictEqual(w._importRowToData({ 'Application file': 'a', 'Plan Name': 'Zz Blue Cross', Carrier: 'Zz Other' }, m).f_planCarrier, 'Zz Other');
  assert.strictEqual(w._importRowToData({ 'Application file': 'a', 'Plan Name': 'Zz Bluebird Plan', Carrier: '' }, m).f_planCarrier, '');
});

test('an ordinary file gets no full-application columns', () => {
  const w = app();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(w._fullAppMapping(['First Name', 'Network', 'Person 2 First Name']))), {});
});

test('in a full-application file only exact column names fill the basic fields', () => {
  const w = app();
  if (!w.document.getElementById('mappingBody')) {
    w.document.body.insertAdjacentHTML('beforeend', '<table><tbody id="mappingBody"></tbody></table><div id="importPreview"></div>');
  }
  w.renderCsvMapping(HEAD.concat(['Plan Type Code']));
  // "Plan Type" would otherwise be guessed from a similar column.
  assert.strictEqual(w.document.getElementById('map_f_planType').value, '');
  assert.strictEqual(w.document.getElementById('map_f_firstName').value, 'First Name');
  assert.match(w.document.getElementById('mappingBody').textContent, /Full application file: \d+ more columns/);
});
