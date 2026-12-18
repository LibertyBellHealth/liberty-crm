'use strict';
// Round 2, the screen's half: deletes, settings and tasks name the version they were made from, and
// what the stricter server says back is shown. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, formDom, confirmOk } = require('./harness');
const tick = () => new Promise((r) => setTimeout(r, 0));
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });

test('a delete sends the version the operator was looking at', async () => {
  const w = loadApp(); resetStorage(w);
  const urls = [];
  w.fetch = (u, o) => { if (o && o.method === 'DELETE') urls.push(String(u)); return resp(200, {}); };
  stub(w, { loadClients: () => {}, showView: () => {}, aiTrack: () => {}, addAuditEntry: () => {} });
  w.eval('clients=[{_id:7,f_firstName:"Zz",f_rowVersion:"00000000000000A1"}];editingId=7;_rowVersion="00000000000000B2";');
  w.deleteClient(); confirmOk(w); await tick();
  assert.match(urls[0], /\/health-clients\/7\?expected_version=00000000000000B2$/);
});

test('bulk delete sends each client\'s list version, and says when one was changed by someone else', async () => {
  const w = loadApp(); resetStorage(w);
  w.document.getElementById('clientTableBody').innerHTML = '<input type="checkbox" class="row-cb" data-id="1" checked><input type="checkbox" class="row-cb" data-id="2" checked>';
  w.document.body.insertAdjacentHTML('beforeend', '<button id="bulkDeleteBtn"></button>');
  const urls = [], toasts = [];
  w.fetch = (u, o) => { u = String(u); if (o && o.method === 'DELETE') { urls.push(u); return u.includes('/2?') ? resp(409, { error: 'changed' }) : resp(200, {}); } return resp(200, []); };
  stub(w, { loadClients: () => {}, addAuditEntry: () => {}, logActivity: () => {}, toast: (m) => toasts.push(m) });
  w.eval('clients=[{_id:"1",f_rowVersion:"00000000000000C1"},{_id:"2",f_rowVersion:"00000000000000C2"}];');
  w.bulkDelete(); confirmOk(w); await tick(); await tick();
  assert.ok(urls.some((u) => /\/1\?expected_version=00000000000000C1$/.test(u)));
  assert.ok(urls.some((u) => /\/2\?expected_version=00000000000000C2$/.test(u)));
  assert.match(toasts.join(' '), /changed by someone else/);
});

test('the list keeps each client\'s version', () => {
  const w = loadApp();
  assert.strictEqual(w.dbRowToClient({ id: 1, row_version_hex: '00000000000000D1' }).f_rowVersion, '00000000000000D1');
});

test('a settings conflict shows the other agent\'s list and asks for the change again', async () => {
  const w = loadApp(); resetStorage(w);
  w.eval('_apiToken="fake"; _settingsPushInFlight=0;');
  const toasts = [];
  stub(w, { toast: (m) => toasts.push(m), fetch: (u, o) => (o && o.method === 'POST')
    ? resp(409, { error: 'changed', conflicts: { agents: ['Ann', 'Ben', 'Cal'] } })
    : resp(200, { agents: ['Ann', 'Ben'] }) });
  await w.loadSettingsAPI();
  w.localStorage.setItem('crm_agents', JSON.stringify(['Ann', 'Ben', 'Dee']));
  w._pushSettings(); await tick(); await tick(); await tick();
  assert.deepStrictEqual(JSON.parse(w.localStorage.getItem('crm_agents')), ['Ann', 'Ben', 'Cal']);
  assert.match(toasts.join(' '), /Someone else changed the agents list/);
  // the next push is measured from the list now on screen
  assert.strictEqual(w.eval('_settingsBase.agents'), JSON.stringify(['Ann', 'Ben', 'Cal']));
});

test('a task save sends its version, keeps the new one, and a 409 reloads instead of reverting', async () => {
  const w = loadApp(); resetStorage(w);
  w.document.body.insertAdjacentHTML('beforeend', '<div id="todoListContainer"></div><div id="todoEmpty"></div>');
  const bodies = [], toasts = []; let reloaded = 0;
  let next = () => resp(200, { id: 9, version: 'v2' });
  w.fetch = (u, o) => { if (o && o.method === 'POST') { bodies.push(JSON.parse(o.body)); return next(); } reloaded++; return resp(200, []); };
  stub(w, { toast: (m) => toasts.push(m) });
  w.eval('_todos=[{id:9,dbId:9,task:"Call",done:false,version:"v1"}];');
  w.toggleTodo(9); await tick(); await tick();
  assert.strictEqual(bodies[0].expected_version, 'v1');
  assert.strictEqual(w.eval('_todos[0].version'), 'v2');
  next = () => resp(409, { error: 'changed' });
  w.toggleTodo(9); await tick(); await tick(); await tick();
  assert.strictEqual(bodies[1].expected_version, 'v2');
  assert.ok(reloaded >= 1, 'the list was not reloaded');
  assert.match(toasts.join(' '), /changed by someone else/);
});

test('a value on file that could not be read is reported, not shown as simply blank', async () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  if (!w.document.getElementById('formTitle')) w.document.body.insertAdjacentHTML('beforeend', '<div id="formTitle"></div><button id="deleteBtn"></button><button id="deleteBtn2"></button><div id="viewForm"><div class="form-card"><div class="form-actions"></div></div></div>');
  const toasts = [];
  stub(w, { toast: (m) => toasts.push(m), showView: () => {}, aiTrack: () => {}, addAuditEntry: () => {}, trackRecentRecord: () => {}, loadCarriersToSelect: () => {}, restoreCounty: () => {},
    fetch: (u) => (String(u).indexOf('/health-clients/') >= 0 ? resp(200, { id: 7, first_name: 'Zz', ssn: '', unreadable_fields: ['ssn'], row_version_hex: '00000000000000E1' }) : resp(200, [])) });
  w.eval('clients=[{_id:7,f_firstName:"Zz"}];');
  w._openClient(7); await tick(); await tick();
  assert.match(toasts.join(' '), /SSN on file .* could not be read/);
});

test('an import batch refused by the server names the file lines and fields', async () => {
  const w = loadApp(); resetStorage(w);
  if (!w.document.getElementById('importStatus')) w.document.body.insertAdjacentHTML('beforeend', '<span id="importStatus"></span>');
  stub(w, { loadClients: () => {}, toast: () => {}, logActivity: () => {}, _importRowToData: (r) => r, clientToDbRow: (d) => d,
    fetch: () => resp(400, { error: '2 problems in this batch. Nothing was imported.', inserted: 0,
      row_errors: [{ index: 0, field: 'dob', msg: 'is not a valid date' }, { index: 1, field: 'first_name', msg: 'a first or last name is required' }] }) });
  const rows = [{ first_name: 'Zz', dob: 'soon' }, { phone: '1' }];
  rows.forEach((r, i) => Object.defineProperty(r, '_line', { value: i + 2 }));
  w._doImportClients(rows, {}, false);
  for (let k = 0; k < 6; k++) await tick();
  const t = w.document.getElementById('importStatus').textContent;
  assert.match(t, /Line 2: dob is not a valid date/);
  assert.match(t, /Line 3: first_name a first or last name is required/);
});
