'use strict';
// Phase 4 slice 1: the dashboard. Every count is its list's length; turning 26/65 looks at every household
// member and names who; "needs information" uses the same rule as the client page. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub } = require('./harness');

const T = '2026-06-15';
function setup(w, rows, todos) {
  resetStorage(w);
  const add = (id, html) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', html); };
  add('viewDashboard', '<div id="viewDashboard"><div id="dashCards"></div><div id="dashList"></div></div>');
  add('reminderBanner', '<div id="reminderBanner"></div>');
  const opened = [];
  stub(w, { editClient: (id) => opened.push(String(id)), showView: () => {}, fmtToday: () => T });
  w.__rows = rows; w.__todos = todos || [];
  w.eval('clients=__rows.map(dbRowToClient);_todos=__todos;_dashOpen=null;_dashSupported=true;');
  return opened;
}
const FULL = { first_name: 'Zzfull', last_name: 'Zztest', dob: '1980-02-03', ssn_last4: '2222', phone: '555', res_address: '1 Zz St', res_zip: '48201',
  plan_name: 'Zz Gold', health_effective: '2026-01-01', has_bank: true, agent: 'Zz Agent', lead_source: 'Datalot', status: 'Active', household: [] };
const row = (id, extra) => Object.assign({ id }, FULL, extra);
const group = (w, key) => JSON.parse(JSON.stringify(w.dashboardGroups(T).find((g) => g.key === key)));

test('each box\'s number is the length of the list it opens', () => {
  const w = loadApp();
  setup(w, [row(1, { status: 'Pending', lead_date: '2026-06-01', plan_name: null }), row(2, { health_effective: '2025-01-01' }),
    row(3, { status: 'Pending', first_name: 'Zzold', lead_date: '2026-05-01', plan_name: null }), row(4, { status: 'Pending', first_name: 'Zznew', lead_date: T, plan_name: null })],
    [{ dbId: 5, task: 'Zz call', due: '2026-06-10', clientId: '1' }, { dbId: 6, task: 'Zz today', due: T }, { dbId: 7, task: 'Zz done', due: '2026-06-01', done: true }]);
  w.renderDashboard();
  const keys = Array.from(w.document.querySelectorAll('[data-dash]')).map((c) => c.getAttribute('data-dash'));
  assert.strictEqual(keys.length, 8);
  for (const k of keys) {
    w.eval('_dashOpen=null;');
    w.document.querySelector('[data-dash="' + k + '"]').click();   // each click redraws the boxes
    const shown = w.document.querySelectorAll('#dashList li').length;
    assert.strictEqual(String(shown), w.document.querySelector('[data-dash="' + k + '"] .dash-num').textContent, k);
  }
  assert.deepStrictEqual(group(w, 'overdue').items.map((i) => i.name), ['Zz call'], 'done tasks are not overdue');
  assert.match(group(w, 'overdue').items[0].detail, /Zzfull Zztest · due 06\/10\/2026/);
  assert.deepStrictEqual(group(w, 'today').items.map((i) => i.name), ['Zz today']);
  assert.deepStrictEqual(group(w, 'pending').items.map((i) => i.detail), ['waiting 45 days', 'waiting 14 days', 'came in today'], 'longest waiting first');
  assert.strictEqual(group(w, 'renew').items.length, 1);
});

test('turning 26 or 65 looks at every household member and names who', () => {
  const w = loadApp();
  setup(w, [row(1, { dob: '1961-09-20', household: [{ first_name: 'Zzkid', last_name: 'Zztest', relation: 'Child', dob: '2000-07-04' }] }),
    row(2, { status: 'Lost', dob: '1961-01-01' })]);
  const t26 = group(w, 'turn26').items, t65 = group(w, 'turn65').items;
  assert.deepStrictEqual(t26.map((i) => i.detail), ['Zzkid Zztest (Child) turns 26 on 07/04/2026']);
  assert.deepStrictEqual(t65.map((i) => i.detail), ['Zzfull Zztest (Applicant) turns 65 on 09/20/2026'], 'a lost client is left out');
  assert.strictEqual(t26[0].clientId, 1, 'opens the household');
});

test('only birthdays still ahead show, soonest first, across New Year', () => {
  const w = loadApp();
  setup(w, [row(1, { dob: '1961-05-24' }), row(2, { dob: '1961-12-10' }), row(3, { dob: '1961-07-01' }), row(4, { dob: '1961-12-30' })]);
  assert.deepStrictEqual(group(w, 'turn65').items.map((i) => i.clientId), [3, 2], 'not one already past, nor one over 6 months away');
  const late = w.eval("dashboardGroups('2025-12-22')").filter((g) => g.key === 'turn65')[0].items;
  assert.deepStrictEqual(Array.from(late, (i) => i.clientId), [1], 'December looks into next year');
});

test('someone with their own Medicare client is listed there, not again in the household', () => {
  const w = loadApp();
  setup(w, [row(1, { dob: '1961-09-20', own_client_id: 9, household: [{ first_name: 'Zzsp', last_name: 'Zztest', dob: '1961-08-01', own_client_id: 10 }, { first_name: 'Zzbro', dob: '1961-08-02' }] }),
    row(9, { dob: '1961-09-20', household_client_id: 1 })]);
  assert.deepStrictEqual(group(w, 'turn65').items.map((i) => [i.clientId, i.detail.split(' ')[0]]), [[1, 'Zzbro'], [9, 'Zzfull']]);
});

test('needs information uses the client page rule; a pending lead with no plan needs only a birthday and contact', () => {
  const w = loadApp();
  setup(w, [row(1), row(2, { has_bank: false, card_last4: '1111' }), row(3, { has_bank: false, ssn_last4: null, agent: '' }),
    row(4, { status: 'Pending', plan_name: null, ssn_last4: null, has_bank: false, dob: null }),
    row(5, { household: [{ first_name: 'Zzkid', dob: '' }] })]);
  const n = group(w, 'needs').items;
  assert.deepStrictEqual(n.map((i) => [i.clientId, i.detail]), [
    [3, 'SSN, Payment method (bank or card), Agent'],
    [4, 'Date of birth'],
    [5, 'Date of birth for Zzkid'],
  ]);
  // The same rule from an opened client gives the same answer.
  const opened = w.dbRowToClient(row(3, { has_bank: false, ssn_last4: null, agent: '' }));
  const full = { ssn: '', account_num: '', card_number: '', members: [], plans: [{ line: 'Health', effective_date: '2026-01-01', plan_year: 2026 }] };
  assert.deepStrictEqual(JSON.parse(JSON.stringify(w._needsInfo(full, opened).map((x) => x.label))), ['SSN', 'Payment method (bank or card)', 'Agent']);
});

test('clicking a client opens it; the clients page banner shows the same numbers', () => {
  const w = loadApp();
  const soon = w._monthsAhead(w.fmtToday(), 2);   // the page uses today's date
  const opened = setup(w, [row(9, { health_effective: '2025-01-01', household: [{ first_name: 'Zzkid', dob: (+soon.slice(0, 4) - 26) + soon.slice(4, 8) + '15' }] })]);
  w.renderDashboard();
  w.document.querySelector('[data-dash="turn26"]').click();
  w.document.querySelector('#dashList a').click();
  assert.deepStrictEqual(opened, ['9']);
  w.renderReminderBanner();
  const b = w.document.getElementById('reminderBanner').textContent;
  assert.match(b, /1 · still to renew for 2026/);
  assert.match(b, /1 · turning 26 soon/);
});

test('names and task text are escaped', () => {
  const w = loadApp();
  setup(w, [row(1, { first_name: 'Zz<img src=x>', status: 'Pending', plan_name: null, dob: null })], [{ dbId: 1, task: '<b>x</b>', due: '2026-01-01' }]);
  w.renderDashboard();
  for (const k of ['needs', 'overdue']) {
    w.eval('_dashOpen=null;');
    w.document.querySelector('[data-dash="' + k + '"]').click();
    assert.ok(!w.document.querySelector('#dashList img, #dashList li b b'), k);
  }
});

test('an older server (no household in the list) keeps the clients page and its old banner', () => {
  const w = loadApp();
  setup(w, [row(1, { health_effective: '2025-01-01' })]);
  const views = [];
  stub(w, { showView: (v) => { views.push(v); w.document.getElementById('viewDashboard').style.display = v === 'dashboard' ? '' : 'none'; } });
  if (!w.document.getElementById('navDashboard')) w.document.body.insertAdjacentHTML('beforeend', '<button id="navDashboard"></button>');
  w.document.getElementById('viewDashboard').style.display = '';
  w._setDashSupported(false);
  assert.deepStrictEqual(views, ['clients']);
  assert.strictEqual(w.document.getElementById('navDashboard').style.display, 'none');
  w.renderReminderBanner();
  assert.match(w.document.getElementById('reminderBanner').innerHTML, /quickFilterYear/, 'the old banner');
  w._setDashSupported(true);
  assert.strictEqual(w.document.getElementById('navDashboard').style.display, '');
  w.renderReminderBanner();
  assert.match(w.document.getElementById('reminderBanner').innerHTML, /openDashboardGroup/);
});

test('loading the client list decides it from what the server sends', async () => {
  const w = loadApp();
  setup(w, []);
  if (!w.document.getElementById('navDashboard')) w.document.body.insertAdjacentHTML('beforeend', '<button id="navDashboard"></button>');
  const serve = (rows) => stub(w, { fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(rows) }),
    renderClientTable: () => {}, renderReportCards: () => {}, refreshReferrerDatalist: () => {}, renderSidebarRecent: () => {}, routeFromHash: () => {} });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  serve([{ id: 1, first_name: 'Zzold' }]);
  w.loadClients(); for (let i = 0; i < 6; i++) await tick();
  assert.strictEqual(w.eval('_dashSupported'), false, 'older server');
  serve([{ id: 1, first_name: 'Zznew', household: [] }]);
  w.loadClients(); for (let i = 0; i < 6; i++) await tick();
  assert.strictEqual(w.eval('_dashSupported'), true);
});

test('switching pages hides the dashboard (the real page switcher)', () => {
  const w = loadApp();
  resetStorage(w);
  const ids = w.eval('VIEWS').concat(['viewDashboard']);
  if (!w.document.querySelector('.main')) w.document.body.insertAdjacentHTML('beforeend', '<div class="main"></div>');
  ids.forEach((id) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', '<div id="' + id + '"></div>'); });
  w.document.getElementById('viewDashboard').style.display = '';
  w.eval('_setDashSupported(false)');
  assert.strictEqual(w.document.getElementById('viewDashboard').style.display, 'none', 'older server: clients page only');
  assert.strictEqual(w.document.getElementById('viewClients').style.display, 'block');
  w.eval('_setDashSupported(true); showView("dashboard"); showView("clients")');
  assert.strictEqual(w.document.getElementById('viewDashboard').style.display, 'none');
});
