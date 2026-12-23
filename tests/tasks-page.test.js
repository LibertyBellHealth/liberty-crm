'use strict';
// Phase 4 slice 3: the Tasks page groups tasks by when they're due and shows one agent's or everyone's.
// Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub } = require('./harness');

const T = '2026-06-15';
function setup(w, todos) {
  resetStorage(w);
  const add = (id, h) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', h); };
  add('todoListContainer', '<div id="todoListContainer"></div><div id="todoEmpty"></div>');
  add('taskWho', '<select id="taskWho"></select><input type="checkbox" id="taskHighOnly">');
  add('todoAddSection', '<div id="todoAddSection"><input id="todoTaskInput"><input id="todoDueInput"><select id="todoPriorityInput"><option>normal</option></select><input id="todoClientInput"><input id="todoClientId"><select id="todoAssignInput"></select></div>');
  w.document.getElementById('taskHighOnly').checked = false;
  stub(w, { fmtToday: () => T });
  w.__t = todos;
  w.eval('_todos=__t;_settingsAgents=["Zz Agent A","Zz Agent B"];_taskDoneOpen=false;_whoPick=null;');
}
const titles = (w) => Array.from(w.document.querySelectorAll('.task-group-title'), (h) => h.textContent.replace(/\s+(show|hide)$/, ''));
const task = (id, extra) => Object.assign({ id, dbId: id, task: 'Zz task ' + id, done: false, priority: 'normal', due: '', clientId: '' }, extra);

test('tasks are grouped by when they are due, soonest first', () => {
  const w = loadApp();
  setup(w, [task(1, { due: '2026-05-01' }), task(2, { due: T }), task(3, { due: '2026-06-16' }), task(4, { due: '2026-06-23' }),
    task(5), task(6, { done: true, due: '2026-01-01' }), task(7, { due: '2026-06-22' }), task(8, { due: '2026-06-01' })]);
  w.renderTodos();
  assert.deepStrictEqual(titles(w), ['Overdue (2)', 'Due today (1)', 'Next 7 days (2)', 'Later (1)', 'No due date (1)', 'Done (1)']);
  const g = JSON.parse(JSON.stringify(w.taskGroups(T, '', false)));
  assert.deepStrictEqual(g.find((x) => x.key === 'overdue').items.map((t) => t.id), [1, 8], 'oldest overdue first');
  assert.deepStrictEqual(g.find((x) => x.key === 'week').items.map((t) => t.id), [3, 7], 'soonest first; day 7 is still this week');
  assert.ok(!w.document.querySelector('.task-done .task-row'), 'done tasks are folded away');
  w.document.querySelector('[data-task-done-toggle]').click();
  assert.strictEqual(w.document.querySelectorAll('.task-done .task-row').length, 1);
});

test('"Whose tasks" shows one agent, nobody, or everyone, and is remembered', () => {
  const w = loadApp();
  setup(w, [task(1, { assignedTo: 'Zz Agent A' }), task(2, { assignedTo: 'Zz Agent B' }), task(3)]);
  const shown = () => Array.from(w.document.querySelectorAll('.task-text'), (e) => e.textContent);
  w.renderTodos();
  assert.deepStrictEqual(shown(), ['Zz task 3', 'Zz task 2', 'Zz task 1']);
  w.setTaskWho('Zz Agent A');
  assert.deepStrictEqual(shown(), ['Zz task 1']);
  assert.strictEqual(w.document.getElementById('taskWho').value, 'Zz Agent A');
  w.setTaskWho('-');
  assert.deepStrictEqual(shown(), ['Zz task 3']);
  assert.ok(w.eval('_KEEP_ON_SIGNOUT').test('lch_task_who'), 'kept after sign-out');
  w.setTaskWho('');
  w.document.getElementById('taskHighOnly').checked = true;
  w.eval('_todos[1].priority="high"');
  w.renderTodos();
  assert.deepStrictEqual(shown(), ['Zz task 2'], 'high priority only');
});

test('assigning saves the agent; a failed save puts it back', async () => {
  const w = loadApp();
  setup(w, [task(1)]);
  const sent = [];
  let fail = false;
  stub(w, { saveTaskAPI: (t) => { sent.push(JSON.parse(JSON.stringify(w._taskToBody(t)))); return fail ? Promise.reject(new Error('down')) : Promise.resolve({}); }, toast: () => {} });
  w.renderTodos();
  const sel = w.document.querySelector('[data-task-assign="1"]');
  sel.value = 'Zz Agent B'; sel.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.strictEqual(sent[0].assigned_to, 'Zz Agent B');
  w.assignTodo(1, '');
  assert.strictEqual(sent[1].assigned_to, '', 'unassigning is sent');
  assert.ok(!('assigned_to' in JSON.parse(JSON.stringify(w._taskToBody({ task: 'Zz plain' })))), 'a never-assigned task leaves the column alone');
  fail = true;
  w.assignTodo(1, 'Zz Agent A');
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(w._todos[0].assignedTo, '', 'back to the last saved value (unassigned)');
});

test('a new task goes to whoever\'s tasks are on screen; loading reads the assignee', async () => {
  const w = loadApp();
  setup(w, []);
  w.setTaskWho('Zz Agent A');
  w.openAddTodo();
  assert.strictEqual(w.document.getElementById('todoAssignInput').value, 'Zz Agent A');
  w.setTaskWho('-');
  w.openAddTodo();
  assert.strictEqual(w.document.getElementById('todoAssignInput').value, '');
  w.document.getElementById('todoAssignInput').value = 'Zz Agent B';
  w.document.getElementById('todoTaskInput').value = 'Zz call';
  stub(w, { saveTaskAPI: () => Promise.resolve({}) });
  w.saveTodo();
  assert.strictEqual(w._todos[0].assignedTo, 'Zz Agent B');
  stub(w, { fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([{ id: 9, task_text: 'Zz', assigned_to: 'Zz Agent A', done_at: '2026-06-01' }]) }), _dashRefresh: () => {} });
  w.eval('_apiToken="x"');
  await w.loadTasksAPI();
  assert.strictEqual(w._todos[0].assignedTo, 'Zz Agent A');
  assert.strictEqual(w._todos[0].doneAt, '2026-06-01');
});

test('task text, client and agent names are escaped', () => {
  const w = loadApp();
  setup(w, [task(1, { task: '<img src=x>', assignedTo: '<b>z</b>' })]);
  w.eval('_settingsAgents=["<i>q</i>"]');
  w.renderTodos();
  assert.ok(!w.document.querySelector('#todoListContainer img'));
  const opts = Array.from(w.document.querySelectorAll('.task-assign option'), (o) => o.textContent);
  assert.deepStrictEqual(opts, ['Not assigned', '<i>q</i>', '<b>z</b>'], 'agent names shown as typed, not as markup');
});
