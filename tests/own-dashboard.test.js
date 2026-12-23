'use strict';
// Shared clients, own dashboard and tasks. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub } = require('./harness');

const T = '2026-06-15';
const row = (id, agent) => ({ id, first_name: 'Zz' + id, last_name: 'Zztest', status: 'Active', renewed: 'Not Renewed', agent, household: [] });
const task = (id, who, x) => Object.assign({ id, dbId: id, task: 'Zz task ' + id, due: T, done: false, priority: 'normal', clientId: '', assignedTo: who }, x);
function setup(account) {
  const w = loadApp(); resetStorage(w);
  const d = w.document;
  ['dashCards', 'dashList', 'dashWho', 'taskWho', 'todoListContainer', 'todoEmpty', 'reminderBanner'].forEach((id) => { const e = d.getElementById(id); if (e) e.remove(); });
  d.body.insertAdjacentHTML('beforeend', '<div id="dashCards"></div><div id="dashList"></div><select id="dashWho"></select><select id="taskWho"></select><div id="todoListContainer"></div><div id="todoEmpty"></div><div id="reminderBanner"></div>');
  const said = [];
  stub(w, { fmtToday: () => T, _activeAccount: () => account, toast: (m) => said.push(m) });
  w.__r = [row(1, 'Zz Ann'), row(2, 'Zz Bob Jr.'), row(3, ''), row(4, 'Zz Gone')];
  w.__t = [task(1, 'Zz Ann'), task(2, 'Zz Bob Jr.'), task(3, ''), task(4, 'Zz Gone')];
  w.eval('_settingsAgents=["Zz Ann","Zz Bob Jr."];SIGN_IN_AGENT={"zzannie@example.com":"Zz Ann"};clients=__r.map(dbRowToClient);_todos=__t;_whoPick=null;_dashSupported=true;');
  const ids = (k) => JSON.parse(JSON.stringify(w.dashboardGroups(T).find((g) => g.key === k).items.map((i) => (i.clientId == null ? i.taskId : i.clientId)))).sort();
  return { w, d, ids, said };
}

test('each person starts on their own clients and tasks; unowned ones show for both', () => {
  const ann = setup({ username: 'ZzAnnie@example.com', name: 'Annie' });
  assert.strictEqual(ann.w._myAgent(), 'Zz Ann', 'listed sign-in');
  assert.deepStrictEqual(ann.ids('renew'), [1, 3, 4]);
  assert.deepStrictEqual(ann.ids('today'), [1, 3, 4]);
  const bob = setup({ username: 'zznew@example.com', name: 'Zz Bob' });
  assert.strictEqual(bob.w._myAgent(), 'Zz Bob Jr.', 'a new hire is matched by name');
  assert.deepStrictEqual(bob.ids('renew'), [2, 3, 4]);
  assert.deepStrictEqual(bob.ids('today'), [2, 3, 4]);
  assert.strictEqual(bob.w.eval('clients.length'), 4, 'clients are still shared');
});

test('anyone can look at another person or everyone, on both pages at once', () => {
  const { w, d, ids } = setup({ username: 'zzannie@example.com' });
  w.renderDashboard();
  assert.strictEqual(d.getElementById('dashWho').options[0].textContent, 'Zz Ann (you)');
  w.setTaskWho('Zz Bob Jr.');
  assert.deepStrictEqual(ids('renew'), [2]);
  assert.strictEqual(d.getElementById('taskWho').value, 'Zz Bob Jr.');
  w.setTaskWho('');
  assert.deepStrictEqual(ids('renew'), [1, 2, 3, 4]);
  assert.deepStrictEqual(ids('today'), [1, 2, 3, 4]);
  w.eval('_whoPick=null');
  assert.deepStrictEqual(ids('renew'), [1, 3, 4], 'back to their own after a reload');
});

test('a sign-in that matches nobody sees everyone', () => {
  const { w, ids } = setup({ username: 'zzother@example.com', name: 'Zz Other' });
  assert.strictEqual(w._myAgent(), '');
  assert.deepStrictEqual(ids('renew'), [1, 2, 3, 4]);
});

test('Clear Completed leaves the other person\'s finished tasks alone', async () => {
  const { w } = setup({ username: 'zzannie@example.com' });
  w.eval('_todos.forEach(function(t){t.done=true;})');
  const gone = [];
  stub(w, { showConfirm: (m, ok) => ok(), _deleteTask: (t) => { gone.push(t.id); return Promise.resolve(); } });
  w.clearCompletedTodos();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepStrictEqual(gone, [1, 3, 4]);
});

test('handing a task over says where it went', async () => {
  const { w, said } = setup({ username: 'zzannie@example.com' });
  stub(w, { saveTaskAPI: () => Promise.resolve({}) });
  w.assignTodo(1, 'Zz Bob Jr.');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepStrictEqual(said, ["Moved to Zz Bob Jr.'s tasks."]);
});

test('a new client starts with the signed-in person as agent, ahead of the shared default', () => {
  const { w, d } = setup({ username: 'zznew@example.com', name: 'Zz Bob' });
  w.localStorage.setItem('crm_default_agent', 'Zz Ann');
  let e = d.getElementById('f_agent'); if (e) e.remove();
  d.body.insertAdjacentHTML('beforeend', '<select id="f_agent"><option></option><option>Zz Ann</option><option>Zz Bob Jr.</option></select>');
  try { w.clearForm(); } catch (x) { /* parts of the form this page lacks */ }
  assert.strictEqual(d.getElementById('f_agent').value, 'Zz Bob Jr.');
});

test('a quick lead starts with the signed-in person as agent too', () => {
  const { w, d } = setup({ username: 'zznew@example.com', name: 'Zz Bob' });
  ['quickLeadModal', 'ql_agent', 'f_agent'].forEach((id) => { const e = d.getElementById(id); if (e) e.remove(); });
  d.body.insertAdjacentHTML('beforeend', '<div id="quickLeadModal"><select id="ql_agent"></select></div><select id="f_agent"><option>Zz Ann</option><option>Zz Bob Jr.</option></select>');
  w.openQuickLead();
  assert.strictEqual(d.getElementById('ql_agent').value, 'Zz Bob Jr.');
});
