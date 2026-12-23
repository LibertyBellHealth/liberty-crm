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

test('two quick settings changes go out one after the other, the second against the first one\'s result', async () => {
  const w = loadApp(); resetStorage(w);
  w.eval('_apiToken="fake"; _settingsPushInFlight=0;');
  const posts = [], toasts = [];
  let release;
  stub(w, { toast: (m) => toasts.push(m), fetch: (u, o) => {
    if (!(o && o.method === 'POST')) return resp(200, { agents: ['Zzann'] });
    const b = JSON.parse(o.body); posts.push(b);
    if (posts.length === 1) return new Promise((r) => { release = () => r({ ok: true, status: 200, json: () => Promise.resolve({}) }); });
    return resp(200, {});
  } });
  await w.loadSettingsAPI();
  w.localStorage.setItem('crm_agents', JSON.stringify(['Zzann', 'Zzben']));
  w._pushSettings();
  w.localStorage.setItem('crm_agents', JSON.stringify(['Zzann', 'Zzben', 'Zzcal']));
  w._pushSettings();
  await tick();
  assert.strictEqual(posts.length, 1, 'the second waits');
  release(); for (let i = 0; i < 6; i++) await tick();
  assert.strictEqual(posts.length, 2);
  assert.deepStrictEqual(J(posts[1]._expected.agents), ['Zzann', 'Zzben'], 'measured from what the first saved');
  assert.deepStrictEqual(J(posts[1].agents), ['Zzann', 'Zzben', 'Zzcal']);
  assert.strictEqual(toasts.length, 0);
  assert.strictEqual(w.eval('_settingsPushing'), false);
});

test('a conflict drops the waiting save: the other agent\'s list is what shows', async () => {
  const w = loadApp(); resetStorage(w);
  w.eval('_apiToken="fake"; _settingsPushInFlight=0;');
  let n = 0, release;
  stub(w, { toast: () => {}, fetch: (u, o) => {
    if (!(o && o.method === 'POST')) return resp(200, { agents: ['Zzann'] });
    n++;
    return new Promise((r) => { release = () => r({ ok: false, status: 409, json: () => Promise.resolve({ error: 'x', conflicts: { agents: ['Zzother'] } }) }); });
  } });
  await w.loadSettingsAPI();
  w.localStorage.setItem('crm_agents', JSON.stringify(['Zzann', 'Zzben'])); w._pushSettings();
  w.localStorage.setItem('crm_agents', JSON.stringify(['Zzann', 'Zzcal'])); w._pushSettings();
  release(); for (let i = 0; i < 6; i++) await tick();
  assert.strictEqual(n, 1);
  assert.deepStrictEqual(JSON.parse(w.localStorage.getItem('crm_agents')), ['Zzother']);
});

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
