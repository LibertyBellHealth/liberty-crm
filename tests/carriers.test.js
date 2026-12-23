'use strict';
// Phase 4 slice 5: the carrier directory (unique names, https-only portal links, deactivate rather than
// delete once used, active policy counts, View policies) and every Settings list wired to its pickers.
// Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { loadApp, resetStorage, stub } = require('./harness');

const H = (x) => Object.assign({ line: 'Health', carrier: '', plan_name: '', coverage_type: '', removed_at: '', covered: [] }, x);
function setup(w) {
  resetStorage(w);
  if (!w.document.getElementById('carrierModal')) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const pick = (start, end) => html.slice(html.indexOf(start), html.indexOf(end));
    w.document.body.insertAdjacentHTML('beforeend', pick('<div id="viewCarriers"', '<!-- RECENT RECORDS VIEW -->'));
    w.document.body.insertAdjacentHTML('beforeend', '<div id="confirmModal"><div id="confirmTitle"></div><div id="confirmMessage"></div><button id="confirmCancelBtn"></button><button id="confirmExtraBtn"></button><button id="confirmOkBtn"></button></div>');
  }
  w.document.getElementById('carrierSearch').value = '';
  w.document.getElementById('carrierShowInactive').checked = false;
  w.__rows = [
    { id: 1, first_name: 'Zzone', status: 'Active', plans: [H({ carrier: 'Zz Blue' }), H({ line: 'Dental', carrier: 'zz  blue', removed_at: '2026-01-01' })] },
    { id: 2, first_name: 'Zztwo', status: 'Lost', plans: [H({ carrier: 'Zz Blue' })] },
    { id: 3, first_name: 'Zzthree', status: 'Active', plans: [H({ carrier: 'Zz Old', removed_at: '2025-01-01' })] },
  ];
  w.eval('clients=__rows.map(dbRowToClient);carriers=[{name:"Zz Blue",contact:"Zz Rep",phone:"555",email:"rep@example.com",portal:"https://zz.example/agents",states:["MI","OH"],notes:"Zz note",active:true,plans:["Zz Gold","Zz Silver"]},{name:"Zz Old",active:false},{name:"Zz Unused"}];');
  w.localStorage.setItem('crm_carriers_seed_purged', '1');
  const saved = [];
  stub(w, { saveCarriers: () => saved.push(JSON.parse(JSON.stringify(w.carriers))) });
  return saved;
}
const rows = (w) => Array.from(w.document.querySelectorAll('#carrierList tbody tr'), (tr) => Array.from(tr.children, (td) => td.textContent.trim()));
const fill = (w, vals) => Object.keys(vals).forEach((k) => { const el = w.document.getElementById('cm_' + k); if (el.type === 'checkbox') el.checked = vals[k]; else el.value = vals[k]; });

test('the directory lists active carriers with support, states, plan and active-policy counts', () => {
  const w = loadApp(); setup(w);
  w.renderCarriers();
  const r = rows(w);
  assert.deepStrictEqual(r.map((x) => x[0].split('Zz note')[0]), ['Zz Blue', 'Zz Unused'], 'inactive hidden');
  assert.deepStrictEqual(r[0].slice(1, 7), ['Zz Rep · 555 · rep@example.com', 'Open', 'MI, OH', '2', '1', 'Active'],
    'one Active client with a current Zz Blue plan; the Lost client and the removed plan do not count');
  w.document.getElementById('carrierShowInactive').checked = true;
  w.renderCarriers();
  assert.strictEqual(rows(w).length, 3);
  assert.strictEqual(rows(w)[1][6], 'Inactive');
});

test('search covers name, contact, email, phone, states, notes and plans', () => {
  const w = loadApp(); setup(w);
  const find = (q) => { w.document.getElementById('carrierSearch').value = q; w.renderCarriers(); return rows(w).map((x) => x[0].split('Zz note')[0]); };
  for (const q of ['blue', 'zz rep', 'rep@example', '555', 'oh', 'zz note', 'silver']) assert.deepStrictEqual(find(q), ['Zz Blue'], q);
  assert.deepStrictEqual(find('nothing-like-this'), []);
});

test('adding checks the name is new (ignoring case and spaces), the portal is https, and the email', () => {
  const w = loadApp(); const saved = setup(w);
  w.openCarrierModal(null);
  const err = () => w.document.getElementById('cm_error').textContent;
  fill(w, { name: '  zz   BLUE ' }); w.saveCarrierModal();
  assert.match(err(), /already a carrier called "Zz Blue"/);
  fill(w, { name: 'Zz New', portal: 'http://zz.example' }); w.saveCarrierModal();
  assert.match(err(), /https:\/\//);
  fill(w, { portal: 'javascript:alert(1)' }); w.saveCarrierModal();
  assert.match(err(), /https:\/\//);
  fill(w, { portal: 'https://zz.example/p', email: 'nope' }); w.saveCarrierModal();
  assert.match(err(), /email/);
  fill(w, { email: '', states: 'mi, Oh; xx  MI', plans: 'Zz A\n\nzz a\nZz B' }); w.saveCarrierModal();
  assert.strictEqual(saved.length, 1);
  const added = saved[0].find((c) => c.name === 'Zz New');
  assert.deepStrictEqual(added.states, ['MI', 'OH', 'XX']);
  assert.deepStrictEqual(added.plans, ['Zz A', 'Zz B'], 'blank and repeated plans dropped');
  assert.strictEqual(added.active, true);
  assert.strictEqual(w.document.getElementById('carrierModal').style.display, 'none');
});

test('a carrier clients use can be edited and deactivated, not renamed or removed', () => {
  const w = loadApp(); const saved = setup(w);
  const confirms = [];
  stub(w, { showConfirm: (m, ok) => { confirms.push(m); ok(); } });
  w.openCarrierModal(0);
  assert.strictEqual(w.document.getElementById('cm_plans').value, 'Zz Gold\nZz Silver');
  fill(w, { name: 'Zz Blue Cross' }); w.saveCarrierModal();
  assert.match(w.document.getElementById('cm_error').textContent, /mark this one inactive/);
  w.removeCarrierFromModal();
  assert.match(w.document.getElementById('cm_error').textContent, /can't be removed/);
  assert.strictEqual(saved.length, 0);
  fill(w, { name: 'Zz Blue', active: false, contact: 'Zz New Rep' }); w.saveCarrierModal();
  const blue = saved[0].find((c) => c.name === 'Zz Blue');
  assert.strictEqual(blue.active, false);
  assert.strictEqual(blue.contact, 'Zz New Rep');
  const unused = w.carriers.findIndex((c) => c.name === 'Zz Unused');
  w.openCarrierModal(unused);
  w.removeCarrierFromModal();
  assert.match(confirms[0], /Remove carrier "Zz Unused"/);
  assert.ok(!w.carriers.some((c) => c.name === 'Zz Unused'));
});

test('View clients opens Reports on the clients the count shows; inactive carriers are not suggested on the client form', () => {
  const w = loadApp(); setup(w);
  const opened = [];
  stub(w, { openReport: (f) => opened.push(JSON.parse(JSON.stringify(f))) });
  w.viewCarrierPolicies(0);
  assert.deepStrictEqual(opened, [{ template: 'active', carrier: 'Zz Blue' }]);
  w.eval('clients.push(Object.assign({}, clients[0], {_id: 991, f_status: "Cancelled"}))');
  assert.strictEqual(w.carrierPolicyCount('Zz Blue'), w.runReportSpec(opened[0]).rows.length, 'the count and the list agree (Round E)');
  w.document.body.insertAdjacentHTML('beforeend', '<input id="f_planCarrier"><div id="carrierACList"></div><input id="f_planName"><div id="planNameACList"></div>');
  const inp = w.document.getElementById('f_planCarrier');
  inp.value = 'zz'; w.carrierAC(inp);
  const names = w.document.getElementById('carrierACList').textContent;
  assert.ok(names.includes('Zz Blue') && !names.includes('Zz Old'));
  inp.value = 'Zz Blue';
  w.eval('clients[0].f_planName="Zz Other"');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(w._knownPlanNames())), ['Zz Gold', 'Zz Silver', 'Zz Other'], 'known plans first');

  // Plan Name suggests while typing, stays out of the way of a paste, and a pick fills the box.
  const pn = w.document.getElementById('f_planName');
  const list = w.document.getElementById('planNameACList');
  const type = (v, how) => { pn.value = v; w.planNameAC(pn, { inputType: how || 'insertText' }); return list.style.display; };
  assert.strictEqual(type('g'), 'none', 'one letter is too little to go on');
  assert.strictEqual(type('gol'), 'block');
  assert.strictEqual(list.textContent, 'Zz Gold');
  assert.strictEqual(type('zz gold', 'insertFromPaste'), 'none');
  assert.strictEqual(type('Zz Go', 'insertFromPaste'), 'none', 'nothing pops up on a paste');
  type('oth');
  list.firstChild.onmousedown();
  assert.strictEqual(pn.value, 'Zz Other');
  assert.strictEqual(list.style.display, 'none');
  pn.value = '  Zz   Pasted Plan ';
  w.planNameDone(pn);
  assert.strictEqual(pn.value, 'Zz Pasted Plan', 'stray spaces from a copy are dropped');
  w.eval('clients[0].f_planName="<img src=x> Plan"');
  type('img');
  assert.ok(!list.querySelector('img') && list.textContent.includes('<img src=x> Plan'), 'names are shown as text');
});

test('carrier text is escaped; the portal link only ever opens https', () => {
  const w = loadApp(); setup(w);
  w.eval('carriers[0].name="<img src=x>";carriers[0].notes="<b>n</b>";carriers[0].contact="<img src=c>";carriers[0].portal="https://zz.example/\\"><img src=y>"');
  w.renderCarriers();
  assert.ok(!w.document.querySelector('#carrierList img, #carrierList b b'));
  assert.ok(w.document.querySelector('#carrierList a').getAttribute('href').startsWith('https://'));
});

test('Settings lists feed every picker: plan types and agents included; a synced list reloads', () => {
  const w = loadApp(); resetStorage(w);
  w.document.body.insertAdjacentHTML('beforeend', '<select id="f_planType"></select><select id="filterPlan"></select><select id="as_planType"></select><select id="as_agent"></select>');
  w.eval('_settingsPlanTypes=["Zz Group"];_settingsAgents=["Zz Agent"];');
  w.applySettingsToDropdowns();
  const opts = (id) => Array.from(w.document.getElementById(id).options, (o) => o.value);
  assert.deepStrictEqual(opts('f_planType'), ['', 'Zz Group']);
  assert.deepStrictEqual(opts('filterPlan'), ['', 'Zz Group']);
  assert.deepStrictEqual(opts('as_planType'), ['', 'Zz Group']);
  assert.deepStrictEqual(opts('as_agent'), ['', 'Zz Agent']);
  const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const sync = src.slice(src.indexOf('Re-read into memory and repaint'), src.indexOf('if(_upgradeLeadSources())saveSettings();'));
  assert.match(sync, /loadSettingsExtras\(\)/, 'plan types re-read after the server copy arrives');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(!/Project \/ Campaign Codes/.test(html), 'no list that feeds nothing');
});
