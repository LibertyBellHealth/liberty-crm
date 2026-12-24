'use strict';
// Round E: settings save one at a time, shared pages refresh when opened, Files/History exist once, the
// client summary export is named for what it is, and the "Application complete" tracker. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { loadApp, resetStorage, stub } = require('./harness');
const tick = () => new Promise((r) => setTimeout(r, 0));
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
const J = (v) => JSON.parse(JSON.stringify(v));
function views(w) {
  ['viewDashboard', 'viewClients', 'viewNew', 'viewForm', 'viewRecord', 'viewImport', 'viewReports', 'viewCarriers', 'viewAdvSearch', 'viewTodo', 'viewSettings', 'viewRecent', 'appStateField', 'appTrackNote', 'navDashboard']
    .forEach((id) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', '<div id="' + id + '"></div>'); });
  if (!w.document.querySelector('.main')) w.document.body.insertAdjacentHTML('beforeend', '<div class="main"></div>');
}

test('opening the dashboard, reports or tasks re-reads the shared lists when they are old; the edit form does not', () => {
  const w = loadApp(); resetStorage(w); views(w);
  let clientsLoads = 0, taskLoads = 0;
  stub(w, { loadClients: () => { clientsLoads++; }, loadTasksAPI: () => { taskLoads++; return Promise.resolve(); },
    renderDashboard: () => {}, renderReportCards: () => {}, loadSavedReports: () => {}, renderTodos: () => {}, renderCarriers: () => {}, wireCopyableFields: () => {} });
  w.eval('_apiToken="fake";_lastClientsFetch=0;_lastTasksFetch=0;');
  w._doShowView('dashboard');
  assert.deepStrictEqual([clientsLoads, taskLoads], [1, 1]);
  w.eval('_lastClientsFetch=Date.now();_lastTasksFetch=Date.now();');
  w._doShowView('reports'); w._doShowView('todo');
  assert.deepStrictEqual([clientsLoads, taskLoads], [1, 1], 'fresh lists are not re-read');
  w.eval('_lastClientsFetch=0;_lastTasksFetch=0;');
  w._doShowView('form_edit');
  assert.deepStrictEqual([clientsLoads, taskLoads], [1, 1]);
  w._doShowView('todo');
  assert.deepStrictEqual([clientsLoads, taskLoads], [2, 2]);
  w.eval('_lastClientsFetch=0;_lastTasksFetch=0;');
  w._doShowView('reports');
  assert.deepStrictEqual([clientsLoads, taskLoads], [3, 2], 'reports use clients only');
  w.eval('_lastClientsFetch=0;');
  Object.defineProperty(w.document, 'visibilityState', { value: 'visible', configurable: true });
  w.document.dispatchEvent(new w.Event('visibilitychange'));
  assert.strictEqual(clientsLoads, 4, 'coming back to the tab refreshes the page showing');
});

test('"Full backup" is now "Export client summary", and says it is not a backup', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(!/Full Backup/i.test(html));
  assert.match(html, /Export client summary \(Excel\)/);
  assert.match(html, /It is not a backup/);
});

test('the export is named and logged as a client summary', async () => {
  const w = loadApp(); resetStorage(w);
  let file = '', logged = '';
  stub(w, { dlXLSX: (rows, name) => { file = name; }, _logThen: (t, msg, fn) => { logged = msg; fn(); return Promise.resolve(); } });
  w.eval('clients=[{_id:1,f_firstName:"Zz"}]');
  await w.exportFullBackup();
  assert.match(file, /^health_client_summary_\d{4}-\d{2}-\d{2}\.xlsx$/);
  assert.match(logged, /^client summary export downloaded by/);
});

// ── Application complete tracker ────────────────────────────────
const row = (o) => Object.assign({ id: 1, first_name: 'Zz', last_name: 'Zztest', notes: '[STATUS:Active]\n', members_json: '[]', ancil_plans_json: '[]' }, o);

test('the tracker stays hidden and unsent until the server has it', () => {
  const w = loadApp(); resetStorage(w); views(w);
  w.eval('_appTrackSupported=false');
  w.dbRowToClient(row({}));
  assert.strictEqual(w.eval('_appTrackSupported'), false);
  assert.ok(!('app_state' in J(w.clientToDbRow({ f_firstName: 'Zz', f_appState: 'complete' }))), 'the live server today never gets it');
  w._renderAppTrack(null);
  assert.strictEqual(w.document.getElementById('appStateField').style.display, 'none');
  const c = w.dbRowToClient(row({ app_state: 'complete', app_reviewed_by: 'zz@example.com', app_reviewed_at: '2026-12-20T15:00:00Z', app_pdf_at: null }));
  assert.strictEqual(w.eval('_appTrackSupported'), true);
  assert.strictEqual(J(w.clientToDbRow({ f_firstName: 'Zz', f_appState: 'complete' })).app_state, 'complete');
  assert.strictEqual(J(w.clientToDbRow({ f_firstName: 'Zz', f_appState: '' })).app_state, null);
  w._renderAppTrack(c);
  assert.strictEqual(w.document.getElementById('appStateField').style.display, '');
  assert.match(w.document.getElementById('appTrackNote').textContent, /^Marked complete by zz@example\.com on .*20.*$/);
});

test('the dashboard lists applications to finish, and a report can filter on the tracker', () => {
  const w = loadApp(); resetStorage(w);
  const cs = [row({ id: 1, app_state: 'needs_completion', app_pdf_at: null }), row({ id: 2, app_state: 'needs_completion', app_pdf_at: '2026-12-01T00:00:00Z' }),
    row({ id: 3, app_state: 'complete', app_pdf_at: '2026-12-01T00:00:00Z' }), row({ id: 4, app_state: null }),
    row({ id: 5, app_state: 'needs_completion', notes: '[STATUS:Cancelled]\n' })].map((r) => w.dbRowToClient(r));
  w.clients = cs; w.eval('clients=window.clients');
  const g = w.dashboardGroups('2026-12-21').find((x) => x.key === 'appfinish');
  assert.deepStrictEqual(J(g.items.map((i) => i.clientId)), [1, 2], 'Active and Pending only, like every card');
  assert.match(g.items[0].detail, /Date of birth.*Health plan/, 'what is left to fill in');
  g.items.forEach((i) => assert.doesNotMatch(i.detail, /PDF/, 'a PDF is optional'));
  const ids = (a) => J(w.runReportSpec({ application: a }).rows.map((r) => r.client._id));
  assert.deepStrictEqual(ids('needs_completion'), [1, 2, 5]);
  assert.deepStrictEqual(ids('complete'), [3]);
  assert.deepStrictEqual(ids('none'), [4]);
  assert.strictEqual(w.reportCell('application', { client: cs[0] }), 'Needs completion');
  assert.strictEqual(w.reportCell('application', { client: cs[2] }), 'Complete (PDF attached)');
});

// ── Payment, and marking complete ───────────────────────────────
const PLAN = (o) => Object.assign({ plan_id: 5, line: 'Health', carrier: 'Zz Blue', plan_name: 'Zz Silver', premium: 0, effective_date: '2027-01-01', plan_year: 2027 }, o);
const FULL = (o) => row(Object.assign({ dob: '1980-01-01', ssn: '••••1111', ssn_last4: '1111', phone: '555-0100', res_address: '1 Zz St', res_zip: '48201', plan_name: 'Zz Silver', plan_carrier: 'Zz Blue',
  health_effective: '2027-01-01', agent: 'Zz Agent', lead_source: 'Zz', status: 'Active', app_state: 'needs_completion', pays_self: false, has_bank: false, members: [], records_v2: true, row_version_hex: '00000000000000AB' }, o));

test('no payment method is asked for when every plan is $0 or the client pays on their own; the list and the page agree', () => {
  const w = loadApp(); resetStorage(w);
  const both = (o) => { const r = FULL(o), c = w.dbRowToClient(r), l = (f) => J(w._needsFrom(f).map((x) => x.label)); const a = l(w._needsFactsFull(r, c)); assert.deepStrictEqual(l(w._needsFactsList(c)), a); return a; };
  assert.deepStrictEqual(both({ plans: [PLAN()] }), []);
  assert.deepStrictEqual(both({ plans: [PLAN(), PLAN({ line: 'Dental', plan_name: '', carrier: '', premium: null })] }), [], 'dental waived is not a bill');
  assert.deepStrictEqual(both({ plans: [PLAN(), PLAN({ line: 'Dental', premium: 25, removed_at: '2026-01-01' })] }), [], 'a removed plan is not a bill');
  const asks = ['Payment method'];
  assert.deepStrictEqual(both({ plans: [PLAN({ premium: null })] }), asks, 'a blank premium is not known to be $0');
  assert.deepStrictEqual(both({ plans: [PLAN(), PLAN({ line: 'Dental', premium: 25 })] }), asks, 'the dental plan is a bill');
  assert.deepStrictEqual(both({ plans: [PLAN({ premium: 170 })] }), asks);
  assert.deepStrictEqual(both({ plans: [PLAN({ premium: 170 })], pays_self: true }), []);
});

test('"pays on their own" is shown and sent only when the server has it', () => {
  const w = loadApp(); resetStorage(w); views(w);
  w.document.body.insertAdjacentHTML('beforeend', '<div id="paysSelfField"><input type="checkbox" id="f_paysSelf"></div>');
  const box = w.document.getElementById('f_paysSelf'), wrap = w.document.getElementById('paysSelfField');
  w.eval('_paysSelfSupported=false'); w._syncContactFields();
  assert.strictEqual(wrap.style.display, 'none');
  assert.ok(!('pays_self' in J(w.clientToDbRow({ f_firstName: 'Zz', f_paysSelf: true }))));
  const c = w.dbRowToClient(FULL({ plans: [PLAN({ premium: 170 })], pays_self: true }));
  w._syncContactFields();
  assert.strictEqual(wrap.style.display, '');
  assert.strictEqual(J(w.clientToDbRow({ f_paysSelf: true })).pays_self, 1);
  assert.strictEqual(J(w.clientToDbRow({ f_paysSelf: false })).pays_self, 0, 'unticking is saved');
  assert.ok(!('pays_self' in J(w.clientToDbRow({ f_firstName: 'Zz' }))), 'a screen without the box leaves it alone');
  box.checked = !!c.f_paysSelf;
  assert.strictEqual(w.getFormData().f_paysSelf, true);
  stub(w, { loadClientDocs: () => {}, loadClientAudit: () => {} });
  const page = (o) => { w.renderRecordView(FULL(o)); return w.document.getElementById('viewRecord').textContent; };
  assert.match(page({ plans: [PLAN({ premium: 170 })], pays_self: true }), /Client pays the bill on their own/);
  assert.match(page({ plans: [PLAN()] }), /\$0 premium, nothing to pay/);
});

test('Mark complete shows only when nothing is missing, sends one field with the version on screen, and says why when it fails', async () => {
  const w = loadApp(); resetStorage(w); views(w);
  const view = w.document.getElementById('viewRecord'), sent = [], opened = [], said = [];
  let answer = () => resp(200, { row_version: 'x' });
  stub(w, { fetch: (u, o) => { sent.push(JSON.parse(o.body)); return answer(); }, loadClients: () => {}, openRecordView: (id) => opened.push(id), loadClientDocs: () => {}, loadClientAudit: () => {}, toast: (m) => said.push(m) });
  const show = (o) => { const r = FULL(o); w.renderRecordView(r); view.style.display = ''; w.__r = r; w.eval('editingId=1;_recordViewRow=window.__r'); return view.querySelector('[data-app-complete]'); };
  assert.strictEqual(show({ plans: [PLAN({ premium: 170 })] }), null, 'payment is still missing');
  assert.strictEqual(show({ plans: [PLAN()], app_state: 'complete' }), null);
  assert.strictEqual(show({ plans: [PLAN()], app_state: null }), null, 'not tracked');
  let b = show({ plans: [PLAN()] });
  b.click(); await tick(); await tick(); await tick();
  assert.deepStrictEqual(sent, [{ id: 1, expected_version: '00000000000000AB', app_state: 'complete' }]);
  assert.deepStrictEqual(opened, [1]);
  answer = () => resp(409, { error: 'This client was changed by someone else.' });
  b = show({ plans: [PLAN()] });
  b.click(); await tick(); await tick(); await tick(); await tick();
  assert.strictEqual(opened.length, 1);
  assert.strictEqual(b.disabled, false);
  assert.match(said[said.length - 1], /changed by someone else/);
});

test('without the tracker the dashboard has no such card', () => {
  const w = loadApp(); resetStorage(w);
  w.eval('_appTrackSupported=false');
  w.eval('clients=[]');
  assert.ok(!w.dashboardGroups('2026-12-21').some((g) => g.key === 'appfinish'));
});

test('a task list just read is not read again on the next visit', async () => {
  const w = loadApp(); resetStorage(w); views(w);
  let n = 0;
  stub(w, { fetch: () => { n++; return resp(200, []); }, renderTodos: () => {}, _dashRefresh: () => {}, loadClients: () => {}, renderCarriers: () => {}, wireCopyableFields: () => {} });
  w.eval('_apiToken="fake";_lastTasksFetch=0;_lastClientsFetch=Date.now();');
  await w.loadTasksAPI();
  w._doShowView('todo');
  assert.strictEqual(n, 1);
});

test('usage tracking is the pinned copy, and the addresses it reports carry no record numbers or queries', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /<script src="vendor\/ai-2\.8\.18\.min\.js" integrity="sha384-[A-Za-z0-9+/=]{64}"><\/script>/);
  assert.ok(!/js\.monitor\.azure\.com\/scripts/.test(html), 'not the self-updating copy');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'vendor', 'ai-2.8.18.min.js')));
  const src = html.match(/var strip=function\(u\)\{[^\n]*\};/)[0];
  const strip = new Function(src + ' return strip;')();
  assert.strictEqual(strip('https://x.example/api/health-clients/7?masked=1'), 'https://x.example/api/health-clients/{id}');
  assert.strictEqual(strip('GET /api/tasks/12/done'), 'GET /api/tasks/{id}/done');
  assert.strictEqual(strip('http://localhost:4280/#/client/10'), 'http://localhost:4280/');
  assert.strictEqual(strip('/api/v2/documents'), '/api/v2/documents');
});
