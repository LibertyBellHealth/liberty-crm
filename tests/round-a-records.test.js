'use strict';
// Round A: one way to keep plans and households. A new client goes in as records once the server says
// it keeps them; reports read the plan records only; a past plan names who it covered. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, formDom } = require('./harness');

const tick = () => new Promise((r) => setTimeout(r, 0));
const headers = (h) => ({ get: (k) => (h || {})[k] || null });
const resp = (status, body, h) => Promise.resolve({ ok: status >= 200 && status < 300, status, headers: headers(h), json: () => Promise.resolve(body) });

function setup(w) {
  resetStorage(w); formDom(w);
  const add = (id, html) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', html); };
  add('viewForm', '<div id="viewForm" style="display:block"><div class="form-card"><div class="form-actions"></div></div></div>');
  add('viewRecord', '<div id="viewRecord" style="display:none"></div>');
  add('healthPlanRec', '<div id="healthPlanRec"></div>');
  w.document.getElementById('viewRecord').style.display = 'none';
  const calls = { posts: [], toasts: [] };
  stub(w, { showView: () => {}, aiTrack: () => {}, addAuditEntry: () => {}, trackRecentRecord: () => {}, loadClients: () => {},
    toast: (m) => calls.toasts.push(String(m)), loadClientDocs: () => {}, loadClientAudit: () => {}, openRecordView: () => {},
    fetch: (url, opts) => { calls.posts.push(JSON.parse(opts.body)); return resp(201, { id: 99 }); } });
  w.eval('clients=[];editingId=null;_formRecords=null;_saveInFlight=false;_recordsStale=false;_fullRecordFailed=false;_fullRecordLoading=false;_moveFrom=null;');
  w.document.getElementById('f_firstName').value = 'Zznew';
  w.document.getElementById('f_lastName').value = 'Zztest';
  w.document.getElementById('f_planName').value = 'Zz Silver';
  return calls;
}

test('the list header tells the screen the server keeps records', async () => {
  const w = loadApp(); resetStorage(w);
  w.eval('_serverRecords=false');
  w._noteRecordsServer({ headers: headers({}) });
  assert.strictEqual(w.eval('_serverRecords'), false);
  w._noteRecordsServer({ headers: headers({ 'X-Health-Records': '1' }) });
  assert.strictEqual(w.eval('_serverRecords'), true);
});

test('a new client is sent as plan and household records when the server keeps them', async () => {
  const w = loadApp(); const calls = setup(w);
  w.eval('_serverRecords=true');
  w.saveClient(); await tick(); await tick();
  const b = calls.posts[0];
  assert.ok(Array.isArray(b.plans) && Array.isArray(b.members), 'records sent');
  assert.deepStrictEqual(b.plans.map((p) => [p.line, p.plan_name, p.plan_id, p.index]), [['Health', 'Zz Silver', undefined, undefined]]);
  assert.strictEqual(b.plans[0].covers.applicant, true, 'who the plan covers is kept from the start');
});

test('an older server gets the old fields only', async () => {
  const w = loadApp(); const calls = setup(w);
  w.eval('_serverRecords=false');
  w.saveClient(); await tick(); await tick();
  assert.strictEqual(calls.posts[0].plans, undefined);
});

test('reports: a client on records with no plans has none; only an older server falls back to the old fields', () => {
  const w = loadApp(); resetStorage(w);
  const legacy = { f_planName: 'Zz Old', f_planCarrier: 'Zz Blue', f_planType: 'ACA/Marketplace' };
  assert.strictEqual(w.reportPlans(Object.assign({ plans: [] }, legacy)).length, 0);
  assert.strictEqual(w.reportPlans(Object.assign({}, legacy)).length, 1);
  const dentalOnly = { plans: [{ line: 'Dental', carrier: 'Zz DentalCo', removed_at: '' }] };
  w.eval('clients=' + JSON.stringify([Object.assign({ f_status: 'Active' }, dentalOnly)]) + ';');
  w.eval('clients[0]._id=1;clientStatus=function(){return "Active";}');
  assert.strictEqual(w.runReportSpec({ template: 'active', carrier: 'Zz DentalCo' }).rows.length, 1, 'an other-line plan counts for its carrier');
});

test('opening the list notices the header', async () => {
  const w = loadApp(); resetStorage(w);
  w.eval('_serverRecords=false');
  stub(w, { fetch: () => resp(200, [], { 'X-Health-Records': '1' }) });
  try { w.loadClients(); } catch (e) { /* rendering needs the full page; only the header matters here */ }
  for (let i = 0; i < 5; i++) await tick();
  assert.strictEqual(w.eval('_serverRecords'), true);
});

test('a plan whose coverage was never recorded says so instead of "nobody"', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  assert.strictEqual(w._coversLabel({ applicant: false, keys: [] }), 'Covers: not recorded yet');
});
