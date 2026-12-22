'use strict';
// Round B: nothing is erased. Deleted clients (restore, type-to-confirm permanent delete), a retry-safe
// new-client save, the form locked while saving, household History, task versions. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, formDom } = require('./harness');

const tick = () => new Promise((r) => setTimeout(r, 0));
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: () => Promise.resolve(body) });
const fs = require('node:fs');
const path = require('node:path');
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const piece = (id) => { const m = PAGE.match(new RegExp('<div id="' + id + '"[\\s\\S]*?\\n    </div>\\n')); return m[0]; };

function form(w, fetchImpl) {
  resetStorage(w); formDom(w);
  const add = (id, html) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', html); };
  add('viewForm', '<div id="viewForm" style="display:block"><div class="form-card"><div class="form-actions"></div></div></div>');
  add('viewRecord', '<div id="viewRecord" style="display:none"></div>');
  w.document.getElementById('viewRecord').style.display = 'none';
  const card = w.document.querySelector('#viewForm .form-card');
  ['f_firstName', 'f_lastName'].forEach((id) => card.appendChild(w.document.getElementById(id)));
  const calls = { posts: [], toasts: [] };
  stub(w, { showView: () => {}, aiTrack: () => {}, addAuditEntry: () => {}, trackRecentRecord: () => {}, loadClients: () => {},
    toast: (m) => calls.toasts.push(String(m)), openRecordView: () => {},
    fetch: (url, opts) => { calls.posts.push(JSON.parse(opts.body)); return fetchImpl(calls.posts.length); } });
  w.eval('clients=[];editingId=null;_formRecords=null;_serverRecords=false;_saveInFlight=false;_recordsStale=false;_fullRecordFailed=false;_fullRecordLoading=false;_moveFrom=null;_createOpId=null;_rowVersion=null;');
  w.document.getElementById('f_firstName').value = 'Zznew';
  w.document.getElementById('f_lastName').value = 'Zztest';
  return calls;
}

test('a new client save carries an id; a retry after a lost answer reuses it; a fresh form gets a new one', async () => {
  const w = loadApp();
  let lose = true;
  const calls = form(w, () => (lose ? Promise.reject(new TypeError('Failed to fetch')) : resp(201, { id: 99, row_version: 'AABBCCDD00000001' })));
  w.saveClient(); await tick(); await tick(); await tick();
  const first = calls.posts[0].op_id;
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  lose = false;
  w.saveClient(); await tick(); await tick(); await tick();
  assert.strictEqual(calls.posts[1].op_id, first, 'the same save, sent again');
  assert.strictEqual(w.eval('_rowVersion'), 'AABBCCDD00000001', 'the version for the next save');
  assert.strictEqual(w.eval('_createOpId'), null);
  w.clearForm();
  w.eval('editingId=null;_recordsStale=false;');
  w.document.getElementById('f_firstName').value = 'Zzother';
  w.saveClient(); await tick(); await tick(); await tick();
  assert.notStrictEqual(calls.posts[2].op_id, first);
});

test('a save the server says was already made tells the agent to check it', async () => {
  const w = loadApp();
  const calls = form(w, () => resp(200, { id: 99, row_version: 'AABBCCDD00000001', repeated: true }));
  w.saveClient(); await tick(); await tick(); await tick();
  assert.ok(calls.toasts.some((t) => /already been saved/.test(t)));
});

test('the form is locked while it saves and unlocked after, whether it worked or not', async () => {
  const w = loadApp();
  let finish;
  form(w, () => new Promise((r) => { finish = r; }));
  const first = w.document.getElementById('f_firstName');
  w.saveClient(); await tick();
  assert.strictEqual(first.disabled, true, 'locked while saving');
  finish({ ok: false, status: 500, headers: { get: () => null }, json: () => Promise.resolve({ error: 'Server error' }) });
  await tick(); await tick(); await tick();
  assert.strictEqual(first.disabled, false, 'unlocked after a failure');
});

test('deleting says the client can be restored', () => {
  const w = loadApp(); resetStorage(w);
  let msg = '';
  stub(w, { showConfirm: (m) => { msg = m; } });
  w.eval('editingId=7;clients=[{_id:7,f_firstName:"Zzann",f_lastName:"Zztest"}];_serverRecords=true;');
  w.deleteClient();
  assert.match(msg, /restore them from Settings → Deleted clients/);
  assert.ok(!/cannot be undone/.test(msg));
  w.eval('_serverRecords=false');
  w.deleteClient();
  assert.match(msg, /cannot be undone/, 'the live server until cleanup night still erases');
});

test('Deleted clients is hidden, and not asked for, on a server without it', async () => {
  const w = loadApp(); const calls = deletedPage(w, ZZ, true);
  w.document.body.insertAdjacentHTML('beforeend', '<div id="deletedClientsSection" style="display:none"></div>');
  w.eval('_serverRecords=false');
  await w.loadDeletedClients();
  assert.strictEqual(calls.reqs.length, 0);
  assert.strictEqual(w.document.getElementById('deletedClientsSection').style.display, 'none');
  w.eval('_serverRecords=true');
  await w.loadDeletedClients();
  assert.strictEqual(w.document.getElementById('deletedClientsSection').style.display, '');
});

function deletedPage(w, list, canRestore) {
  resetStorage(w);
  w.eval('_serverRecords=true');
  w.document.body.insertAdjacentHTML('beforeend', '<div id="deletedClientsList"></div>' + piece('purgeModal'));
  const calls = { reqs: [], toasts: [] };
  stub(w, { toast: (m) => calls.toasts.push(String(m)), loadClients: () => {},
    fetch: (url, opts) => { calls.reqs.push({ url: String(url), method: (opts && opts.method) || 'GET', body: opts && opts.body });
      return /health-clients-deleted/.test(url) ? resp(200, { can_restore: canRestore, clients: list }) : resp(200, {}); } });
  return calls;
}
const ZZ = [{ id: 7, first_name: 'Zzgone', last_name: 'Zztest', dob: '1980-01-02', deleted_at: '2026-12-21T15:00:00Z', deleted_by: 'agent@example.com', row_version: 'AA00000000000007' }];

test('staff see deleted clients but no Restore or Delete permanently', async () => {
  const w = loadApp(); deletedPage(w, ZZ, false);
  await w.loadDeletedClients();
  const t = w.document.getElementById('deletedClientsList').textContent;
  assert.match(t, /Zzgone Zztest/);
  assert.match(t, /agent@example\.com/);
  assert.strictEqual(w.document.querySelectorAll('[data-restore],[data-purge]').length, 0);
});

test('an agent restores with one click', async () => {
  const w = loadApp(); const calls = deletedPage(w, ZZ, true);
  await w.loadDeletedClients();
  w.document.querySelector('[data-restore]').click();
  await tick(); await tick(); await tick();
  const r = calls.reqs.find((x) => x.method === 'POST' && /\/health-clients\/7\/restore$/.test(x.url));
  assert.ok(r);
  assert.deepStrictEqual(JSON.parse(r.body), { expected_version: 'AA00000000000007' }, 'with the version shown in the list');
});

test('permanent delete stays off until the full name is typed, then sends it', async () => {
  const w = loadApp(); const calls = deletedPage(w, ZZ, true);
  await w.loadDeletedClients();
  w.document.querySelector('[data-purge]').click();
  const inp = w.document.getElementById('purgeName'), ok = w.document.getElementById('purgeOkBtn');
  assert.strictEqual(w.document.getElementById('purgeModal').style.display, 'flex');
  const type = (v) => { inp.value = v; inp.dispatchEvent(new w.Event('input')); };
  type('Zzgone'); assert.strictEqual(ok.disabled, true);
  ok.click(); await tick();
  assert.ok(!calls.reqs.some((r) => r.method === 'DELETE'));
  type('  zzgone   zztest '); assert.strictEqual(ok.disabled, false);
  ok.click(); await tick(); await tick();
  const del = calls.reqs.find((r) => r.method === 'DELETE');
  assert.match(del.url, /\/health-clients\/7\/purge$/, 'the name stays out of the URL');
  assert.deepStrictEqual(JSON.parse(del.body), { confirm_name: 'zzgone   zztest', expected_version: 'AA00000000000007' }, 'with the version shown in the list');
});

test('household History says what each value was, and never shows an SSN', () => {
  const w = loadApp(); resetStorage(w);
  const html = w._rvMemberHistory([{ member_id: 3, first_name: 'Zzkid', last_name: 'Zznew',
    history: [{ changed_at: '2026-12-21T15:00:00Z', changed_by: 'agent@example.com', previous: { last_name: 'Zzold', dob: '2015-06-07', ssn_changed: true } }] },
    { member_id: 4, first_name: 'Zzother', history: [] }]);
  assert.match(html, /Household member changes \(1\)/);
  assert.match(html, /Zzkid Zznew: Last name was Zzold; DOB was 06\/07\/2015; SSN changed/);
  assert.strictEqual(w._rvMemberHistory([{ member_id: 4, history: [] }]), '');
});

test('tasks keep their done date and name their version on save and delete', async () => {
  const w = loadApp(); resetStorage(w);
  const body = w._taskToBody({ dbId: 5, rowVersion: 'AABBCCDD00000003', version: 'old', task: 'Zz call', done: true, doneAt: '2026-12-20T10:00:00Z' });
  assert.strictEqual(body.done_at, '2026-12-20T10:00:00Z');
  assert.strictEqual(body.expected_version, 'AABBCCDD00000003');
  assert.strictEqual(w._taskToBody({ dbId: 5, task: 'x', done: false, doneAt: 'x' }).done_at, null);
  const urls = [];
  stub(w, { fetch: (url) => { urls.push(String(url)); return resp(200, {}); } });
  await w.deleteTaskAPI(5, 'AABBCCDD00000003');
  assert.match(urls[0], /\/tasks\/5\?expected_version=AABBCCDD00000003$/);
});

test('a failed new-client save followed by a fresh form does not reuse the old id', async () => {
  const w = loadApp();
  const calls = form(w, () => Promise.reject(new TypeError('Failed to fetch')));
  w.saveClient(); await tick(); await tick(); await tick();
  w.clearForm();
  w.eval('editingId=null;');
  w.document.getElementById('f_firstName').value = 'Zzother';
  w.saveClient(); await tick(); await tick(); await tick();
  assert.notStrictEqual(calls.posts[1].op_id, calls.posts[0].op_id);
});

test('opening Settings loads the deleted clients', () => {
  const w = loadApp(); resetStorage(w);
  w.document.body.insertAdjacentHTML('beforeend', '<div id="deletedClientsList"></div>');
  if (!w.document.querySelector('.main')) w.document.body.insertAdjacentHTML('beforeend', '<div class="main"></div>');
  w.eval('VIEWS').forEach((id) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', '<div id="' + id + '"></div>'); });
  const urls = [];
  stub(w, { renderSettings: () => {}, populateDefaultAgentSelect: () => {},
    fetch: (url) => { urls.push(String(url)); return resp(200, { can_restore: false, clients: [] }); } });
  w.eval('_serverRecords=true');
  w.showView('settings');
  assert.ok(urls.some((u) => /\/health-clients-deleted$/.test(u)));
});

test('a task keeps the version the server gives on load and on save, and a delete names it', async () => {
  const w = loadApp(); resetStorage(w);
  const reqs = [];
  stub(w, { renderTodos: () => {}, showConfirm: (m, ok) => ok(),
    fetch: (url, opts) => { reqs.push({ url: String(url), opts });
      if (opts && opts.method === 'POST') return resp(200, { id: 5, version: 'v2', row_version: 'AABBCCDD00000004' });
      if (opts && opts.method === 'DELETE') return resp(200, {});
      return resp(200, [{ id: 5, task_text: 'Zz call', done: 0, row_version: 'AABBCCDD00000003' }]); } });
  w.eval('_apiToken="t"');
  await w.loadTasksAPI();
  const t = w.eval('_todos[0]');
  assert.strictEqual(t.rowVersion, 'AABBCCDD00000003');
  await w.saveTaskAPI(t);
  assert.strictEqual(t.rowVersion, 'AABBCCDD00000004');
  w.deleteTodo(t.id); await tick();
  assert.match(reqs[reqs.length - 1].url, /\/tasks\/5\?expected_version=AABBCCDD00000004$/);
});
