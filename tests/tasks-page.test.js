'use strict';
// The Tasks page against a small stand-in for the server that keeps versions the way the real one does
// (the real one is checked in crm-backend's bench). Uses the page's own markup. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { loadApp, resetStorage, stub, confirmOk } = require('./harness');

const T = '2026-06-15';   // a Monday
const page = new JSDOM(fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8')).window.document;
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };

function setup(tasks, now) {
  const w = loadApp(); resetStorage(w);
  const d = w.document;
  ['viewTodo', 'taskPanel', 'taskUndo', 'todoListContainer', 'todoTaskInput', 'todoClientInput', 'todoDueInput', 'todoAssignInput', 'taskWho'].forEach((id) => { let e; while ((e = d.getElementById(id))) e.remove(); });
  ['viewTodo', 'taskPanel', 'taskUndo'].forEach((id) => d.body.appendChild(d.importNode(page.getElementById(id), true)));
  d.getElementById('viewTodo').style.display = 'block';
  const srv = { log: [], rows: [], v: 1, calls: [], fail: null, lose: false, by: 'zza@example.com' };
  const stamp = () => String(srv.v++).padStart(16, '0');
  const KEYS = { text: 'task_text', note: 'note', due: 'due_date', time: 'due_time', priority: 'priority', waiting_on: 'waiting_on', assigned_to: 'assigned_to', client_id: 'client_id' };
  srv.put = (row, b) => {
    Object.keys(b).forEach((k) => { if (KEYS[k]) row[KEYS[k]] = b[k] === '' ? null : b[k]; });
    if ('done' in b) { row.done_at = b.done ? '2026-06-15T15:00:00.000Z' : null; row.done_by = b.done ? srv.by : null; }
    if ('deleted' in b) { row.deleted_at = b.deleted ? '2026-06-15T15:00:00.000Z' : null; row.deleted_by = b.deleted ? srv.by : null; }
    row.version = stamp(); return row;
  };
  srv.add = (b) => { const row = srv.put({ id: srv.rows.length + 1, priority: 'normal', created_at: '2026-06-01T12:00:00Z', created_by: 'zza@example.com' }, b); srv.rows.push(row); return row; };
  (tasks || []).forEach(srv.add);
  const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(JSON.parse(JSON.stringify(body))) });
  const said = [];
  stub(w, { fmtToday: () => T, _taskClockNow: () => now || '10:00', toast: (m) => said.push(m), editClient: (id) => srv.calls.push('open client ' + id), 
    fetch: (url, o) => {
      const p = String(url).split('/api')[1], b = o && o.body ? JSON.parse(o.body) : null;
      srv.calls.push(b ? { p, b } : p);
      if (srv.fail) { const f = srv.fail; srv.fail = null; return f(); }
      let res;
      if (p === '/health-tasks' && !b) res = [200, srv.rows.filter((r) => !r.deleted_at && r.done_at !== 'old')];
      else if (p === '/health-tasks-search') res = [200, { more: false, tasks: srv.rows.filter((r) => (b.deleted ? r.deleted_at : r.done_at && !r.deleted_at) && (!b.client_id || String(r.client_id) === String(b.client_id))) }];
      else if (p === '/health-tasks') { const had = srv.rows.find((r) => r.key === b.create_key); const row = had || srv.add(b); row.key = b.create_key; res = [had ? 200 : 201, row]; }
      else {
        const row = srv.rows.find((r) => r.id === Number(p.split('/')[2]));
        const made = /\/call$/.test(p) && srv.log.find((c) => c.key === b.call_key);
        if (made) res = [200, { task: row, contact: made }];
        else if (!row) res = [404, { error: 'gone' }];
        else if (row.version !== b.expected_version) res = [409, { error: 'changed', current: row }];
        else if (/\/call$/.test(p)) {
          const c = { contact_id: srv.log.length + 1, key: b.call_key, client_id: row.client_id, kind: 'Call', direction: 'Out', contacted_at: '2026-06-15T15:00:00.000Z', result: b.result, called: b.called, called_name: b.called_name || null, about: row.task_text, note: b.call_note, created_by: srv.by };
          srv.log.push(c); srv.put(row, b);
          Object.assign(row, { last_at: c.contacted_at, last_kind: 'Call', last_result: c.result, last_called: c.called, last_called_name: c.called_name, last_by: c.created_by });
          res = [201, { task: row, contact: c }];
        } else res = [200, srv.put(row, b)];
      }
      if (srv.lose) { srv.lose = false; return Promise.reject(new TypeError('Failed to fetch')); }
      return reply(res[0], res[1]);
    } });
  w.eval('_teamNames=["Zz Ann","Zz Bob"];_settingsAgents=_teamNames.slice();_me="Zz Ann";_prefs=Object.assign({},_PREF_START);_lists.person=[{id:1,name:"Zz Ann",sign_in:"zza@example.com"},{id:2,name:"Zz Bob",sign_in:"zzb@example.com"}];_whoPick="";_apiToken="t";_tasksState="";_doneOpen=false;_add={};_taskFound=null;_taskPanel=null;_todos=[];' +
    'clients=[{_id:7,f_firstName:"Zzcara",f_lastName:"Zzone",f_phone:"(555) 010-0000",f_dob:"1980-01-02"},{_id:8,f_firstName:"Zztwin",f_lastName:"Zzsame",f_dob:"1980-01-02"},{_id:9,f_firstName:"Zztwin",f_lastName:"Zzsame",f_dob:"1990-01-02"}];');
  const $ = (s) => d.querySelector(s), $$ = (s) => Array.from(d.querySelectorAll(s));
  return { w, d, srv, said, reply, $, $$,
    load: async () => { await w.loadTasksAPI(); w.resetTaskAdd(); await settle(); },
    texts: () => $$('#todoListContainer .task-text').map((e) => e.textContent),
    heads: () => $$('#todoListContainer .task-group-title').map((e) => e.textContent),
    click: async (s) => { const e = typeof s === 'string' ? $(s) : s; assert.ok(e, 'nothing to click: ' + s); e.click(); await settle(); },
    type: (s, v) => { const e = $(s); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); },
    key: (s, k) => $(s).dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })),
    submit: async (s) => { $(s).dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); await settle(); },
    row: (n) => srv.rows[n - 1] };
}

test('one list: Overdue, Today, Coming up, No date; starred first in each; Finished folded at the bottom', async () => {
  const s = setup([{ text: 'Zz old', due: '2026-06-10' }, { text: 'Zz today', due: T }, { text: 'Zz nine', due: T, time: '09:00' }, { text: 'Zz two thirty', due: T, time: '14:30' },
    { text: 'Zz starred', due: T, priority: 'high' }, { text: 'Zz tomorrow', due: '2026-06-16' }, { text: 'Zz day seven', due: '2026-06-22' },
    { text: 'Zz later', due: '2026-06-23' }, { text: 'Zz someday' }, { text: 'Zz finished', due: '2026-01-01', done: true }]);
  await s.load();
  assert.deepStrictEqual(s.heads(), ['Overdue 1', 'Today 4', 'Coming up 3', 'No date 1']);
  assert.deepStrictEqual(s.texts(), ['Zz old', 'Zz starred', 'Zz nine', 'Zz two thirty', 'Zz today', 'Zz tomorrow', 'Zz day seven', 'Zz later', 'Zz someday']);
  assert.deepStrictEqual(s.$$('button.task-when').map((b) => b.textContent), ['5 days overdue', 'Today', '9:00 AM', '2:30 PM', 'Today', 'Tomorrow', 'Mon 06/22', '06/23/2026', 'Set a date']);
  assert.deepStrictEqual(s.$$('.task-when.late').map((b) => b.textContent), ['5 days overdue', '9:00 AM'], 'a time that has passed is late');
  assert.strictEqual(s.$('[data-task-fold]').textContent, 'Finished 1');
  await s.click('[data-task-fold]');
  assert.strictEqual(s.texts().pop(), 'Zz finished');
  await s.click('[data-task-fold]'); assert.ok(!s.texts().includes('Zz finished'));
  const g = JSON.parse(JSON.stringify(s.w.dashboardGroups(T)));
  assert.strictEqual(g.find((x) => x.key === 'overdue').items.length + g.find((x) => x.key === 'today').items.length, 5, 'the dashboard agrees');
});

test('a star puts a task first in its group, on the row and in the details', async () => {
  const s = setup([{ text: 'Zz one', due: T }, { text: 'Zz two', due: T, priority: 'low' }]); await s.load();
  assert.deepStrictEqual(s.texts(), ['Zz two', 'Zz one']);
  await s.click('[data-task-star="1"]');
  assert.strictEqual(s.row(1).priority, 'high'); assert.deepStrictEqual(s.texts(), ['Zz one', 'Zz two']);
  assert.strictEqual(s.$('[data-task-star="1"]').getAttribute('aria-pressed'), 'true');
  await s.click('[data-task-star="1"]'); assert.strictEqual(s.row(1).priority, 'normal');
  await s.click('[data-task-open="2"]'); await s.click('[data-panel-star]');
  assert.strictEqual(s.$('[data-panel-star]').getAttribute('aria-pressed'), 'true');
  await s.submit('#taskPanel form'); assert.strictEqual(s.row(2).priority, 'high');
});

test('a click anywhere on a row opens it, and the open one stands out', async () => {
  const s = setup([{ text: 'Zz one', due: T }, { text: 'Zz two', due: T }]); await s.load();
  await s.click('[data-task-row="1"] .task-meta');
  assert.strictEqual(s.$('#tpTask').value, 'Zz one');
  assert.deepStrictEqual(s.$$('.task-row.on').map((r) => r.dataset.taskRow), ['1']);
  s.w.renderTodos(); assert.strictEqual(s.$$('.task-row.on').length, 1, 'also after a redraw');
  await s.click('[data-task-close]'); assert.strictEqual(s.$$('.task-row.on').length, 0);
  await s.click('[data-task-when="1"]'); assert.ok(s.$('#taskPanel').hidden, 'its date only opens the date');
  await s.click('[data-task-star="1"]'); await s.click('[data-task-tick="2"]'); assert.ok(s.$('#taskPanel').hidden, 'nor do the star and the circle');
});

test('the day and time are read from the words, and only when it is clear', () => {
  const w = loadApp();   // 2026-06-17 is a Wednesday
  const read = (x) => { const r = w.readTaskLine(x, '2026-06-17'); return [r.task, r.due, r.time]; };
  for (const [text, want] of [
    ['call zzann tomorrow 2pm', ['call zzann', '2026-06-18', '14:00']], ['Tomorow at 9:30 am call Zzann', ['call Zzann', '2026-06-18', '09:30']],
    ['call at 2 tomorrow', ['call', '2026-06-18', '14:00']], ['send forms by Friday', ['send forms', '2026-06-19', '']], ['call wednesday', ['call', '2026-06-24', '']],
    ['next friday lunch', ['lunch', '2026-06-26', '']], ['next week check in', ['check in', '2026-06-24', '']], ['in 2 weeks call back', ['call back', '2026-07-01', '']],
    ['call on 1/5 at noon', ['call', '2027-01-05', '12:00']], ['pay by Dec 31', ['pay', '2026-12-31', '']], ['call 12am', ['call', '', '00:00']],
    ['check 1/1 coverage tomorrow', ['check 1/1 coverage', '2026-06-18', '']], ['call after 3pm', ['call after 3pm', '', '15:00']],
    ['call before friday', ['call before friday', '', '']], ['every monday check mail', ['every monday check mail', '', '']], ['office open 9am-5pm', ['office open 9am-5pm', '', '']],
    ['fix DOB 1/2/1980', ['fix DOB 1/2/1980', '', '']], ['set for 2/30', ['set for 2/30', '', '']], ['meet at 5 locations', ['meet at 5 locations', '', '']], ['', ['', '', '']]]) assert.deepStrictEqual(read(text), want, text);
});

test('typing one line fills the day, time and client, says how it was read, and saves that', async () => {
  const s = setup(); await s.load();
  s.type('#todoTaskInput', 'call zzcara friday 2:15pm');
  assert.deepStrictEqual([s.$('#todoDaySelect').selectedOptions[0].textContent, s.$('#todoTimeInput').value, s.$('#todoClientInput').value], ['Fri 06/19', '14:15', 'Zzcara Zzone']);
  assert.match(s.$('#todoRead').textContent, /Saves as "call zzcara", Friday 06\/19 at 2:15 PM\./);
  await s.submit('#taskAdd');
  assert.deepStrictEqual([s.row(1).task_text, s.row(1).due_date, s.row(1).due_time, String(s.row(1).client_id)], ['call zzcara', '2026-06-19', '14:15', '7']);
  assert.deepStrictEqual(s.said, ['Added for Friday 06/19 at 2:15 PM.']);
  // Rubbing the words out takes the day, time and client back.
  s.type('#todoTaskInput', 'call zzcara tomorrow 2pm'); s.type('#todoTaskInput', 'call');
  assert.deepStrictEqual([s.$('#todoDueInput').value, s.$('#todoTimeInput').value, s.$('#todoClientInput').value, s.$('#todoRead').textContent], [T, '', '', '']);
  // Keep my words: nothing is taken out.
  s.type('#todoTaskInput', 'Zz review monday report'); await s.click('[data-add-keep]'); await s.submit('#taskAdd');
  assert.deepStrictEqual([s.row(2).task_text, s.row(2).due_date], ['Zz review monday report', T]);
  s.type('#todoTaskInput', 'tomorrow 2pm'); await s.submit('#taskAdd');
  assert.strictEqual(s.srv.rows.length, 2, 'a day is not a task'); assert.match(s.said.pop(), /what needs to be done/);
});

test('what was picked by hand wins over the words', async () => {
  const s = setup(); await s.load();
  s.type('#todoDaySelect', '2026-06-22'); s.type('#todoTimeInput', '10:00');
  s.w._taskPickClient(s.$('#todoClientInput'), 9);
  s.type('#todoTaskInput', 'call zzcara tomorrow 2pm'); await s.submit('#taskAdd');
  assert.deepStrictEqual([s.row(1).due_date, s.row(1).due_time, String(s.row(1).client_id)], ['2026-06-22', '10:00', '9']);
  s.type('#todoDaySelect', 'pick'); assert.ok(!s.$('#todoDueInput').hidden);
  s.type('#todoDueInput', '2026-07-04'); s.type('#todoTaskInput', 'Zz x'); await s.submit('#taskAdd');
  assert.strictEqual(s.row(2).due_date, '2026-07-04'); assert.ok(s.$('#todoDueInput').hidden, 'ready for the next one');
  s.type('#todoDaySelect', ''); s.type('#todoTaskInput', 'Zz y'); await s.submit('#taskAdd'); assert.strictEqual(s.row(3).due_date, null);
});

test('a client is never guessed: a shared name asks which, and an everyday word is not a name', async () => {
  const s = setup(); s.w.eval('clients.push({_id:10,f_firstName:"Bill",f_lastName:"Zzfour"})'); await s.load();
  s.type('#todoTaskInput', 'call zztwin tomorrow');
  assert.strictEqual(s.$('#todoClientInput').value, '');
  assert.deepStrictEqual(s.$$('[data-add-client]').map((b) => b.textContent), ['Zztwin Zzsame, 01/02/1980', 'Zztwin Zzsame, 01/02/1990']);
  await s.click('[data-add-client="9"]'); await s.submit('#taskAdd');
  assert.strictEqual(String(s.row(1).client_id), '9');
  s.type('#todoTaskInput', 'ask about the bill'); assert.strictEqual(s.$('#todoClientInput').value, '');
  s.type('#todoTaskInput', 'call bill zzfour'); assert.strictEqual(s.$('#todoClientInput').value, 'Bill Zzfour');
  s.type('#todoClientInput', ''); s.type('#todoTaskInput', 'call bill zzfour now'); assert.strictEqual(s.$('#todoClientInput').value, '', 'cleared by hand stays cleared');
});

test("finishing a client's task offers the next one for them, starting tomorrow", async () => {
  const s = setup([{ text: 'Zz call', due: T, client_id: 7 }, { text: 'Zz errand', due: T }, { text: 'Zz two', due: T, client_id: 7 }]); await s.load();
  stub(s.w, { showView: () => {} });
  await s.click('[data-task-tick="2"]'); assert.ok(!s.$('[data-task-next]'), 'no client, nothing to follow up');
  await s.click('[data-task-tick="1"]'); await s.click('[data-task-next]');
  assert.deepStrictEqual([s.$('#todoClientInput').value, s.$('#todoDueInput').value], ['Zzcara Zzone', '2026-06-16']);
  assert.ok(s.$('#taskUndo').hidden);
  s.type('#todoTaskInput', 'Zz check in'); await s.submit('#taskAdd');
  assert.deepStrictEqual([s.row(4).task_text, s.row(4).due_date, String(s.row(4).client_id)], ['Zz check in', '2026-06-16', '7']);
  s.type('#todoTaskInput', 'Zz half typed');
  await s.click('[data-task-open="3"]'); await s.click('[data-task-finish]');
  assert.match(s.$('#taskUndo').textContent, /Task done\. Undo ?Add a follow-up/);
  await s.click('[data-task-next]'); assert.strictEqual(s.$('#todoTaskInput').value, 'Zz half typed', 'what was being typed is kept');
});

test('an empty list is only called empty once it has loaded, and a failed load can be tried again', async () => {
  const s = setup([{ text: 'Zz one', due: T }]);
  s.w.renderTodos();
  assert.match(s.$('#todoListContainer').textContent, /Loading tasks/);
  s.srv.fail = () => s.reply(500, { error: 'down' });
  await s.load();
  assert.match(s.$('#todoListContainer').textContent, /could not be loaded/);
  await s.click('[data-task-retry-load]');
  assert.deepStrictEqual(s.texts(), ['Zz one']);
  assert.strictEqual(s.w.localStorage.getItem('crm_todos'), null, 'nothing is kept on the device');
});

test('adding: starts on me and today, keeps the cursor there, and shows what is already open for the client', async () => {
  const s = setup([{ text: 'Zz call back', due: '2026-06-16', client_id: 7 }]);
  s.w.eval('_whoPick=null'); await s.load();
  assert.deepStrictEqual([s.$('#todoDueInput').value, s.$('#todoAssignInput').value], [T, 'Zz Ann']);
  s.type('#todoTaskInput', 'Zz send forms');
  s.type('#todoClientInput', 'zzca');
  assert.strictEqual(s.$$('#viewTodo [data-task-pick]').length, 1);
  s.key('#todoClientInput', 'Enter');
  assert.strictEqual(s.$('#todoClientInput').value, 'Zzcara Zzone');
  assert.match(s.$('#todoClientNote').textContent, /Already open for Zzcara Zzone: Zz call back \(Tomorrow\)/);
  s.type('#todoDaySelect', '2026-06-22');
  assert.strictEqual(s.$('#todoDueInput').value, '2026-06-22');
  s.type('#todoTimeInput', '14:30');
  await s.submit('#taskAdd');
  const r = s.row(2);
  assert.deepStrictEqual([r.task_text, String(r.client_id), r.due_date, r.due_time, r.assigned_to], ['Zz send forms', '7', '2026-06-22', '14:30', 'Zz Ann']);
  assert.deepStrictEqual(s.said, ['Added for Monday 06/22 at 2:30 PM.']);
  assert.strictEqual(s.d.activeElement.id, 'todoTaskInput');
  assert.deepStrictEqual(['todoTaskInput', 'todoClientInput', 'todoTimeInput', 'todoDueInput'].map((id) => s.$('#' + id).value), ['', '', '', T], 'ready for the next one');
});

test('adding: a typed name links when it is exactly one client; otherwise nothing is saved and nothing typed is lost', async () => {
  const s = setup(); await s.load();
  const go = async (name) => { s.type('#todoTaskInput', 'Zz call'); s.type('#todoClientInput', name); await s.submit('#taskAdd'); };
  await go(' zzcara  ZZONE '); assert.strictEqual(String(s.row(1).client_id), '7');
  await go('Zztwin Zzsame'); await go('Zznobody');
  assert.strictEqual(s.srv.rows.length, 1);
  assert.match(s.said.join(' '), /More than one client.*No client has that name/);
  assert.strictEqual(s.$('#todoTaskInput').value, 'Zz call');
  await go(''); assert.strictEqual(s.row(2).client_id, null);
  s.type('#todoTaskInput', 'Zz x'); s.type('#todoDaySelect', ''); s.type('#todoTimeInput', '09:00'); await s.submit('#taskAdd');
  assert.strictEqual(s.srv.rows.length, 2, 'a time needs a day');
});

test('a new task the server did not take says so; Try again after a lost reply does not add it twice', async () => {
  const s = setup(); await s.load();
  s.srv.lose = true;
  s.type('#todoTaskInput', 'Zz call'); await s.submit('#taskAdd');
  assert.match(s.$('#todoListContainer').textContent, /Not saved/);
  assert.ok(s.$('[data-task-tick]').disabled, 'cannot be finished before it exists');
  const e = new s.w.Event('beforeunload', { cancelable: true }); s.w.dispatchEvent(e);
  assert.ok(e.defaultPrevented, 'leaving the page asks first');
  await s.w.loadTasksAPI(); await settle();
  await s.click('[data-task-again]');
  assert.strictEqual(s.srv.rows.length, 1);
  assert.ok(!/Not saved/.test(s.$('#todoListContainer').textContent));
  s.srv.fail = () => s.reply(500, { error: 'down' });
  s.type('#todoTaskInput', 'Zz two'); await s.submit('#taskAdd');
  await s.click('[data-task-drop]');
  assert.strictEqual(s.srv.rows.length, 1);
  assert.ok(!s.texts().includes('Zz two'));
});

test('done, date and delete each show Undo, and undo puts it back', async () => {
  const s = setup([{ text: 'Zz call', due: T, time: '14:30' }]); await s.load();
  await s.click('[data-task-tick="1"]');
  assert.ok(s.row(1).done_at); assert.deepStrictEqual(s.texts(), []);
  assert.match(s.$('#taskUndo').textContent, /Task done\. Undo/);
  await s.click('[data-task-undo]');
  assert.strictEqual(s.row(1).done_at, null); assert.deepStrictEqual(s.texts(), ['Zz call']); assert.ok(s.$('#taskUndo').hidden);
  await s.click('[data-task-when="1"]');
  await s.click('#taskWhenPop [data-task-day="2026-06-16"]');
  assert.deepStrictEqual([s.row(1).due_date, s.row(1).due_time], ['2026-06-16', '14:30'], 'the time comes along');
  assert.match(s.$('#taskUndo').textContent, /Moved to tomorrow at 2:30 PM\./);
  await s.click('[data-task-undo]');
  assert.strictEqual(s.row(1).due_date, T);
  await s.click('[data-task-open="1"]'); await s.click('[data-task-delete]');
  assert.ok(s.row(1).deleted_at); assert.ok(s.$('#taskPanel').hidden);
  await s.click('[data-task-undo]');
  assert.strictEqual(s.row(1).deleted_at, null); assert.deepStrictEqual(s.texts(), ['Zz call']);
});

test('an undo never touches what someone else changed afterwards', async () => {
  const s = setup([{ text: 'Zz call', due: T }]); await s.load();
  await s.click('[data-task-when="1"]'); await s.click('#taskWhenPop [data-task-day="2026-06-16"]');
  s.srv.by = 'zzb@example.com'; s.srv.put(s.row(1), { assigned_to: 'Zz Bob' });
  await s.click('[data-task-undo]');
  assert.deepStrictEqual([s.row(1).due_date, s.row(1).assigned_to], ['2026-06-16', 'Zz Bob']);
  assert.match(s.said.join(' '), /Not undone/);
  assert.strictEqual(s.w._todos[0].due, '2026-06-16', 'the screen shows the latest');
});

test('a change that does not save is put back; someone else\'s newer change is shown instead', async () => {
  const s = setup([{ text: 'Zz call', due: T }]); await s.load();
  s.srv.fail = () => s.reply(500, { error: 'down' });
  await s.click('[data-task-tick="1"]');
  assert.strictEqual(s.w._todos[0].done, false); assert.match(s.said.pop(), /Not saved: down/);
  s.srv.put(s.row(1), { text: 'Zz call and fax' });
  await s.click('[data-task-tick="1"]');
  assert.strictEqual(s.row(1).done_at || null, null); assert.deepStrictEqual(s.texts(), ['Zz call and fax']); assert.match(s.said.pop(), /Someone else changed/);
  s.srv.rows.length = 0;
  await s.click('[data-task-tick="1"]');
  assert.deepStrictEqual(s.texts(), []); assert.match(s.said.pop(), /no longer here/);
});

test('two quick changes go one after the other, each on the version before it', async () => {
  const s = setup([{ text: 'Zz call', due: T }]); await s.load();
  s.w.toggleTodo(1); s.w.toggleTodo(1); await settle();
  const sent = s.srv.calls.filter((c) => c.b);
  assert.deepStrictEqual(sent.map((c) => c.b.done), [true, false]);
  assert.notStrictEqual(sent[0].b.expected_version, sent[1].b.expected_version);
  assert.strictEqual(s.w._todos[0].done, false);
});

test('a list that was read before a save finished does not undo it on screen', async () => {
  const s = setup([{ text: 'Zz call', due: T }]); await s.load();
  const before = JSON.parse(JSON.stringify(s.srv.rows)); let answer;
  s.srv.fail = () => new Promise((r) => { answer = () => r({ ok: true, status: 200, json: () => Promise.resolve(before) }); });
  const loading = s.w.loadTasksAPI();
  await s.click('[data-task-tick="1"]');
  answer(); await loading; await settle();
  assert.strictEqual(s.w._todos[0].done, true);
});

test('the panel changes every field, sends only what changed, and says who added it', async () => {
  const s = setup([{ text: 'Zz call', due: T, client_id: 7 }]); await s.load();
  await s.click('[data-task-open="1"]');
  assert.match(s.$('#taskPanel').textContent, /Added 06\/01\/2026 by Zz Ann/);
  assert.strictEqual(s.$('#taskPanel a[href^="tel:"]').getAttribute('href'), 'tel:5550100000');
  s.type('#tpWait', 'Carrier'); s.type('#tpDue', ''); await s.submit('#taskPanel form');
  assert.match(s.$('.tp-note').textContent, /follow up/); assert.ok(!s.srv.calls.some((c) => c.b));
  s.type('#tpDue', '2026-06-18'); s.type('#tpNote', 'Zz note'); s.type('#tpWho', 'Zz Bob'); await s.click('[data-panel-star]');
  await s.submit('#taskPanel form');
  const sent = s.srv.calls.filter((c) => c.b).pop().b; delete sent.expected_version;
  assert.deepStrictEqual(sent, { due: '2026-06-18', waiting_on: 'Carrier', assigned_to: 'Zz Bob', priority: 'high', note: 'Zz note' });
  assert.ok(s.$('#taskPanel').hidden);
  assert.match(s.$('.task-meta').textContent, /Zzcara Zzone.*Waiting on the carrier.*Zz Bob.*Has notes/);
  await s.click('.task-client'); assert.ok(s.srv.calls.includes('open client 7'));
});

test('the panel keeps what was typed when someone else saved first, and shows theirs', async () => {
  const s = setup([{ text: 'Zz call', due: T }]); await s.load();
  await s.click('[data-task-open="1"]');
  s.type('#tpDue', '2026-06-18'); s.type('#tpNote', 'Zz mine');
  s.srv.put(s.row(1), { due: '2026-06-20', assigned_to: 'Zz Bob' });
  await s.submit('#taskPanel form');
  assert.match(s.$('.tp-note').textContent, /Someone else changed this task.*Theirs: Day 06\/20\/2026\./);
  assert.deepStrictEqual([s.$('#tpDue').value, s.$('#tpNote').value, s.$('#tpWho').value], ['2026-06-18', 'Zz mine', 'Zz Bob']);
  assert.strictEqual(s.row(1).due_date, '2026-06-20', 'nothing written yet');
  await s.submit('#taskPanel form');
  assert.deepStrictEqual([s.row(1).due_date, s.row(1).note, s.row(1).assigned_to], ['2026-06-18', 'Zz mine', 'Zz Bob']);
  await s.click('[data-task-open="1"]');
  s.type('#tpNote', 'Zz more'); s.srv.put(s.row(1), { deleted: true });
  await s.submit('#taskPanel form');
  assert.match(s.$('.tp-note').textContent, /deleted this task.*bring the task back/);
  await s.submit('#taskPanel form');
  assert.deepStrictEqual([s.row(1).deleted_at, s.row(1).note], [null, 'Zz more']);
});

test('closing the panel with unsaved typing asks first; a failed save keeps it', async () => {
  const s = setup([{ text: 'Zz call', due: T }, { text: 'Zz other', due: T }]); await s.load();
  await s.click('[data-task-open="1"]');
  s.type('#tpNote', 'Zz typed');
  s.srv.fail = () => s.reply(500, { error: 'down' });
  await s.submit('#taskPanel form');
  assert.match(s.$('.tp-note').textContent, /Not saved: down/); assert.strictEqual(s.$('#tpNote').value, 'Zz typed');
  await s.click('[data-task-open="2"]');
  assert.strictEqual(s.$('#tpTask').value, 'Zz call', 'still on the first task');
  confirmOk(s.w); await settle();
  assert.strictEqual(s.$('#tpTask').value, 'Zz other');
  s.key('#tpTask', 'Escape');
  assert.ok(s.$('#taskPanel').hidden, 'nothing typed: Escape closes it');
});

test('Mark done in the panel saves what was typed with it', async () => {
  const s = setup([{ text: 'Zz call', due: T }]); await s.load();
  await s.click('[data-task-open="1"]'); s.type('#tpNote', 'Zz left message');
  await s.click('[data-task-finish]');
  assert.strictEqual(s.row(1).note, 'Zz left message'); assert.ok(s.row(1).done_at);
  assert.strictEqual(s.srv.calls.filter((c) => c.b).length, 1, 'in one save');
});

test('deleted and older finished tasks can be found and brought back', async () => {
  const s = setup([{ text: 'Zz gone', due: T, deleted: true }, { text: 'Zz old', done: true }]); s.row(2).done_at = 'old';
  await s.load();
  await s.click('[data-task-fold]'); assert.deepStrictEqual(s.texts(), []);
  s.type('#taskSearch', 'zz');
  await s.click('[data-task-find="deleted"]'); assert.deepStrictEqual(s.texts(), ['Zz gone']);
  assert.strictEqual(s.srv.calls.filter((c) => c.p === '/health-tasks-search').pop().b.text, 'zz');
  await s.click('[data-task-restore="1"]');
  assert.strictEqual(s.row(1).deleted_at, null); assert.deepStrictEqual(s.texts(), ['Zz gone']);
  await s.click('[data-task-find="done"]'); assert.deepStrictEqual(s.texts(), ['Zz gone', 'Zz old']);
  await s.click('[data-task-tick="2"]'); assert.strictEqual(s.row(2).done_at, null);
  s.type('#taskSearch', ''); await s.click('[data-task-fold]'); assert.deepStrictEqual(s.texts(), ['Zz gone', 'Zz old']);
});

test('whose tasks and search both apply to the list and its counts', async () => {
  const s = setup([{ text: 'Zz a', due: T, assigned_to: 'Zz Ann' }, { text: 'Zz b', due: T, assigned_to: 'Zz Bob', priority: 'high' }, { text: 'Zz c', due: T, client_id: 7 }]); await s.load();
  s.w.setTaskWho('Zz Ann'); assert.deepStrictEqual(s.texts(), ['Zz c', 'Zz a'], 'one nobody has shows on your own list');
  s.w.setTaskWho('Zz Bob'); assert.deepStrictEqual(s.texts(), ['Zz b']);
  s.w.setTaskWho('-'); assert.deepStrictEqual(s.texts(), ['Zz c']);
  s.w.setTaskWho('');
  s.type('#taskSearch', 'zzcara'); assert.deepStrictEqual(s.texts(), ['Zz c'], 'found by the client');
  assert.deepStrictEqual(s.heads(), ['Today 1']);
  assert.ok(s.w.eval('_KEEP_ON_SIGNOUT').test('lch_task_who'));
});

test('a client\'s page lists their tasks, open first, with the same controls', async () => {
  const s = setup([{ text: 'Zz theirs', due: T, client_id: 7 }, { text: 'Zz finished', done: true, client_id: 7 }, { text: 'Zz other', client_id: 8 }]); await s.load();
  s.d.body.insertAdjacentHTML('beforeend', '<div id="zzhost"><div id="viewForm"><div class="form-card"><div class="form-actions"></div></div></div></div>');
  s.w.eval('editingId=7'); s.w.renderClientTodos('7');
  const list = () => s.$$('#clientTodoSection .task-text').map((e) => e.textContent);
  assert.deepStrictEqual(list(), ['Zz theirs', 'Zz finished']);
  await s.click('#clientTodoSection [data-task-tick="1"]');
  assert.ok(s.row(1).done_at); assert.ok(s.$('#clientTodoSection [data-task-tick="1"]').checked);
  s.w.eval('_formDirty=false'); s.w._formTyped({ target: s.$('#clientTodoSection input') });
  assert.strictEqual(s.w.eval('_formDirty'), false, 'a tick does not mark the client as unsaved');
  s.w._formTyped({ target: s.$('#viewForm') }); assert.strictEqual(s.w.eval('_formDirty'), true); s.w.eval('_formDirty=false');
  await s.click('#clientTodoSection [data-task-older]');
  assert.match(s.$('[data-task-old]').textContent, /No older finished tasks/);
  s.d.getElementById('zzhost').remove(); s.w.eval('editingId=null');
});

test('a page left open overnight moves on by itself', async () => {
  const s = setup([{ text: 'Zz tomorrow', due: '2026-06-16' }]); await s.load();
  s.w._taskClock(); assert.deepStrictEqual(s.heads(), ['Coming up 1']);
  stub(s.w, { fmtToday: () => '2026-06-16' });
  s.w._taskClock();
  assert.deepStrictEqual(s.heads(), ['Today 1']); assert.strictEqual(s.$('#todoDueInput').value, '2026-06-16');
});

test('sign-out leaves no task on the page or in memory', async () => {
  const s = setup([{ text: 'Zz call', due: T }]); await s.load();
  await s.click('[data-task-open="1"]'); s.type('#tpNote', 'Zz typed'); s.type('#todoTaskInput', 'Zz half');
  s.w.clearCRMStorage(); s.d.body.classList.remove('signed-out');
  assert.strictEqual(s.w._todos.length, 0); assert.strictEqual(s.$('#taskPanel').innerHTML, ''); assert.strictEqual(s.$('#todoTaskInput').value, '');
  assert.ok(!/Zz call/.test(s.$('#viewTodo').textContent));
});

test('what a task, client or agent is called is shown as typed, never run', async () => {
  const s = setup([{ text: '<img src=x>', note: '</textarea><img src=x>', due: T, assigned_to: '<b>z</b>', waiting_on: '<i>w</i>', client_id: 7 }]);
  s.w.eval('clients[0].f_firstName="<u>c</u>";clients[0].f_phone="<u>1</u>"');
  await s.load(); await s.click('[data-task-open="1"]'); s.type('#todoClientInput', '<u>');
  assert.ok(!s.$('#viewTodo img,#viewTodo b,#viewTodo i,#viewTodo u,#taskPanel img,#taskPanel b,#taskPanel i,#taskPanel u'));
  assert.deepStrictEqual(s.texts(), ['<img src=x>']); assert.strictEqual(s.$('#tpNote').value, '</textarea><img src=x>');
});

test('tasks still on this device from before are moved to the server; only the ones it took are removed', async () => {
  const s = setup();
  s.w.localStorage.setItem('crm_todos', JSON.stringify([{ id: 1, task: 'Zz one', due: '2026-09-10', priority: 'high', clientId: '7' }, { id: 2, task: 'Zz two', done: true }]));
  s.srv.fail = () => s.reply(500, { error: 'down' });
  await s.w.migrateLegacyTodos();
  assert.deepStrictEqual(JSON.parse(s.w.localStorage.getItem('crm_todos')).map((t) => t.task), ['Zz one']);
  assert.match(s.said.join(' '), /still only on this device/);
  s.w.clearCRMStorage(); s.d.body.classList.remove('signed-out');
  assert.ok(s.w.localStorage.getItem('crm_todos'), 'a sign-out spares the only copy');
  await s.w.migrateLegacyTodos();
  assert.strictEqual(s.w.localStorage.getItem('crm_todos'), null);
  assert.deepStrictEqual(s.srv.rows.map((r) => [r.task_text, !!r.done_at]), [['Zz two', true], ['Zz one', false]]);
});

// ── After a call ──
const CALL = (s, r) => s.click('#tpCall [data-call-result="' + r + '"]');
const pick = (s, sel, v) => { const e = s.$(sel); e.value = v; e.dispatchEvent(new s.w.Event('change', { bubbles: true })); };

test('no answer: one press logs it on the client and moves the task two days; undo moves the task back and keeps the call', async () => {
  const s = setup([{ text: 'Zz call', due: T, time: '14:30', client_id: 7 }, { text: 'Zz also theirs', due: T, client_id: 7 }]); await s.load();
  await s.click('[data-task-open="1"]');
  assert.match(s.$('#tpCall').textContent, /No contact logged for this client yet.*moves this task to Wednesday 06\/17\./);
  await CALL(s, 'No answer');
  assert.deepStrictEqual(s.srv.log.map((c) => [String(c.client_id), c.result, c.called, c.about, c.note]), [['7', 'No answer', 'Client', 'Zz call', '']]);
  assert.deepStrictEqual([s.row(1).due_date, s.row(1).due_time], ['2026-06-17', '14:30']);
  assert.ok(s.$('#taskPanel').hidden);
  assert.match(s.$('#taskUndo').textContent, /No answer logged\. Moved to Wednesday 06\/17 at 2:30 PM\. Undo move/);
  await s.click('[data-task-undo]');
  assert.strictEqual(s.row(1).due_date, T); assert.strictEqual(s.srv.log.length, 1);
  assert.match(s.said.pop(), /stays in the contact log/);
  await s.click('[data-task-open="2"]');
  assert.match(s.$('#tpCall').textContent, /Last contact 06\/15\/2026: call, no answer, by Zz Ann\./, 'seen from their other task too');
});

test('a day picked in the panel is used instead, and other edits are saved with the call', async () => {
  const s = setup([{ text: 'Zz call', client_id: 7 }]); await s.load();
  await s.click('[data-task-open="1"]');
  s.type('#tpDue', '2026-06-19'); s.type('#tpNote', 'Zz note');
  assert.match(s.$('[data-call-hint]').textContent, /Friday 06\/19/);
  await CALL(s, 'Left voicemail');
  assert.deepStrictEqual([s.row(1).due_date, s.row(1).note, s.srv.log[0].result], ['2026-06-19', 'Zz note', 'Left voicemail']);
  assert.strictEqual(s.srv.calls.filter((c) => c.b).length, 1, 'in one save');
});

test('spoke with them: says what is next, then done or a follow-up day', async () => {
  const s = setup([{ text: 'Zz one', due: T, time: '14:30', client_id: 7 }, { text: 'Zz two', due: T, client_id: 7 }]); await s.load();
  await s.click('[data-task-open="1"]'); await CALL(s, 'Spoke');
  s.type('#tpCallNote', ' Zz they will send it ');
  await s.click('[data-call-save]');
  assert.match(s.$('.tp-note').textContent, /Say what is next/);
  s.type('#tpCallDue', '2026-06-20');
  assert.ok(s.$('#tpCall [value=follow]').checked, 'picking a day picks Follow up');
  await s.click('[data-call-save]');
  assert.deepStrictEqual([s.row(1).due_date, s.row(1).due_time, s.srv.log[0].note], ['2026-06-20', null, 'Zz they will send it'], "the old call's time does not follow");
  await s.click('[data-task-open="2"]'); await CALL(s, 'Spoke');
  s.$('#tpCall [value=done]').checked = true; await s.click('[data-call-save]');
  assert.ok(s.row(2).done_at); assert.match(s.$('#taskUndo').textContent, /Call logged\. Task done\. Reopen task/);
  await s.click('[data-task-undo]');
  assert.strictEqual(s.row(2).done_at, null); assert.strictEqual(s.srv.log.length, 2);
});

test('who was called: the carrier when the task waits on it, and a choice when there are two', async () => {
  const s = setup([{ text: 'Zz a', due: T, waiting_on: 'Carrier', client_id: 7 }, { text: 'Zz b', due: T, waiting_on: 'Carrier', client_id: 8 }, { text: 'Zz none', due: T }]);
  s.w.eval('clients[0].plans=[{line:"Health",carrier:"Zz Carrier"},{line:"Dental",carrier:"zz carrier"},{line:"Vision",carrier:"Zz Old",removed_at:"2026-01-01"}];clients[1].plans=[{line:"Health",carrier:"Zz One"},{line:"Dental",carrier:"Zz Two"}]');
  await s.load();
  await s.click('[data-task-open="1"]');
  assert.deepStrictEqual(s.$$('#tpCalled option').map((o) => o.textContent), ['Pick who you called', 'Zzcara Zzone', 'Zz Carrier', 'The Marketplace', 'Someone else']);
  await CALL(s, 'No answer');
  assert.deepStrictEqual([s.srv.log[0].called, s.srv.log[0].called_name], ['Carrier', 'Zz Carrier']);
  await s.click('[data-task-open="2"]'); await CALL(s, 'No answer');
  assert.match(s.$('.tp-note').textContent, /Pick who you called/); assert.strictEqual(s.srv.log.length, 1);
  pick(s, '#tpCalled', 'Client'); await CALL(s, 'No answer'); assert.strictEqual(s.srv.log[1].called, 'Client');
  await s.click('[data-task-open="3"]'); assert.strictEqual(s.$('#tpCall').innerHTML, '', 'no client, no contact log');
});

test('moved to another client during the call: nothing is logged until the agent says who they called', async () => {
  const s = setup([{ text: 'Zz call', due: T, client_id: 7 }]); await s.load();
  await s.click('[data-task-open="1"]'); await CALL(s, 'Spoke'); s.type('#tpCallNote', 'Zz said'); s.$('#tpCall [value=done]').checked = true;
  s.srv.put(s.row(1), { client_id: 8 });
  await s.click('[data-call-save]');
  assert.strictEqual(s.srv.log.length, 0);
  assert.match(s.$('#tpCall').textContent, /now about Zztwin Zzsame\. Pick who you really called/);
  assert.deepStrictEqual([s.$('#tpCalled').value, s.$('#tpCallNote').value], ['', 'Zz said']);
  await s.click('[data-call-save]'); assert.strictEqual(s.srv.log.length, 0, 'still nobody picked');
  pick(s, '#tpCalled', 'Client'); await s.click('[data-call-save]');
  assert.deepStrictEqual([String(s.srv.log[0].client_id), s.srv.log[0].note], ['8', 'Zz said']);
  // The same when the list refreshes by itself with nothing typed.
  s.srv.add({ text: 'Zz next', due: T, client_id: 7 }); await s.load();
  await s.click('[data-task-open="2"]'); s.srv.put(s.row(2), { client_id: 9 }); await s.w.loadTasksAPI(); await settle();
  await CALL(s, 'No answer'); assert.strictEqual(s.srv.log.length, 1);
});

test('a call whose reply was lost is logged once when pressed again; a failed one keeps what was typed', async () => {
  const s = setup([{ text: 'Zz call', due: T, client_id: 7 }]); await s.load();
  await s.click('[data-task-open="1"]');
  s.srv.lose = true; await CALL(s, 'No answer');
  assert.match(s.$('.tp-note').textContent, /Not saved/); assert.ok(!s.$('#taskPanel fieldset').disabled);
  await CALL(s, 'No answer');
  assert.strictEqual(s.srv.log.length, 1); assert.ok(s.$('#taskPanel').hidden);
  await s.click('[data-task-open="1"]'); await CALL(s, 'Spoke'); s.type('#tpCallNote', 'Zz said'); s.$('#tpCall [value=done]').checked = true;
  s.srv.fail = () => s.reply(500, { error: 'down' });
  await s.click('[data-call-save]');
  assert.strictEqual(s.$('#tpCallNote').value, 'Zz said'); assert.strictEqual(s.srv.log.length, 1);
});

test('a half-written call is not lost to Save, another result, or closing', async () => {
  const s = setup([{ text: 'Zz call', due: T, client_id: 7 }]); await s.load();
  await s.click('[data-task-open="1"]'); await CALL(s, 'Spoke'); s.type('#tpCallNote', 'Zz said');
  await s.submit('#taskPanel form'); assert.match(s.$('.tp-note').textContent, /call is not saved yet/);
  await s.click('[data-task-finish]'); await CALL(s, 'No answer');
  assert.ok(!s.srv.calls.some((c) => c.b)); assert.strictEqual(s.$('#tpCallNote').value, 'Zz said');
  await s.click('[data-task-close]'); assert.ok(!s.$('#taskPanel').hidden, 'asks first');
  await s.click('[data-call-cancel]'); assert.ok(!s.$('#tpCallNote'));
  s.type('#tpClient', 'zztw'); await CALL(s, 'No answer');
  assert.match(s.$('.tp-note').textContent, /change of client first/); assert.strictEqual(s.srv.log.length, 0);
});

test("the client's contact log shows the call, who it was with and what it was about, as typed", async () => {
  const s = setup([{ text: 'Zz <b>call</b>', due: T, client_id: 7, waiting_on: 'Marketplace' }]); await s.load();
  s.d.body.insertAdjacentHTML('beforeend', '<div id="rv-contact-log"></div>');
  s.w.eval('editingId=7;_recordViewRow={id:7,contacts:[]};document.getElementById("rv-contact-log").innerHTML=_rvContactLog(_recordViewRow)');
  await s.click('[data-task-open="1"]'); await CALL(s, 'Left voicemail');
  const li = s.$('#rv-contact-log .cl-list li');
  assert.match(li.textContent, /06\/15\/2026 · Call \(outgoing\) · Left voicemail · With the Marketplace · zza@example\.com.*About: Zz <b>call<\/b>/);
  assert.ok(!li.querySelector('.cl-note') && !li.querySelector('.cl-about b'));
  s.w.eval('editingId=null;_recordViewRow=null'); s.d.getElementById('rv-contact-log').remove();
});
