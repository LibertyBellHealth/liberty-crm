'use strict';
// The Settings page, the lists behind the pickers and each person's preferences, against a stand-in server
// that keeps versions the way the real one does. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { loadApp, resetStorage, stub, confirmOk } = require('./harness');

const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };
const J = (v) => JSON.parse(JSON.stringify(v));
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const part = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));

function server(x) {
  let n = 100;
  const e = (list, name, more) => Object.assign({ id: n++, list, name, hidden: false, version: String(n).padStart(16, '0'), old_names: [] }, list === 'person' ? { role: 'Agent', sign_in: null } : {}, more);
  return Object.assign({ posts: [], me: 'Zz Ann', owner: true, prefs: {}, usage: {}, down: false, all: [
    e('person', 'Zz Ann', { role: 'Owner', sign_in: 'zza@example.com' }), e('person', 'Zz Bob'), e('person', 'Zz Help', { role: 'Staff' }), e('person', 'Zz Left', { hidden: true }),
    e('lead_source', 'Other'), e('lead_source', 'Referral', { fixed: true }), e('lead_source', 'zz web'), e('lead_source', 'Datalot'), e('lead_source', 'Zz Gone', { hidden: true }),
    e('plan_type', 'Medicare', { fixed: true }), e('plan_type', 'Zz Group'), e('medication', 'Zzmed'),
  ] }, x);
}
function setup(x) {
  const w = loadApp(); resetStorage(w);
  const d = w.document, srv = server(x), said = [];
  ['viewSettings', 'carrierModal', 'filterAgent', 'filterLeadSource', 'filterPlan', 'f_agent', 'f_planType', 'emptyEveryone'].forEach((id) => { const el = d.getElementById(id); if (el) el.remove(); });
  d.body.insertAdjacentHTML('beforeend', part('<div id="viewSettings"', '\n  </div>\n') + part('<div id="carrierModal"', '<div id="planInfoModal"') +
    '<select id="filterAgent"></select><select id="filterLeadSource"></select><select id="filterPlan"></select><select id="f_agent"></select><select id="f_planType"></select>');
  d.getElementById('viewSettings').style.display = 'block';
  const reply = (status, body) => Promise.resolve({ ok: status < 300, status, headers: { get: () => null }, json: () => Promise.resolve(J(body)) });
  let reloads = 0;
  stub(w, { toast: (m) => said.push(m), loadClients: () => { reloads++; }, loadTasksAPI: () => Promise.resolve(), loadDeletedClients: () => Promise.resolve(), renderTodos: () => {}, renderReminderBanner: () => {}, _dashRefresh: () => {},
    fetch: (url, o) => {
      const u = String(url).replace(/^.*\/api/, '');
      if (srv.down) return reply(500, { error: 'down' });
      if (!(o && o.method === 'POST')) {
        if (/health-list-usage$/.test(u)) return reply(200, { usage: srv.usage });
        const lists = {}; ['person', 'lead_source', 'plan_type', 'medication'].forEach((k) => { lists[k] = srv.all.filter((e) => e.list === k); });
        return reply(200, { lists, me: srv.me, owner: srv.owner, preferences: srv.prefs });
      }
      const b = JSON.parse(o.body); srv.posts.push([u, b]);
      if (/preferences$/.test(u)) { Object.assign(srv.prefs, b); return reply(200, srv.prefs); }
      const id = +(u.match(/lists\/(\d+)/) || [])[1], e = srv.all.find((z) => z.id === id);
      if (/delete$/.test(u)) { srv.all = srv.all.filter((z) => z !== e); return reply(200, { ok: true }); }
      if (!e) {
        const had = srv.all.find((z) => z.list === b.list && z.name.toLowerCase() === b.name.toLowerCase());
        if (had) return b.quiet ? reply(200, had) : reply(409, { error: '"' + had.name + '" is already on the list.' });
        const made = { id: 900 + srv.all.length, list: b.list, name: b.name, role: b.role, hidden: false, version: '0000000000000001', old_names: [] };
        srv.all.push(made); return reply(201, made);
      }
      if (b.expected_version !== e.version) return reply(409, { error: 'Someone else changed this just now.', current: e });
      const use = srv.usage[id] || {};
      if (b.name && b.name !== e.name && use.clients && b.clients !== use.clients) return reply(409, { error: 'x', rename: { clients: use.clients, tasks: use.tasks, on: use.clients + ' clients', from: e.name, to: b.name } });
      if (b.name && b.name !== e.name) e.old_names = e.old_names.concat(e.name);
      ['name', 'role', 'hidden'].forEach((k) => { if (b[k] !== undefined) e[k] = b[k]; });
      e.version = String(+e.version + 1).padStart(16, '0');
      return reply(200, Object.assign({}, e, { clients_changed: b.clients || 0 }));
    } });
  w.eval('_apiToken="t";_listsReset();_viewSeq=1;clients=[];_set.tab="mine";_set.q="";_set.hidden=false;');
  const $ = (s) => d.querySelector(s), $$ = (s) => Array.from(d.querySelectorAll(s));
  const id = (list, name) => srv.all.find((e) => e.list === list && e.name === name).id;
  return { w, d, srv, said, $, $$, id, reloads: () => reloads, load: async () => { await w.loadLists(); await w._loadListUsage(); await settle(); },
    names: () => $$('#setBody .cr-label').map((e) => e.firstChild.textContent), opts: (i) => Array.from(d.getElementById(i).options, (o) => o.value),
    tab: (k) => $('[data-set-tab="' + k + '"]').click(), open: (list, name) => $('[data-set-entry="' + id(list, name) + '"]').click(),
    type: (k, v) => { d.getElementById('cf_' + k).value = v; }, save: async () => { w.saveCarForm(); await settle(); } };
}

test('the menu: preferences first, one part at a time, one Add button, and what the CRM needs itself cannot be opened', async () => {
  const t = setup(); await t.load();
  assert.deepStrictEqual(t.$$('#setMenu button').map((b) => b.textContent), ['My preferences', 'Team', 'Lead sources', 'Plan types', 'Medications', 'Import and export', 'Deleted clients']);
  assert.strictEqual(t.$('#setMenu .on').textContent, 'My preferences');
  t.tab('lead_source');
  assert.deepStrictEqual(t.names(), ['Datalot', 'Referral', 'zz web', 'Other'], 'alphabetical, Other last, hidden ones left out');
  assert.strictEqual(t.$$('#setBody [data-set-add]').length, 1);
  assert.ok(!t.$('[data-set-entry="' + t.id('lead_source', 'Referral') + '"]'));
  t.$('[data-set-hidden]').click();
  assert.ok(t.names().includes('Zz Gone'));
  for (const [tab, box] of [['data', 'setData'], ['deleted', 'setDeleted']]) {
    t.tab(tab);
    assert.strictEqual(t.d.getElementById(box).style.display, '');
    assert.strictEqual(t.$('#setBody').textContent, '');
  }
});

test('counts are in the right unit, and only something nothing has ever used can be deleted', async () => {
  const t = setup(); t.srv.usage = { [t.id('person', 'Zz Bob')]: { clients: 1, tasks: 3, used: true }, [t.id('lead_source', 'Datalot')]: { clients: 0, tasks: 0, used: true }, [t.id('lead_source', 'zz web')]: { clients: 0, tasks: 0, used: false } };
  await t.load();
  t.tab('person');
  assert.match(t.$('[data-set-entry="' + t.id('person', 'Zz Bob') + '"]').textContent, /Agent, 1 client, 3 open tasks/);
  t.tab('lead_source');
  t.open('lead_source', 'Datalot');
  assert.strictEqual(t.$('#cf_remove').style.display, 'none');
  assert.match(t.$('#cf_note').textContent, /Past records have this/);
  t.w.closeCarForm(); t.open('lead_source', 'zz web');
  assert.deepStrictEqual([t.$('#cf_remove').style.display, t.$('#cf_remove').textContent, t.$('#cf_hide').textContent], ['', 'Delete', 'Hide']);
  t.w.removeCarForm(); await settle();
  assert.ok(!t.names().includes('zz web'));
});

test('a rename says how many clients first, then changes the pickers and reloads the clients', async () => {
  const t = setup(); t.srv.usage = { [t.id('plan_type', 'Zz Group')]: { clients: 2, tasks: 0, used: true } };
  await t.load(); t.tab('plan_type'); t.open('plan_type', 'Zz Group');
  t.type('name', 'Zz Team Plan'); await t.save();
  assert.match(t.$('#confirmMessage').textContent, /"Zz Group" to "Zz Team Plan" on 2 clients/);
  assert.strictEqual(t.reloads(), 0, 'nothing changed before the yes');
  confirmOk(t.w); await settle();
  assert.strictEqual(t.srv.posts.at(-1)[1].clients, 2);
  assert.deepStrictEqual([t.reloads(), t.opts('f_planType')], [1, ['', 'Medicare', 'Zz Team Plan']]);
  assert.strictEqual(t.$('#carrierModal').style.display, 'none');
});

test('two people at once: the other change is shown, nothing is overwritten; a taken name stops', async () => {
  const t = setup(); await t.load(); t.tab('lead_source'); t.open('lead_source', 'Datalot');
  const e = t.srv.all.find((x) => x.name === 'Datalot'); e.name = 'Zz Theirs'; e.version = '00000000000000FF';
  t.type('name', 'Zz Mine'); await t.save();
  assert.match(t.$('#cf_error').textContent, /Someone else changed this/);
  assert.strictEqual(e.name, 'Zz Theirs');
  assert.ok(t.names().includes('Zz Theirs'));
  t.w.closeCarForm(); t.$('[data-set-add]').click(); t.type('name', 'ZZ WEB'); await t.save();
  assert.match(t.$('#cf_error').textContent, /already on the list/);
  assert.strictEqual(t.$('#carrierModal').style.display, 'flex', 'what was typed stays');
});

test('hidden people and staff are not offered as a client\'s agent; staff still get tasks; filters still find a hidden name in use', async () => {
  const t = setup(); t.w.eval('clients=[{_id:1,f_agent:"Zz Left",f_leadSource:"Referral: Zz Friend",f_planType:""}]');
  await t.load();
  assert.deepStrictEqual(t.opts('f_agent'), ['', 'Zz Ann', 'Zz Bob']);
  assert.deepStrictEqual(J(t.w._teamNames), ['Zz Ann', 'Zz Bob', 'Zz Help']);
  assert.match(t.w._agentOptions('', 'Not assigned'), /Zz Help/);
  assert.deepStrictEqual(t.opts('filterAgent'), ['', 'Zz Ann', 'Zz Bob', 'Zz Left']);
  assert.ok(!t.opts('filterLeadSource').some((v) => /Friend/.test(v)));
});

test('the team: staff can look but not change it; an owner can only be renamed', async () => {
  const t = setup({ owner: false }); await t.load(); t.tab('person');
  assert.ok(!t.$('#setBody [data-set-add]') && !t.$('#setBody [data-set-entry]'));
  assert.match(t.$('#setBody').textContent, /Only an owner can change the team/);
  const o = setup(); await o.load(); o.tab('person'); o.open('person', 'Zz Ann');
  assert.deepStrictEqual([o.$('#cf_hide').style.display, o.$('#cf_remove').style.display, o.$('#cf_role')], ['none', 'none', null]);
  o.w.closeCarForm(); o.$('[data-set-add]').click();
  assert.match(o.$('#cf_note').textContent, /does not let them sign in/);
  o.type('name', 'Zz New'); await o.save();
  assert.match(o.$('#cf_error').textContent, /Pick a role/);
  assert.strictEqual(o.srv.posts.length, 0);
});

test('medications: a search, and nothing the CRM already knows is added twice', async () => {
  const t = setup(); await t.load(); t.tab('medication');
  const s = t.$('#setSearch'); s.value = 'nope'; s.dispatchEvent(new t.w.Event('input', { bubbles: true }));
  assert.match(t.$('#setBody').textContent, /Nothing matches/);
  t.$('[data-set-add]').click(); t.type('name', 'lisinopril'); await t.save();
  assert.match(t.$('#cf_error').textContent, /already knows/);
  assert.strictEqual(t.srv.posts.length, 0);
  assert.ok(t.w.getAllMeds().includes('Zzmed'));
});

test('preferences: saved one at a time, put back when the save fails', async () => {
  const t = setup(); await t.load();
  const pick = async (k, v) => { const el = t.$('[data-pref="' + k + '"]'); el.value = v; el.dispatchEvent(new t.w.Event('change', { bubbles: true })); await settle(); };
  await pick('retry_days', '7');
  assert.deepStrictEqual(t.srv.posts, [['/health-preferences', { retry_days: 7 }]]);
  assert.strictEqual(t.w._callRetryDay ? t.w.eval('_prefs.retry_days') : 0, 7);
  t.srv.down = true; await pick('opening_page', 'tasks');
  assert.strictEqual(t.w.eval('_prefs.opening_page'), 'dashboard');
  assert.strictEqual(t.$('[data-pref="opening_page"]').value, 'dashboard');
});

test('no answer moves a task by the days this person picked', () => {
  const t = setup();
  stub(t.w, { fmtToday: () => '2026-06-15', _panelField: () => null });
  const days = [1, 3, 7].map((n) => { t.w.eval('_prefs.retry_days=' + n); return t.w._callRetryDay(); });
  assert.deepStrictEqual(days, ['2026-06-16', '2026-06-18', '2026-06-22']);
});

test('an older answer that arrives after a save does not undo it', async () => {
  const t = setup(); await t.load();
  const send = t.w.fetch; let late, first = true;
  stub(t.w, { fetch: (u, o) => {
    const r = send(u, o);
    if (!first || (o && o.method === 'POST') || !/health-lists$/.test(u)) return r;
    first = false; return r.then((x) => x.json()).then((old) => new Promise((go) => { late = () => go({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve(old) }); }));
  } });
  const asked = t.w.loadLists(); await settle();
  await t.w._listAdd('lead_source', 'Zz Just Added');
  late(); await asked;
  assert.ok(t.w._settingsLeadSources.includes('Zz Just Added'));
});

test('signing in opens their page with their clients, once, and never over a page already opened', async () => {
  const start = async (seq, x) => {
    const t = setup(Object.assign({ prefs: { opening_page: 'tasks', clients_start: 'mine' } }, x)), went = [];
    stub(t.w, { showView: (v) => went.push(v), filterClients: () => {} });
    t.w.eval('_viewSeq=' + seq); await t.w.loadLists(); await t.w.loadLists();
    return [went, t.d.getElementById('filterAgent').value];
  };
  assert.deepStrictEqual(await start(0), [['todo'], 'Zz Ann']);
  assert.deepStrictEqual(await start(3), [[], 'Zz Ann']);
  assert.deepStrictEqual(await start(0, { me: 'Zz Help' }), [['todo'], ''], 'staff have no clients of their own');
});

test('lists that cannot be read say so, offer another try, and keep the page\'s own choices', async () => {
  const t = setup({ down: true }); t.d.getElementById('f_agent').innerHTML = '<option>Zz Kept</option>';
  await t.w.loadLists(); await settle();
  assert.match(t.said.join(' '), /could not be loaded/);
  assert.deepStrictEqual(t.opts('f_agent'), ['Zz Kept']);
  t.srv.down = false; t.$('[data-set-retry]').click(); await settle();
  assert.ok(t.$('[data-pref]'));
});

test('sign-out forgets the lists, the person and their preferences', async () => {
  const t = setup({ prefs: { retry_days: 7 } }); await t.load();
  t.w._listsReset();
  assert.deepStrictEqual(J([t.w._teamNames, t.w._me, t.w.eval('_prefs.retry_days'), t.w._listsState]), [[], '', 2, '']);
});
