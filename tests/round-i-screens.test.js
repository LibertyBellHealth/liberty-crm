'use strict';
// Round I: ChatGPT's final review (2026-12-21). Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { loadApp, resetStorage, formDom, stub } = require('./harness');

const plain = (o) => JSON.parse(JSON.stringify(o));
function shell(w) {
  formDom(w);
  const add = (id, html) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', html); };
  add('formTitle', '<div id="formTitle"></div>'); add('deleteBtn', '<button id="deleteBtn"></button>'); add('deleteBtn2', '<button id="deleteBtn2"></button>');
  add('viewForm', '<div id="viewForm" style="display:block"><div class="form-card"><div class="form-actions"></div></div></div>');
  add('healthPlanRec', '<div id="healthPlanRec"></div>'); add('pastPlansForm', '<div id="pastPlansForm"></div>');
  add('ancilTypeSelect', '<select id="ancilTypeSelect"><option value=""></option></select>');
}
function app() {
  const w = loadApp(); resetStorage(w); shell(w);
  stub(w, { fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }), showView: () => {}, toast: () => {}, logActivity: () => {} });
  return w;
}
const set = (row, field, v) => { const e = row.querySelector('[data-field="' + field + '"]'); e.value = v; };

test('CHECK 1: a client typed in by hand covers exactly who is marked Insured', () => {
  const w = app();
  w.startNewApp('health');
  w.document.getElementById('f_firstName').value = 'Zzann';
  w.document.getElementById('f_insured').value = 'Yes';
  w.document.getElementById('f_planName').value = 'Zz Gold';
  w.addMemberRow(); w.addMemberRow(); w.addMemberRow();
  const rows = w._memberRows();
  set(rows[0], 'firstName', 'Zzkid'); set(rows[0], 'insured', 'Yes');
  set(rows[1], 'firstName', 'Zzspouse'); set(rows[1], 'insured', 'No');
  set(rows[2], 'firstName', 'Zzbaby'); set(rows[2], 'insured', 'CHIP');
  w.addAncilRow({ type: 'Dental', planName: 'Zz Dent' });
  w.document.getElementById('f_insured').dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.ok(w.eval('_serverRecords'), 'a new client is always sent as records');
  const recs = plain(w._collectRecords());
  const health = recs.plans.find((p) => p.line === 'Health'), dental = recs.plans.find((p) => p.line === 'Dental');
  const refOf = (name) => recs.members.find((m) => m.first_name === name).ref;
  assert.strictEqual(health.covers.applicant, true);
  assert.deepStrictEqual(health.covers.member_refs, [refOf('Zzkid')], 'only the member marked Insured Yes');
  assert.deepStrictEqual([dental.covers.applicant, dental.covers.member_refs.length], [false, 0], 'other plans: not recorded yet');
  // The agent sees it before saving.
  assert.match(w.document.getElementById('healthPlanRec').textContent, /Covers: Zzann, Zzkid/);
  // Applicant on CHIP: not on the health plan.
  w.document.getElementById('f_insured').value = 'CHIP';
  assert.strictEqual(plain(w._collectRecords()).plans.find((p) => p.line === 'Health').covers.applicant, false);
});

test('two-digit years: effective dates land near today, birth dates never in the future', () => {
  const w = app();
  const yy = new Date().getFullYear() % 100, next = String((yy + 1) % 100).padStart(2, '0'), cen = new Date().getFullYear() - yy;
  const r = w._appPdfRow({ 'First NameRow1': 'Zzann', 'Health Effective Date': '01/01/' + next, 'Date Of BirthRow1': '03/04/' + next, 'Part A:': '06/01/98' });
  assert.strictEqual(r['Health Effective'], (cen + yy + 1) + '-01-01', 'next year, not a century ago');
  assert.strictEqual(r['Date of Birth'], (cen - 100 + yy + 1) + '-03-04', 'a birth date is never in the future');
  assert.strictEqual(r['Medicare Part A'], '1998-06-01');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'tools', 'applications_to_spreadsheet.py'), 'utf8'), /def day\(v, born=False\)/);
});

test('CHECK 2: every pilot application saves the same through the PDF button as through the spreadsheet import', () => {
  const PILOT = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'app-pdf-pilot.json'), 'utf8'));
  const diffs = {};
  for (const a of PILOT) {
    const w = app();
    w.eval("carriers=[];");
    const viaImport = plain(w.clientToDbRow(w._importRowToData(a.row, w._appPdfMapping())));
    w._fillNewClientFromRow(a.row, a.file);
    // What Save actually sends.
    let sent = null;
    stub(w, { saveClientAPI: (d) => { sent = d; return new Promise(() => {}); } });
    w.eval('_recordsStale=false;_saveInFlight=false;_fullRecordLoading=false;_fullRecordFailed=false;');
    w.saveClient();
    assert.ok(sent, 'Save sent nothing for ' + a.file);
    const viaPdf = plain(w.clientToDbRow(sent));
    const recs = plain(sent._records);
    for (const k of Object.keys(viaImport)) {
      // Kept elsewhere or worked out by the form: households/plans compared below; age comes from the DOB.
      if (/^(members_json|doctors_json|medications_json|ancil_plans_json|notes|app_state|age|ancil_pay_date|ancil_effective|dental_pay_date|dental_effective|waive_dental)$/.test(k)) continue;
      const norm = (v) => { const t = String(v == null ? '' : v).replace(/^\[(MAILING|BILLING|BOTH)\]\s*/i, '').trim();
        return /^\$?[\d,]+(\.\d+)?$/.test(t) ? String(+t.replace(/[$,]/g, '')) : t; };
      const blank = (v) => v === undefined || v === null || v === '' || v === 0 || v === false;
      if (blank(viaImport[k]) && blank(viaPdf[k])) continue;
      if (norm(viaImport[k]) !== norm(viaPdf[k])) diffs[k] = (diffs[k] || 0) + 1;
    }
    // Dental/vision/other plans, field by field.
    const money = (v) => (v == null || v === '' ? '' : String(+String(v).replace(/[$,]/g, '')));
    const want = JSON.parse(viaImport.ancil_plans_json || '[]').map((p) => [p.type, p.planName || '', money(p.premium), p.payDate || '', p.effective || ''].join('|')).sort();
    const got = recs.plans.filter((p) => p.line !== 'Health').map((p) => [p.line, p.plan_name || '', money(p.premium), p.pay_date || '', p.effective_date || ''].join('|')).sort();
    if (JSON.stringify(want) !== JSON.stringify(got)) diffs.other_plans = (diffs.other_plans || 0) + 1;
    const waive = JSON.parse(viaImport.ancil_plans_json || '[]').some((p) => p.waiveDental === true) || viaImport.waive_dental === 1 || viaImport.waive_dental === true;
    if (waive !== (viaPdf.waive_dental === 1 || recs.plans.some((p) => p.waive_dental === true))) diffs.waive_dental = (diffs.waive_dental || 0) + 1;
    const hp = recs.plans.find((p) => p.line === 'Health');
    if (viaImport.subsidy && String(hp.subsidy) !== String(+String(viaImport.subsidy).replace(/[$,]/g, ''))) diffs['health plan subsidy'] = (diffs['health plan subsidy'] || 0) + 1;
    const n = JSON.parse(viaImport.members_json || '[]').length;
    if (recs.members.length !== n) diffs.members = (diffs.members || 0) + 1;
  }
  assert.deepStrictEqual(diffs, {});
});
