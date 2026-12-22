'use strict';
// New client from one application PDF. The screen's reader must give the same answers as
// tools/applications_to_spreadsheet.py: fixtures/app-pdf-pilot.json holds the 20 made-up pilot
// applications' raw form values (CVV left out) and the script's row for each.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { loadApp, resetStorage, stub, formDom } = require('./harness');

function shell(w) {
  formDom(w);
  const add = (id, html) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', html); };
  add('formTitle', '<div id="formTitle"></div>');
  add('deleteBtn', '<button id="deleteBtn"></button>');
  add('deleteBtn2', '<button id="deleteBtn2"></button>');
  add('viewForm', '<div id="viewForm" style="display:block"><div class="form-card"><div class="form-actions"></div></div></div>');
  add('healthPlanRec', '<div id="healthPlanRec"></div>');
  add('pastPlansForm', '<div id="pastPlansForm"></div>');
  add('ancilTypeSelect', '<select id="ancilTypeSelect"><option value=""></option></select>');
}

const PILOT = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'app-pdf-pilot.json'), 'utf8'));
const plain = (o) => JSON.parse(JSON.stringify(o));

test('the screen reads all 20 pilot applications exactly as the spreadsheet script does', () => {
  const w = loadApp(); resetStorage(w);
  let compared = 0;
  PILOT.forEach((a) => {
    const got = plain(w._appPdfRow(a.fields));
    Object.keys(a.row).forEach((col) => {
      if (col === 'Application file') return;
      compared++;
      assert.strictEqual(got[col] === undefined ? '' : got[col], a.row[col], a.file + ': ' + col);
    });
    Object.keys(got).forEach((col) => assert.ok(col in a.row, 'column the script does not write: ' + col));
  });
  assert.ok(compared > 3000);
});

test("pdf.js's way of writing a ticked box and an empty choice reads the same", () => {
  const w = loadApp(); resetStorage(w);
  const r = plain(w._appPdfRow({ 'First NameRow1': 'Zzann', WaiveDental: 'Yes', Same: 'Off', Insured1: 'Chips', Level: ' ', 'Date Of BirthRow1': '2/3/1980' }));
  assert.strictEqual(r['Waive Dental'], 'Yes');
  assert.strictEqual(r.Insured, 'CHIP');
  assert.strictEqual(r.Level, '');
  assert.strictEqual(r['Date of Birth'], '1980-02-03');
  assert.strictEqual(plain(w._appPdfRow({ WaiveDental: 'Off' }))['Waive Dental'], '');
  assert.strictEqual(plain(w._appPdfRow({ 'Date Of BirthRow1': '02/30/1980' }))['Date of Birth'], '02/30/1980', 'an impossible date is left as typed');
});

test('the card security code is never read', () => {
  const w = loadApp(); resetStorage(w);
  const r = w._appPdfRow({ 'First NameRow1': 'Zzann', CVV: '123', 'Card Number': '4111 1111 1111 1111' });
  assert.ok(!JSON.stringify(plain(r)).includes('123"'), 'CVV value in the row');
  const body = w.clientToDbRow(w._importRowToData(r, w._appPdfMapping()));
  assert.ok(!JSON.stringify(plain(body)).includes('"123"'));
});

test('a pilot application fills a new client form, with the health plan covering who is marked Insured', () => {
  const w = loadApp(); resetStorage(w);
  shell(w);
  stub(w, { logActivity: () => {}, showView: () => {}, toast: () => {},
    fetch: () => Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve({}) }) });
  const a = PILOT.find((x) => Object.keys(x.row).some((k) => /^Person \d Insured$/.test(k) && x.row[k] === 'CHIP') &&
    Object.keys(x.row).some((k) => /^Person \d Insured$/.test(k) && x.row[k] === 'Yes'));
  assert.ok(a, 'a pilot household with both a CHIP child and an insured member');
  w._serverRecords = true;
  w._fillNewClientFromRow(w._appPdfRow(a.fields), a.file);
  const d = w.document;
  assert.strictEqual(d.getElementById('f_firstName').value, a.row['First Name']);
  assert.strictEqual(d.getElementById('f_ssn').value, a.row.SSN);
  assert.strictEqual(w.eval('editingId'), null, 'a new client, not an edit');
  assert.strictEqual(w.eval('_formDirty'), true, 'leaving warns about unsaved work');
  const rows = w._memberRows();
  const people = [2, 3, 4, 5, 6, 7, 8].filter((n) => a.row['Person ' + n + ' First Name']);
  assert.strictEqual(rows.length, people.length);
  const rec = plain(w._collectRecords());
  const health = rec.plans.find((p) => p.line === 'Health');
  const insured = people.filter((n) => a.row['Person ' + n + ' Insured'] === 'Yes').length;
  assert.strictEqual(health.covers.applicant, a.row.Insured === 'Yes');
  assert.strictEqual(health.covers.member_refs.length, insured);
  rec.plans.filter((p) => p.line !== 'Health').forEach((p) => assert.deepStrictEqual([p.covers.applicant, p.covers.member_refs.length], [false, 0]));
  assert.match(d.querySelector('#healthPlanRec [data-covers-toggle]').textContent, /^Covers: /);
});
