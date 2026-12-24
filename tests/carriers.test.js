'use strict';
// Carriers: the list, one carrier's page, saving under a version, the appointment reminder, and picking a
// plan on a client. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { loadApp, resetStorage, stub } = require('./harness');

const tick = () => new Promise((r) => setTimeout(r, 0));
const plain = (x) => JSON.parse(JSON.stringify(x));
const CAR = (id, name, x) => Object.assign({ id, name, version: '000000000000000' + id, hidden: false, old_names: [], states: [], contacts: [], appointments: [], support_phone: null, support_email: null, portal_url: null, website: null, notes: null }, x);
const BLUE = () => CAR(1, 'Zz Blue', { support_phone: '1-555-010-0001', portal_url: 'https://zz.example/agents', old_names: ['Zz Azure'],
  states: [{ state: 'MI', member_phone: '1-555-010-0002', local_name: 'Zz Blue of Mich', note: null }, { state: 'OH', member_phone: null, local_name: null, note: null }],
  contacts: [{ name: 'Zz Rep', role: 'Manager', phone: '555', email: 'rep@example.com', states: null, note: null }],
  appointments: [{ agent: 'Zz Agent', state: 'MI', writing_number: '007', status: 'Active' }] });
const PLAN = (x) => Object.assign({ id: 9, carrier_id: 1, carrier: 'Zz Blue', source: 'gov', plan_year: 2027, state: 'MI', gov_plan_id: '12345MI0010001', plan_name: 'Zz Blue Silver 1', plan_type: 'HMO', metal_level: 'Silver',
  deductible: 5000, moop: 9000, family_deductible: 10000, family_moop: 18000, drug_deductible: null, benefits_url: 'https://zz.example/sbc.pdf', brochure_url: null, formulary_url: null, network_url: 'javascript:alert(1)',
  hidden: false, version: '00000000000000AA', variants: { 73: { ded: 4000, moop: 7000 }, 87: { ded: 800, moop: 3000 }, 94: { ded: 0, moop: 1500 } } }, x);

function setup(w, answer) {
  resetStorage(w);
  const d = w.document;
  if (!d.getElementById('carrierModal')) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    d.body.insertAdjacentHTML('beforeend', html.slice(html.indexOf('<div id="viewCarriers"'), html.indexOf('<!-- RECENT RECORDS VIEW -->')));
    ['planCarrier', 'planName', 'type', 'level', 'deductible', 'comoop', 'planType', 'healthEffective', 'resSt', 'resCounty', 'agent'].forEach((k) => { if (!d.getElementById('f_' + k)) d.body.insertAdjacentHTML('beforeend', '<input id="f_' + k + '">'); });
    d.body.insertAdjacentHTML('beforeend', '<div id="carrierACList"></div><div id="planNameACList"></div><div id="appointmentNote"></div><div id="planPicked"></div>');
  }
  d.querySelectorAll('input[id^="f_"]').forEach((el) => { el.value = ''; });
  const sent = [];
  stub(w, { fetch: (url, o) => {
    const body = o && o.body ? JSON.parse(o.body) : null, path_ = String(url).replace(/^.*\/api/, '');
    sent.push({ path: path_, body });
    const [status, out] = (answer && answer(path_, body)) || [200, {}];
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(plain(out)) });
  }, loadClients: () => sent.push({ path: 'clients again' }) });
  w.__cars = [BLUE(), CAR(2, 'Zz Hid', { hidden: true }), CAR(3, 'Zz Plain')];
  w.eval('_apiToken="fake";clients=[];carriers=__cars;_carriersState="ready";_carriersLoose=[];_settingsAgents=["Zz Agent","Zz Two"];Object.assign(_car,{id:null,tab:"overview",q:"",hidden:false,loose:false,plans:null,year:null,st:"",pq:""});_planPick=null;');
  d.getElementById('carrierModal').style.display = 'none';
  w.renderCarriers();
  return { d, sent, click: (s) => { const el = d.querySelector(s); assert.ok(el, 'no ' + s); el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); },
    names: () => Array.from(d.querySelectorAll('#carrierList .cr-name'), (b) => b.textContent),
    type: (id, v) => { const el = d.getElementById(id); el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); },
    form: (v) => Object.keys(v).forEach((k) => { d.getElementById('cf_' + k).value = v[k]; }) };
}

test('the list is the name, the agent line and the login page; hidden ones stay out until asked for', () => {
  const w = loadApp(), t = setup(w);
  assert.deepStrictEqual(t.names(), ['Zz Blue', 'Zz Plain']);
  const row = t.d.querySelector('#carrierList tbody tr');
  assert.deepStrictEqual(Array.from(row.querySelectorAll('a'), (a) => a.getAttribute('href')), ['tel:15550100001', 'https://zz.example/agents']);
  assert.ok(!/client/i.test(t.d.getElementById('carrierList').textContent), 'no client counts');
  for (const q of ['azure', 'mich', 'rep@example', '0001']) { t.type('carrierSearch', q); assert.deepStrictEqual(t.names(), ['Zz Blue'], q); }
  t.type('carrierSearch', '');
  const tick_ = t.d.getElementById('carrierShowHidden'); tick_.checked = true; tick_.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.deepStrictEqual(t.names(), ['Zz Blue', 'Zz Hid', 'Zz Plain']);
});

test('one carrier: four parts, and a change sends only itself with the version it was made on', async () => {
  const w = loadApp();
  const t = setup(w, (p, b) => [200, Object.assign(BLUE(), { version: 'BB', contacts: b.contacts || [] })]);
  t.click('[data-car="1"]');
  assert.deepStrictEqual(Array.from(t.d.querySelectorAll('.cr-menu button'), (b) => b.textContent), ['Overview', 'Contacts', 'Appointments', 'Plans']);
  assert.ok(/Not confirmed/.test(t.d.querySelector('.cr-table').textContent), 'a missing phone says so');
  t.click('[data-car-tab="contacts"]');
  t.click('[data-car-add="contacts"]');
  t.form({ name: 'Zz New' });
  await w.saveCarForm();
  assert.strictEqual(t.sent[0].path, '/health-carriers/1');
  assert.deepStrictEqual([t.sent[0].body.expected_version, Object.keys(t.sent[0].body), t.sent[0].body.contacts.map((c) => c.name)], ['0000000000000001', ['expected_version', 'contacts'], ['Zz Rep', 'Zz New']]);
  assert.strictEqual(t.d.getElementById('carrierModal').style.display, 'none');
  assert.ok(/Zz New/.test(t.d.querySelector('.cr-body').textContent));
});

test('one appointment form can cover several states', async () => {
  const w = loadApp(), t = setup(w, () => [200, BLUE()]);
  w.openCarrier(1, 'appointments');
  t.click('[data-car-add="appointments"]');
  t.form({ agent: 'Zz Two', state: 'mi, oh', writing_number: '9' });
  await w.saveCarForm();
  assert.deepStrictEqual(t.sent[0].body.appointments.map((a) => a.agent + a.state + a.writing_number), ['Zz AgentMI007', 'Zz TwoMI9', 'Zz TwoOH9']);
});

test('a new name says how many clients change, and only a yes sends that number', async () => {
  const w = loadApp();
  let t = setup(w, (p, b) => (b.clients === 4 ? [200, Object.assign(BLUE(), { name: 'Zz Sky', clients_changed: 4 })] : [409, { error: 'x', rename: { clients: 4, from: 'Zz Blue', to: 'Zz Sky' } }]));
  const said = [];
  stub(w, { showConfirm: (m, ok, o) => { said.push(m); (said.length === 1 ? o.onCancel : ok)(); } });
  w.openCarrier(1); t.click('[data-car-edit="name"]'); t.form({ name: 'Zz Sky' });
  await w.saveCarForm();
  assert.match(said[0], /"Zz Blue" to "Zz Sky" on 4 clients/);
  assert.strictEqual(t.sent.length, 1, 'a no sends nothing more');
  assert.strictEqual(t.d.getElementById('carrierModal').style.display, 'flex', 'what was typed is still there');
  await w.saveCarForm();
  assert.strictEqual(t.sent[2].body.clients, 4);
  assert.ok(t.sent.some((s) => s.path === 'clients again'), 'the client list shows the new name');
  assert.strictEqual(w.carriers.find((c) => c.id === 1).name, 'Zz Sky');
});

test('a carrier someone else changed first: nothing is overwritten and their version shows', async () => {
  const w = loadApp(), t = setup(w, () => [409, { error: 'changed', current: Object.assign(BLUE(), { version: 'CC', notes: 'Zz theirs' }) }]);
  w.openCarrier(1); t.click('[data-car-edit="notes"]'); t.form({ notes: 'Zz mine' });
  await w.saveCarForm();
  assert.match(t.d.getElementById('cf_error').textContent, /Someone else changed/);
  assert.strictEqual(w.carriers.find((c) => c.id === 1).notes, 'Zz theirs');
});

test('names on clients that are not on the list are shown, and only a person joins them to a carrier', async () => {
  const w = loadApp(), t = setup(w, () => [200, BLUE()]);
  w.eval('_carriersLoose=["Zz Bleu"]'); w.renderCarriers();
  t.click('[data-loose-open]');
  const pick = t.d.querySelector('[data-loose-same]'); pick.value = '1'; pick.dispatchEvent(new w.Event('change', { bubbles: true }));
  await tick(); await tick(); await tick();
  assert.strictEqual(t.sent[0].body.also_called, 'Zz Bleu');
  assert.strictEqual(t.d.getElementById('carrierLoose').textContent, '');
});

test('the appointment reminder: only with appointments filled in, only when none is active there', () => {
  const w = loadApp(), t = setup(w);
  assert.strictEqual(w.appointmentNote('zz azure', 'Zz Agent', 'mi'), '', 'an old name, and a good appointment');
  assert.strictEqual(w.appointmentNote('Zz Blue', 'Zz Agent', 'OH'), 'Zz Agent has no active appointment with Zz Blue in OH.');
  assert.ok(w.appointmentNote('Zz Blue', 'Zz Two', 'MI'));
  w.eval('carriers[0].appointments[0].status="Pending"');
  assert.ok(w.appointmentNote('Zz Blue', 'Zz Agent', 'MI'));
  for (const x of [['Zz Plain', 'Zz Agent', 'MI'], ['Zz Unknown', 'Zz Agent', 'MI'], ['Zz Blue', '', 'MI'], ['Zz Blue', 'Zz Agent', '']]) assert.strictEqual(w.appointmentNote(...x), '');
  t.d.getElementById('f_planCarrier').value = 'Zz Blue'; t.d.getElementById('f_agent').value = 'Zz Agent'; t.d.getElementById('f_resSt').value = 'OH';
  w.showAppointmentNote();
  assert.ok(t.d.getElementById('appointmentNote').textContent);
});

test('typing a plan name offers the plans for that year and county; Silver asks which version; everything fills', async () => {
  const w = loadApp(), t = setup(w, () => [200, { plans: [PLAN()], county: true }]);
  const pn = t.d.getElementById('f_planName'), list = t.d.getElementById('planNameACList');
  t.d.getElementById('f_resSt').value = 'MI'; t.d.getElementById('f_resCounty').value = 'Wayne'; t.d.getElementById('f_healthEffective').value = '2027-02-01';
  await new Promise((r) => setTimeout(r, 40));   // an earlier form's own focus is done
  pn.focus(); pn.value = 'silv'; w.planNameAC(pn, { inputType: 'insertText' });
  await new Promise((r) => setTimeout(r, 260));
  assert.deepStrictEqual(t.sent[0], { path: '/health-plan-catalog-search', body: { text: 'silv', year: 2027, state: 'MI', county: 'Wayne', carrier: '', market: '' } });
  list.children[0].onmousedown();
  assert.deepStrictEqual(Array.from(list.querySelectorAll('b'), (b) => b.textContent), ['Regular Silver', 'Silver 73', 'Silver 87', 'Silver 94']);
  list.children[4].onmousedown();
  const v = (k) => t.d.getElementById('f_' + k).value;
  assert.deepStrictEqual([v('planName'), v('planCarrier'), v('type'), v('level'), v('deductible'), v('comoop'), v('planType')], ['Zz Blue Silver 1', 'Zz Blue', 'HMO', 'Silver', '$0.00', '$1500.00', 'ACA/Marketplace']);
  const line = t.d.getElementById('planPicked');
  assert.match(line.textContent, /healthcare.gov plan for 2027, Silver 94, ID 12345MI0010001/);
  assert.deepStrictEqual(Array.from(line.querySelectorAll('a'), (a) => a.getAttribute('href')), ['https://zz.example/sbc.pdf'], 'only web links');
  assert.match(line.textContent, /Benefits summary \(regular Silver only\)/);
  assert.strictEqual(w._planPickNow().info.silver, '94');
  pn.value = 'Something else'; w.planNameDone(pn);
  assert.strictEqual(w._planPickNow(), null, 'another plan does not keep this one\'s ID');
  assert.strictEqual(line.textContent, '');
});

test('with no state on the client yet, the plan box says what is missing instead of offering nothing', () => {
  const w = loadApp(), t = setup(w), pn = t.d.getElementById('f_planName'), list = t.d.getElementById('planNameACList');
  pn.value = 'silver'; w.planNameAC(pn, { inputType: 'insertText' });
  assert.match(list.textContent, /ZIP below/);
  assert.strictEqual(list.style.display, 'block');
  assert.strictEqual(t.sent.length, 0);
});

test('the plan box says it is looking, says when more match, and says when the list could not be reached', async () => {
  const w = loadApp();
  let answer = [200, { plans: [PLAN()], more: true, county: true }];
  const t = setup(w, () => answer), pn = t.d.getElementById('f_planName'), list = t.d.getElementById('planNameACList');
  w.eval('clients=[{f_planName:"Zz Other Silver"}]');
  t.d.getElementById('f_resSt').value = 'MI';
  await new Promise((r) => setTimeout(r, 40));   // an earlier form's own focus is done
  const look = async () => { pn.focus(); pn.value = 'silver'; w.planNameAC(pn, { inputType: 'insertText' }); const first = list.textContent; await new Promise((r) => setTimeout(r, 260)); return first; };
  assert.strictEqual(await look(), 'Looking up plans…', 'nothing to pick yet');
  assert.match(list.textContent, /^Zz Blue Silver 1.*Zz Other Silver.*More plans match/);
  answer = [500, { error: 'x' }];
  await look();
  assert.match(list.textContent, /^Zz Other Silver.*could not be reached/);
});

test('plan names other clients have still show without the server, never on a paste, and always as text', () => {
  const w = loadApp(), t = setup(w);
  w.eval('clients=[{f_planName:"Zz Other"},{f_planName:"<img src=x> Plan"}]');
  const pn = t.d.getElementById('f_planName'), list = t.d.getElementById('planNameACList');
  const type = (v, how) => { pn.value = v; w.planNameAC(pn, { inputType: how || 'insertText' }); return list.style.display; };
  assert.deepStrictEqual([type('o'), type('oth'), type('Zz Oth', 'insertFromPaste')], ['none', 'block', 'none']);
  type('oth'); list.children[0].onmousedown();
  assert.deepStrictEqual([pn.value, list.style.display], ['Zz Other', 'none']);
  pn.value = '  Zz   Pasted Plan '; w.planNameDone(pn);
  assert.strictEqual(pn.value, 'Zz Pasted Plan');
  type('img');
  assert.ok(!list.querySelector('img') && list.textContent.includes('<img src=x> Plan'));
});

// Three links, and only for the version that has one.
const SBC = () => ({ 73: { ded: 4000, moop: 7000, sbc: 'https://zz.example/73.pdf' }, 87: { ded: 800, moop: 3000 }, 94: { ded: 0, moop: 1500, sbc: 'https://zz.example/94.pdf' } });
test('each Silver version has its own benefits summary; a client gets theirs, and a regular one is never passed off as theirs', async () => {
  const w = loadApp(), t = setup(w), line = t.d.getElementById('planPicked');
  const first = () => { const a = line.querySelector('a'); return [a.getAttribute('href'), a.textContent]; };
  w.pickPlan(PLAN({ variants: SBC() }), '94');
  assert.deepStrictEqual(first(), ['https://zz.example/94.pdf', 'Benefits summary']);
  assert.strictEqual(w._planPickNow().info.benefits_for, '94');
  w.pickPlan(PLAN({ variants: SBC() }), '87');
  assert.deepStrictEqual(first(), ['https://zz.example/sbc.pdf', 'Benefits summary (regular Silver only)']);
  w.pickPlan(PLAN({ variants: SBC() }), '');
  assert.deepStrictEqual(first(), ['https://zz.example/sbc.pdf', 'Benefits summary']);
  // A plan saved on a client before the versions had links.
  assert.match(w._planInfoLine({ name: 'Zz', source: 'gov', year: 2027, silver: '73', benefits_url: 'https://zz.example/sbc.pdf' }, 'x'), /Benefits summary \(regular Silver only\)/);

  const body = t.d.getElementById('planInfoBody'), links = (q) => Array.from(body.querySelectorAll(q + ' a'), (a) => a.getAttribute('href'));
  w._openPlan(PLAN({ variants: SBC() }));
  assert.deepStrictEqual(Array.from(body.querySelectorAll('tbody tr'), (tr) => { const a = tr.querySelector('a'); return [tr.cells[0].textContent, a && a.getAttribute('href')]; }),
    [['Regular', 'https://zz.example/sbc.pdf'], ['Silver 73', 'https://zz.example/73.pdf'], ['Silver 87', null], ['Silver 94', 'https://zz.example/94.pdf']]);
  assert.deepStrictEqual(links('.cr-links'), [], 'not listed twice');
  w._openPlan(PLAN());
  assert.match(body.querySelector('.cr-links').textContent, /^Benefits summary \(regular Silver only\)$/);
  assert.strictEqual(body.querySelectorAll('th').length, 5);
  w._openPlan(PLAN({ metal_level: 'Gold', variants: null }));
  assert.strictEqual(body.querySelector('.cr-links').textContent, 'Benefits summary');
});

test('the Plans part: a year at a time, off-market marked, and a healthcare.gov plan can only be hidden', async () => {
  const w = loadApp();
  const t = setup(w, (p) => (/catalog\?carrier=1$/.test(p) ? [200, { plans: [PLAN(), PLAN({ id: 10, plan_name: 'Zz Own', source: 'own', gov_plan_id: null, state: null, variants: null }), PLAN({ id: 11, plan_name: 'Zz Older', plan_year: 2026 })] }] : [200, {}]));
  w.openCarrier(1, 'plans');
  await tick(); await tick(); await tick();
  const names = () => Array.from(t.d.querySelectorAll('.cr-plans .cr-name'), (b) => b.textContent);
  assert.deepStrictEqual(names(), ['Zz Blue Silver 1', 'Zz Own']);
  assert.ok(/Off-market/.test(t.d.querySelector('.cr-plans').textContent));
  t.click('[data-plan="9"]');
  assert.match(t.d.getElementById('planInfoBody').textContent, /Silver 94\$0\$1,500/);
  assert.strictEqual(t.d.getElementById('planInfoEdit').style.display, 'none');
  t.click('[data-plan-year="2026"]');
  assert.deepStrictEqual(names(), ['Zz Older']);
});

test('carrier text is escaped, and hidden carriers are not suggested on a client', () => {
  const w = loadApp(), t = setup(w);
  w.eval('carriers[0].name="Zz <img src=x>";carriers[0].notes="<img src=n>";carriers[0].portal_url="javascript:alert(1)";carriers[0].contacts[0].name="<img src=c>"');
  w.renderCarriers(); assert.ok(!t.d.querySelector('#carrierList img') && !t.d.querySelector('#carrierList .cr-login a'));
  for (const tab of ['overview', 'contacts', 'appointments']) { w.openCarrier(1, tab); assert.ok(!t.d.querySelector('#carrierPage img'), tab); }
  const inp = t.d.getElementById('f_planCarrier'); inp.value = 'zz'; w.carrierAC(inp);
  assert.ok(!/Zz Hid/.test(t.d.getElementById('carrierACList').textContent));
});

test('Settings lists feed every picker: plan types and agents included', () => {
  const w = loadApp(); resetStorage(w);
  ['f_planType', 'f_agent'].forEach((id) => { const el = w.document.getElementById(id); if (el) el.remove(); });
  w.document.body.insertAdjacentHTML('beforeend', '<select id="f_planType"></select><select id="filterPlan"></select><select id="as_planType"></select><select id="as_agent"></select>');
  w.eval('clients=[];_listsState="ready";_settingsPlanTypes=["Zz Group"];_settingsAgents=["Zz Agent"];');
  w.applySettingsToDropdowns();
  const opts = (id) => Array.from(w.document.getElementById(id).options, (o) => o.value);
  assert.deepStrictEqual(opts('f_planType'), ['', 'Zz Group']);
  assert.deepStrictEqual(opts('filterPlan'), ['', 'Zz Group']);
  assert.deepStrictEqual(opts('as_planType'), ['', 'Zz Group']);
  assert.deepStrictEqual(opts('as_agent'), ['', 'Zz Agent']);
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(!/Project \/ Campaign Codes/.test(html), 'no list that feeds nothing');
});

// ── Medicare ──
const MED = (x) => Object.assign({ id: 20, carrier_id: 1, carrier: 'Zz Blue', source: 'gov', market: 'medicare', medicare_kind: 'MAPD', plan_year: 2027, state: 'MI', gov_plan_id: 'H1234-001-0', plan_name: 'Zz Blue Advantage', plan_type: 'HMO-POS',
  premium: 24.5, deductible: null, moop: 5900, drug_deductible: 300, star_rating: 4.5, snp: null, snp_for: null, sanctioned: false, metal_level: null, hidden: false, version: '00000000000000AC', variants: null }, x);
function medForm(w, answer) {
  const t = setup(w, answer), d = t.d;
  ['totalPremium', 'premium', 'subsidy'].forEach((k) => { if (!d.getElementById('f_' + k)) d.body.insertAdjacentHTML('beforeend', '<div class="field"><input id="f_' + k + '"></div>'); d.getElementById('f_' + k).value = ''; });
  if (!d.getElementById('f_hasMedicare')) d.body.insertAdjacentHTML('beforeend', '<input type="checkbox" id="f_hasMedicare"><div id="medicareFields" style="display:none"></div>');
  d.getElementById('f_hasMedicare').checked = false;
  d.getElementById('f_planType').outerHTML = '<select id="f_planType"><option value="">Select</option><option>ACA/Marketplace</option><option>Medicare</option></select>';
  t.v = (k) => d.getElementById('f_' + k).value;
  t.set = (k, v) => { const el = d.getElementById('f_' + k); el.value = v; el.dispatchEvent(new w.Event('change', { bubbles: true })); };
  return t;
}

test('Medicare: the box looks in the Medicare list, and a pick fills the premium and maximum with no level or subsidy', async () => {
  const w = loadApp(), t = medForm(w, () => [200, { plans: [MED()], county: true }]), pn = t.d.getElementById('f_planName'), list = t.d.getElementById('planNameACList');
  t.d.getElementById('f_resSt').value = 'MI';
  t.set('planType', 'Medicare');
  assert.strictEqual(t.d.getElementById('f_hasMedicare').checked, true, 'their Medicare number and dates are asked for');
  assert.strictEqual(t.d.getElementById('f_subsidy').closest('.field').style.display, 'none');
  t.set('level', 'Gold'); t.d.getElementById('f_deductible').value = '$900.00';
  await new Promise((r) => setTimeout(r, 40));
  pn.focus(); pn.value = 'adv'; w.planNameAC(pn, { inputType: 'insertText' });
  await new Promise((r) => setTimeout(r, 260));
  assert.strictEqual(t.sent[0].body.market, 'medicare');
  assert.match(list.textContent, /MAPD HMO-POS, \$24\.50 a month, MOOP \$5,900, 4\.5 stars, H1234-001-0/);
  pn.value = ''; list.children[0].onmousedown();
  assert.deepStrictEqual(['planName', 'planCarrier', 'type', 'level', 'deductible', 'comoop', 'totalPremium', 'premium', 'planType'].map(t.v),
    ['Zz Blue Advantage', 'Zz Blue', 'MAPD', '', '', '$5900.00', '$24.50', '$24.50', 'Medicare'], 'the drug deductible is not passed off as the plan\'s');
  assert.match(t.d.getElementById('planPicked').textContent, /^Medicare plan for 2027, MAPD HMO-POS, drug deductible \$300, 4\.5 stars, ID H1234-001-0/);
  assert.strictEqual(w._planPickNow().id, 'H1234-001-0');
  w.pickPlan(MED({ medicare_kind: 'PDP', plan_name: 'Zz Rx', plan_type: null, moop: null, drug_deductible: 615, sanctioned: true }));
  assert.deepStrictEqual(['type', 'deductible', 'comoop'].map(t.v), ['PDP', '$615.00', ''], 'a drug plan\'s deductible is its own');
  assert.match(t.d.getElementById('planPicked').textContent, /Under a Medicare sanction/);
});

test('the Marketplace box asks only for Marketplace plans, and an amount in a hidden box shows it', () => {
  const w = loadApp(), t = medForm(w, () => [200, { plans: [] }]);
  t.d.getElementById('f_subsidy').value = '$10.00';
  t.set('planType', 'Medicare');
  assert.strictEqual(t.d.getElementById('f_subsidy').closest('.field').style.display, '', 'nothing saved is hidden');
  t.d.getElementById('f_subsidy').value = ''; t.set('planType', 'ACA/Marketplace');
  assert.strictEqual(t.d.getElementById('f_subsidy').closest('.field').style.display, '');
});

test('Medigap: the standard letters, without asking the server', () => {
  const w = loadApp(), t = medForm(w), pn = t.d.getElementById('f_planName'), list = t.d.getElementById('planNameACList');
  t.set('planType', 'Medicare'); t.d.getElementById('f_type').value = 'Med Supp';
  const names = (q) => { pn.value = q; w.planNameAC(pn, { inputType: 'insertText' }); return Array.from(list.children, (x) => x.textContent); };
  assert.deepStrictEqual(names('g'), ['Medicare Supplement Plan G', 'Medicare Supplement Plan High Deductible G']);
  assert.strictEqual(names('plan').length, 12);
  assert.strictEqual(t.sent.length, 0);
});

test('appointments are for the Marketplace or Medicare, and one does not cover the other', async () => {
  const w = loadApp(), t = setup(w, (p, b) => [200, Object.assign(BLUE(), { appointments: b.appointments })]);
  assert.strictEqual(w.appointmentNote('Zz Blue', 'Zz Agent', 'MI', true), '', 'none tracked for Medicare yet');
  w.eval('carriers[0].markets=["aca","medicare"];carriers[0].appointments.push({agent:"Zz Two",state:"MI",writing_number:null,status:"Active",market:"medicare"});');
  assert.match(w.appointmentNote('Zz Blue', 'Zz Agent', 'MI', true), /no active Medicare appointment/);
  assert.strictEqual(w.appointmentNote('Zz Blue', 'Zz Agent', 'MI', false), '');
  t.click('[data-car="1"]'); t.click('[data-car-tab="appointments"]'); t.click('[data-car-add="appointments"]');
  assert.strictEqual(t.d.getElementById('cf_market').value, 'both');
  t.form({ agent: 'Zz Two' });
  const st = t.d.querySelector('#carrierModal [name="cf_states"], #cf_states') || t.d.getElementById('cf_state');
  st.value = 'OH';
  await w.saveCarForm();
  assert.deepStrictEqual(t.sent[0].body.appointments.slice(-2).map((a) => [a.agent, a.state, a.market]), [['Zz Two', 'OH', 'aca'], ['Zz Two', 'OH', 'medicare']]);
});

test('the carrier list can show only Medicare carriers, and Plans switches between the two lists', async () => {
  const w = loadApp(), t = setup(w, () => [200, { plans: [PLAN(), MED(), MED({ id: 21, plan_name: 'Zz Care', gov_plan_id: 'H1234-002-0', snp: 'C-SNP', snp_for: 'Diabetes mellitus', sanctioned: true })] }]);
  w.eval('carriers[0].markets=["aca","medicare"];');
  const pick = (v) => { const el = t.d.getElementById('carrierSells'); el.value = v; el.dispatchEvent(new w.Event('change', { bubbles: true })); return t.names(); };
  assert.deepStrictEqual([pick('medicare'), pick('aca'), pick('')], [['Zz Blue'], ['Zz Blue', 'Zz Plain'], ['Zz Blue', 'Zz Plain']]);
  t.click('[data-car="1"]'); t.click('[data-car-tab="plans"]'); await tick(); await tick(); await tick();
  const body = () => t.d.querySelector('.cr-body').textContent;
  assert.match(body(), /Zz Blue Silver 1/); assert.doesNotMatch(body(), /Zz Blue Advantage/);
  t.click('[data-plan-market="medicare"]');
  assert.match(body(), /Zz Blue Advantage/); assert.doesNotMatch(body(), /Zz Blue Silver 1/);
  assert.match(body(), /H1234-001-0/);
  assert.match(body(), /Premium.*Drug deductible.*MOOP.*Stars/);
  w._openPlan(MED({ snp: 'C-SNP', snp_for: 'Diabetes mellitus', sanctioned: true }));
  assert.match(t.d.getElementById('planInfoBody').textContent, /under a sanction.*Premium\$24\.50.*4\.5 stars.*People with: Diabetes mellitus/s);
});
