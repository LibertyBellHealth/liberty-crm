'use strict';
// Phase 4 slice 4: Reports. Plan filters must all hold for the same plan; age filters match any household
// member; templates, saved reports, and an export that is exactly the screen and leaves an audit row
// without names. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub } = require('./harness');

const T = '2026-06-15';
const BASE = { first_name: 'Zz', last_name: 'Zztest', status: 'Active', phone: '555', household: [] };
const H = (x) => Object.assign({ line: 'Health', carrier: '', plan_name: '', coverage_type: '', plan_type: '', premium: null, subsidy: null, effective_date: '', removed_at: '', covered: ['Applicant'] }, x);
const ROWS = [
  Object.assign({}, BASE, { id: 1, first_name: 'Zzone', agent: 'Zz Agent A', res_state: 'MI', res_zip: '48201-1234', res_county: 'Wayne', preferred_language: 'Spanish', lead_source: 'Referral: Zz Friend', source_id: 'AB-1',
    dob: '1961-09-20', plans: [H({ carrier: 'Zz Blue', plan_name: 'Zz Gold PPO', coverage_type: 'ACA/Marketplace', premium: 120, effective_date: '2025-01-01', plan_year: 2025 }), H({ line: 'Dental', carrier: 'Zz Delta', effective_date: '2026-02-01' })] }),
  Object.assign({}, BASE, { id: 2, first_name: 'Zztwo', agent: '', res_state: 'OH', lead_source: 'Datalot', dob: '1980-01-01',
    household: [{ first_name: 'Zzkid', last_name: 'Zztest', relation: 'Child', dob: '2000-03-04' }],
    plans: [H({ line: 'Dental', carrier: 'Zz Blue', effective_date: '2026-03-01' }), H({ carrier: 'Zz Old', coverage_type: 'Medicare', removed_at: '2025-12-31', effective_date: '2025-01-01' })] }),
  Object.assign({}, BASE, { id: 3, first_name: 'Zzthree', status: 'Pending', phone: '', dob: '1990-01-01', plans: [] }),
  Object.assign({}, BASE, { id: 4, first_name: 'Zzfour', status: 'Lost', dob: '1970-01-01', plans: undefined, plan_name: 'Zz Legacy', plan_carrier: 'Zz Blue', plan_type: 'ACA/Marketplace' }),
];
function setup(w) {
  resetStorage(w);
  const add = (id, h) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', h); };
  add('reportFilters', '<div id="reportTiles"></div><select id="savedReportSelect"></select><div id="reportFilters"></div><h3 id="reportTitle"></h3><div id="reportColMenu"></div><table><thead id="reportTableHead"></thead><tbody id="reportTableBody"></tbody></table>');
  stub(w, { fmtToday: () => T });
  w.__rows = ROWS;
  w.eval('clients=__rows.map(dbRowToClient);_reportSpec=null;_reportLast=null;_savedReports=[];_settingsAgents=["Zz Agent A"];_settingsLeadSources=["Datalot","Referral"];');
}
const ids = (w, spec) => Array.from(w.runReportSpec(spec, T).rows, (r) => r.client._id);

test('plan filters must all match the same plan', () => {
  const w = loadApp(); setup(w);
  assert.deepStrictEqual(ids(w, { carrier: 'Zz Blue' }), [1, 2, 4], 'any current plan with that carrier, legacy plan included');
  assert.deepStrictEqual(ids(w, { carrier: 'Zz Blue', planType: 'Dental' }), [2], 'Zzone has Zz Blue health and Delta dental: no match');
  assert.deepStrictEqual(ids(w, { carrier: 'Zz Blue', planType: 'ACA/Marketplace' }), [1, 4], 'Zzfour: no plan rows yet, so its old plan fields');
  assert.deepStrictEqual(ids(w, { planName: 'gold' }), [1]);
  const m = w.runReportSpec({ carrier: 'Zz Blue', planType: 'Dental' }, T);
  assert.deepStrictEqual(m.rows[0].matching.map((p) => p.line), ['Dental'], 'shows which plan matched');
  assert.ok(m.columns.includes('matching'), 'matching plans column added');
});

test('past plans count only when asked; plan status and dates', () => {
  const w = loadApp(); setup(w);
  assert.deepStrictEqual(ids(w, { carrier: 'Zz Old' }), [], 'a removed plan is not current');
  assert.deepStrictEqual(ids(w, { carrier: 'Zz Old', scope: 'history' }), [2]);
  assert.deepStrictEqual(ids(w, { policyStatus: 'Removed' }), [2]);
  assert.deepStrictEqual(ids(w, { carrier: 'Zz Old', policyStatus: 'Current', scope: 'history' }), [], 'current only, even with past plans included');
  assert.deepStrictEqual(ids(w, { policyStatus: 'None' }), [3], 'no plan recorded');
  assert.deepStrictEqual(ids(w, { from: '2026-02-01', to: '2026-02-28' }), [1], 'effective date in range (the dental plan)');
  assert.deepStrictEqual(ids(w, { dateType: 'end', from: '2025-12-01', to: '2025-12-31' }), [2], 'removed date');
  assert.deepStrictEqual(ids(w, { from: '2026-02-02' }).includes(1), false, 'both of Zzone\'s plans start before');
});

test('client filters: agent, state, name or member, language, county, ZIP, renewal, lead source, referrer, ages', () => {
  const w = loadApp(); setup(w);
  assert.deepStrictEqual(ids(w, { agent: 'Zz Agent A' }), [1]);
  assert.deepStrictEqual(ids(w, { agent: '-' }), [2, 3, 4], 'not assigned');
  assert.deepStrictEqual(ids(w, { state: 'mi' }), [1]);
  assert.deepStrictEqual(ids(w, { name: 'zzkid' }), [2], 'household member');
  assert.deepStrictEqual(ids(w, { language: 'Spanish' }), [1]);
  assert.deepStrictEqual(ids(w, { language: '-' }), [2, 3, 4], 'not specified = blank');
  assert.deepStrictEqual(ids(w, { county: 'way' }), [1]);
  assert.deepStrictEqual(ids(w, { zip: '4820' }), [1]);
  assert.deepStrictEqual(ids(w, { zip: '48201-1234' }), [1], 'ZIP+4');
  assert.deepStrictEqual(ids(w, { zip: '201' }), [], 'starts with, not contains');
  assert.deepStrictEqual(ids(w, { renewed: 'todo' }), [1]);
  assert.deepStrictEqual(ids(w, { renewed: 'done' }), []);
  assert.deepStrictEqual([ids(w, { renewed: 'Not Renewed' }), ids(w, { renewed: '2026 Renewed' })], [[1], [1, 2, 3, 4]], 'saved before plan years');
  assert.deepStrictEqual(ids(w, { leadSource: 'Referral' }), [1], 'a packed referral is a Referral');
  assert.deepStrictEqual(ids(w, { leadSource: 'Datalot' }), [2]);
  assert.deepStrictEqual(ids(w, { referrer: 'friend' }), [1]);
  assert.deepStrictEqual(ids(w, { minAge: '20', maxAge: '30' }), [2], 'any member in range (Zzkid is 26)');
  assert.deepStrictEqual(ids(w, { minAge: '60' }), [1]);
});

test('report templates', () => {
  const w = loadApp(); setup(w);
  assert.deepStrictEqual(ids(w, { template: 'active' }), [1, 2]);
  assert.deepStrictEqual(ids(w, { template: 'pending' }), [3]);
  assert.deepStrictEqual(ids(w, { template: 'renewals' }), [1], 'Zzfour is Lost');
  assert.deepStrictEqual(ids(w, { template: 'aca' }), [1], 'Zzfour is Lost');
  assert.deepStrictEqual(ids(w, { template: 'medicare' }), [], 'Zztwo\'s Medicare plan was removed; Zzfour is Lost');
  assert.deepStrictEqual(ids(w, { template: 'missing' }), [2, 3], 'Zztwo: active with no current health plan; Zzthree: no phone or email');
  const t26 = w.runReportSpec({ template: 'turn26' }, T);
  assert.deepStrictEqual(Array.from(t26.rows, (r) => r.client._id), [2]);
  assert.ok(t26.columns.includes('milestones'));
  assert.strictEqual(w.reportCell('milestones', t26.rows[0]), 'Zzkid Zztest (Child) turns 26 on 03/04/2026');
  assert.deepStrictEqual(ids(w, { template: 'turn65' }), [1]);
});

test('the screen and the export show the same rows and columns; the audit row has no names', async () => {
  const w = loadApp(); setup(w);
  const logged = [], files = [];
  stub(w, { _postAuditRecord: (b) => { logged.push(b.action); return Promise.resolve(true); }, dlXLSX: (rows, name) => files.push({ rows, name }) });
  w.renderReportCards();
  w.setReportFilter('carrier', 'Zz Blue');
  w.setReportColumn('sourceId', true);
  const heads = Array.from(w.document.querySelectorAll('#reportTableHead th'), (t) => t.textContent);
  const body = Array.from(w.document.querySelectorAll('#reportTableBody tr'), (tr) => Array.from(tr.children, (td) => td.textContent));
  assert.match(w.document.getElementById('reportTitle').textContent, /Results · 3 households/);
  await w.exportReportExcel();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(files[0].rows)), [heads].concat(body));
  assert.ok(heads.includes('AgencyBloc ID') && body[0].includes('AB-1'));
  assert.match(logged[0], /3 households, \d+ columns \(carrier=Zz Blue\)/);
  assert.doesNotMatch(logged[0], /Zzone|Zztwo|Zztest/);
});

test('saved reports: save, refuse a taken name unless replacing, load, delete', async () => {
  const w = loadApp(); setup(w);
  const calls = [];
  let taken = false;
  stub(w, {
    prompt: () => 'Zz Blue book', toast: () => {}, _apiToken: 'x',
    showConfirm: (msg, ok) => { calls.push({ confirm: msg }); ok(); },
    fetch: (url, o) => {
      calls.push({ url, method: (o && o.method) || 'GET', body: o && o.body ? JSON.parse(o.body) : null });
      if (o && o.method === 'POST') {
        const b = JSON.parse(o.body);
        if (taken && !b.replace) return Promise.resolve({ ok: false, status: 409, json: () => Promise.resolve({ error: 'taken' }) });
        return Promise.resolve({ ok: true, status: 201, json: () => Promise.resolve({ report_id: 5 }) });
      }
      if (o && o.method === 'DELETE') return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([{ report_id: 5, name: 'Zz Blue book', spec: { carrier: 'Zz Blue', columns: ['name', 'carrier'] } }]) });
    },
  });
  w.eval('_apiToken="x"');
  w.renderReportCards();
  w.setReportFilter('carrier', 'Zz Blue');
  await w.saveCurrentReport();
  const post = calls.find((c) => c.method === 'POST');
  assert.strictEqual(post.body.name, 'Zz Blue book');
  assert.strictEqual(post.body.spec.carrier, 'Zz Blue');
  assert.strictEqual(post.body.replace, false);
  taken = true; calls.length = 0;
  await w.saveCurrentReport();
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(calls.some((c) => c.confirm && /already called/.test(c.confirm)));
  assert.strictEqual(calls.filter((c) => c.method === 'POST').pop().body.replace, true, 'replaced only after asking');
  w.clearReport();
  w.document.getElementById('savedReportSelect').value = '5';
  w.loadSavedReport();
  assert.strictEqual(w.eval('_reportSpec.carrier'), 'Zz Blue');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(w.eval('_reportSpec.columns'))), ['name', 'carrier']);
  w.deleteSavedReport();
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(calls.some((c) => c.method === 'DELETE' && /health-clients-reports\/5$/.test(c.url)));
  assert.strictEqual(w.eval('_savedReports.length'), 0);
});

test('names, plans and saved report names are escaped; opening a name opens the client', () => {
  const w = loadApp(); setup(w);
  const opened = [];
  stub(w, { editClient: (id) => opened.push(String(id)) });
  w.eval('clients[0].f_firstName="<img src=x>";clients[0].plans[0].carrier="<b>c</b>";_savedReports=[{report_id:1,name:"<i>r</i>"}]');
  w.renderReportCards();
  w.setReportColumn('matching', true);
  w.setReportFilter('scope', 'history');
  assert.ok(!w.document.querySelector('#reportTableBody img, #reportTableBody b'));
  assert.strictEqual(w.document.querySelector('#savedReportSelect option:last-child').textContent, '<i>r</i>');
  w.document.querySelector('[data-rp-open]').click();
  assert.deepStrictEqual(opened, ['1']);
});

test('another page can open Reports with filters', () => {
  const w = loadApp(); setup(w);
  const views = [];
  stub(w, { showView: (v) => views.push(v) });
  w.openReport({ carrier: 'Zz Blue', scope: 'history' });
  assert.deepStrictEqual(views, ['reports']);
  assert.strictEqual(w.eval('_reportSpec.carrier'), 'Zz Blue');
  assert.strictEqual(w.eval('_reportSpec.template'), 'all', 'everything else at its default');
});

test('an older server with no saved reports turns the controls off quietly', async () => {
  const w = loadApp(); setup(w);
  const toasts = [];
  if (!w.document.getElementById('zzSavedBtn')) w.document.body.insertAdjacentHTML('beforeend', '<button id="zzSavedBtn" data-saved-ctl></button>');
  stub(w, { toast: (m) => toasts.push(m), fetch: () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }) });
  w.eval('_apiToken="x"');
  await w.loadSavedReports();
  assert.strictEqual(w.document.getElementById('zzSavedBtn').disabled, true);
  assert.deepStrictEqual(toasts, []);
  stub(w, { fetch: () => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ error: 'down' }) }) });
  await w.loadSavedReports();
  assert.match(toasts.join(' '), /Could not load saved reports/, 'other failures still say so');
  stub(w, { fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) }) });
  await w.loadSavedReports();
  assert.strictEqual(w.document.getElementById('zzSavedBtn').disabled, false);
});
