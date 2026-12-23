'use strict';
// Shared clients, own dashboard and tasks. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub } = require('./harness');

const T = '2026-06-15';
const row = (id, agent) => ({ id, first_name: 'Zz' + id, last_name: 'Zztest', status: 'Active', plans: [{ line: 'Health', plan_name: 'Zz', plan_year: 2025 }], agent, household: [] });
const task = (id, who, x) => Object.assign({ id, dbId: id, task: 'Zz task ' + id, due: T, done: false, priority: 'normal', clientId: '', assignedTo: who }, x);
function setup(me) {
  const w = loadApp(); resetStorage(w);
  const d = w.document;
  ['dashCards', 'dashList', 'dashWho', 'taskWho', 'todoListContainer', 'todoEmpty', 'reminderBanner'].forEach((id) => { const e = d.getElementById(id); if (e) e.remove(); });
  d.body.insertAdjacentHTML('beforeend', '<div id="dashCards"></div><div id="dashList"></div><select id="dashWho"></select><select id="taskWho"></select><div id="todoListContainer"></div><div id="todoEmpty"></div><div id="reminderBanner"></div>');
  const said = [];
  stub(w, { fmtToday: () => T, toast: (m) => said.push(m) });
  w.__me = me;
  w.__r = [row(1, 'Zz Ann'), row(2, 'Zz Bob Jr.'), row(3, ''), row(4, 'Zz Gone')];
  w.__t = [task(1, 'Zz Ann'), task(2, 'Zz Bob Jr.'), task(3, ''), task(4, 'Zz Gone')];
  w.eval('_teamNames=["Zz Ann","Zz Bob Jr."];_settingsAgents=_teamNames.slice();_me=__me;clients=__r.map(dbRowToClient);_todos=__t;_whoPick=null;_dashSupported=true;');
  const ids = (k) => JSON.parse(JSON.stringify(w.dashboardGroups(T).find((g) => g.key === k).items.map((i) => (i.clientId == null ? i.taskId : i.clientId)))).sort();
  return { w, d, ids, said };
}

test('each person starts on their own clients and tasks; unowned ones show for both', () => {
  const ann = setup('Zz Ann');
  assert.strictEqual(ann.w._myAgent(), 'Zz Ann');
  assert.deepStrictEqual(ann.ids('renew'), [1, 3, 4]);
  assert.deepStrictEqual(ann.ids('today'), [1, 3, 4]);
  const bob = setup('Zz Bob Jr.');
  assert.strictEqual(bob.w._myAgent(), 'Zz Bob Jr.');
  assert.deepStrictEqual(bob.ids('renew'), [2, 3, 4]);
  assert.deepStrictEqual(bob.ids('today'), [2, 3, 4]);
  assert.strictEqual(bob.w.eval('clients.length'), 4, 'clients are still shared');
});

test('anyone can look at another person or everyone, on both pages at once', () => {
  const { w, d, ids } = setup('Zz Ann');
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

test('a sign-in the team list doesn\'t have sees everyone, and a new client starts with no agent', () => {
  const { w, ids } = setup('');
  assert.strictEqual(w._myAgent(), '');
  assert.strictEqual(w._myClientAgent(), '');
  assert.deepStrictEqual(ids('renew'), [1, 2, 3, 4]);
});

test('a new client starts with the signed-in person as agent; staff, who can\'t be one, leave it blank', () => {
  const { w, d } = setup('Zz Bob Jr.');
  let e = d.getElementById('f_agent'); if (e) e.remove();
  d.body.insertAdjacentHTML('beforeend', '<select id="f_agent"><option></option><option>Zz Ann</option><option>Zz Bob Jr.</option></select>');
  try { w.clearForm(); } catch (x) { /* parts of the form this page lacks */ }
  assert.strictEqual(d.getElementById('f_agent').value, 'Zz Bob Jr.');
  w.eval('_settingsAgents=["Zz Ann"]');
  try { w.clearForm(); } catch (x) { /* as above */ }
  assert.strictEqual(d.getElementById('f_agent').value, '');
  assert.strictEqual(w._myAgent(), 'Zz Bob Jr.', 'still their own tasks');
});

test('a quick lead starts with the signed-in person as agent too', () => {
  const { w, d } = setup('Zz Bob Jr.');
  ['quickLeadModal', 'ql_agent', 'f_agent'].forEach((id) => { const e = d.getElementById(id); if (e) e.remove(); });
  d.body.insertAdjacentHTML('beforeend', '<div id="quickLeadModal"><select id="ql_agent"></select></div><select id="f_agent"><option>Zz Ann</option><option>Zz Bob Jr.</option></select>');
  w.openQuickLead();
  assert.strictEqual(d.getElementById('ql_agent').value, 'Zz Bob Jr.');
});
