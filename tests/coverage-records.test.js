'use strict';
// Phase 3 slice 2: the edit form saves plans and household as records when the server sends them
// (edit = History on the server, Remove = Past plans), and the old way when it doesn't. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, formDom, confirmOk } = require('./harness');

const tick = () => new Promise((r) => setTimeout(r, 0));
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
const clone = (o) => JSON.parse(JSON.stringify(o));

function shell(w) {
  formDom(w);
  const add = (id, html) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', html); };
  add('formTitle', '<div id="formTitle"></div>');
  add('deleteBtn', '<button id="deleteBtn"></button>');
  add('deleteBtn2', '<button id="deleteBtn2"></button>');
  add('viewForm', '<div id="viewForm" style="display:block"><div class="form-card"><div class="form-actions"></div></div></div>');
  add('healthPlanRec', '<div id="healthPlanRec"></div>');
  add('pastPlansForm', '<div id="pastPlansForm"></div>');
  add('ancilTypeSelect', '<select id="ancilTypeSelect"><option value=""></option><option>Life</option></select>');
}
function setup(w, record) {
  resetStorage(w); shell(w);
  const calls = { toasts: [], posts: [] };
  stub(w, {
    showView: () => {}, aiTrack: () => {}, addAuditEntry: () => {}, trackRecentRecord: () => {},
    loadCarriersToSelect: () => {}, loadClients: () => {}, toast: (m) => calls.toasts.push(String(m)),
    restoreCounty: () => {}, wireCopyableFields: () => {}, loadClientDocs: () => {}, loadClientAudit: () => {},
    fetch: (url, opts) => {
      if (opts && opts.method === 'POST') { calls.posts.push(JSON.parse(opts.body)); return resp(200, { id: 7, row_version: '00000000000000BB' }); }
      return resp(200, clone(record));
    },
  });
  w.eval('clients=[{_id:7,f_firstName:"Zzann",f_lastName:"Zztest"}];editingId=null;_readViewSupported=null;_formDirty=false;_saveInFlight=false;');
  w.history.replaceState(null, '', '#');
  return calls;
}
async function open(w) { w._openClient(7); await tick(); await tick(); await tick(); }
async function save(w) { w.saveClient(); await tick(); await tick(); await tick(); }
const val = (w, id, v) => { w.document.getElementById(id).value = v; };
const click = (w, el) => el.dispatchEvent(new w.Event('click', { bubbles: true }));

const V2 = {
  id: 7, first_name: 'Zzann', last_name: 'Zztest', row_version_hex: '00000000000000AA', records_v2: true,
  plan_name: 'Zz Gold', plan_carrier: 'Zz Carrier', plan_type: 'ACA/Marketplace', plan_network: 'PPO', plan_level: 'Gold',
  deductible: 'TBD', comoop: '$7,000.00', premium: '$175.00', health_effective: '2028-01-01',
  members_json: '[]', ancil_plans_json: '[]',
  members: [
    { member_id: 31, first_name: 'Zzkid', last_name: 'Zztest', relation: 'Child', dob: '2015-06-07', ssn: '900-44-4444', insured: 'Yes' },
    { member_id: 32, first_name: 'Zzspouse', last_name: 'Zztest', relation: 'Spouse', dob: 'TBD', ssn: '' },
  ],
  plans: [
    { plan_id: 1, line: 'Health', carrier: 'Zz Carrier', plan_name: 'Zz Gold', coverage_type: 'ACA/Marketplace', plan_type: 'PPO', metal_level: 'Gold',
      deductible: null, moop: 7000, total_premium: null, subsidy: null, premium: 175, effective_date: '2028-01-01', pay_date: null, plan_year: 2028,
      waive_dental: false, covers: { applicant: true, member_ids: [31] }, unreadable_values: { deductible: 'TBD' }, history: [] },
    { plan_id: 2, line: 'Dental', carrier: null, plan_name: 'Zz Dental', premium: 32, deductible: 250, effective_date: '2027-01-01',
      waive_dental: false, covers: { applicant: true, member_ids: [] }, history: [] },
    { plan_id: 3, line: 'Vision', plan_name: 'Zz Vision', premium: 9.5, covers: { applicant: false, member_ids: [32] }, history: [] },
  ],
  past_plans: [{ plan_id: 4, line: 'Accident', plan_name: 'Zz Old Accident', removed_at: '2026-11-01T00:00:00Z', history: [] }],
};

test('a client kept as records saves its plans and household as records, unchanged values kept', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  assert.ok(w.document.getElementById('pastPlansForm').textContent.includes('Zz Old Accident'), 'Past plans listed on the form');
  assert.match(w.document.getElementById('healthPlanRec').textContent, /Covers: Zzann, Zzkid/);
  await save(w);
  assert.strictEqual(calls.posts.length, 1);
  const b = calls.posts[0];
  assert.strictEqual(b.expected_version, '00000000000000AA');
  assert.deepStrictEqual(b.plans.map((p) => [p.plan_id, p.line]), [[1, 'Health'], [2, 'Dental'], [3, 'Vision']]);
  const h = b.plans[0];
  assert.strictEqual(h.deductible, null, '"TBD" is not sent as an amount');
  assert.deepStrictEqual(h.unreadable_values, { deductible: 'TBD' }, 'and stays kept as typed');
  assert.strictEqual(h.moop, 7000);
  assert.strictEqual(h.premium, 175);
  assert.strictEqual(h.plan_type, 'PPO');
  assert.deepStrictEqual(h.covers, { applicant: true, member_ids: [31], member_refs: [] });
  assert.strictEqual(b.plans[1].deductible, 250, 'a value the form does not show is kept');
  assert.deepStrictEqual(b.plans[2].covers, { applicant: false, member_ids: [32], member_refs: [] });
  assert.deepStrictEqual(b.members.map((m) => [m.member_id, m.first_name]), [[31, 'Zzkid'], [32, 'Zzspouse']]);
  assert.strictEqual(b.members[0].ssn, '', 'an SSN left as loaded is sent blank (kept on file)');
  assert.strictEqual(b.members[1].dob, 'TBD', 'a DOB kept as typed goes back unchanged');
});

test('a renewal is an edit of the same plan; a bad amount stops the save and says where', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  val(w, 'f_deductible', 'about 2k');
  await save(w);
  assert.strictEqual(calls.posts.length, 0);
  assert.ok(calls.toasts.some((t) => /Health plan: Deductible "about 2k" is not an amount/.test(t)));
  val(w, 'f_planName', 'Zz Gold 2029'); val(w, 'f_premium', '$190.00'); val(w, 'f_deductible', '$2,000.00');
  await save(w);
  const h = calls.posts[0].plans[0];
  assert.strictEqual(h.plan_id, 1);
  assert.strictEqual(h.plan_name, 'Zz Gold 2029');
  assert.strictEqual(h.premium, 190);
  assert.strictEqual(h.deductible, 2000);
  assert.deepStrictEqual(h.unreadable_values, {}, 'a real amount replaces the typed one');
});

test('Remove on another plan sends it no more (Past plans), and the dialog says so', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  const dental = w.document.querySelectorAll('#ancilContainer .ancil-row-wrap')[0];
  const x = dental.querySelector('.icon-btn');
  assert.match(x.getAttribute('onclick'), /ancilRemoveText\(this\)/);
  w.confirmRemoveRow(x, w.ancilRemoveText(x));
  assert.match(w.document.getElementById('confirmMessage').textContent, /Past plans/);
  confirmOk(w);
  await save(w);
  assert.deepStrictEqual(calls.posts[0].plans.map((p) => p.plan_id), [1, 3]);
});

test('Remove plan on the health plan moves it to Past plans; Undo puts it back', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  click(w, w.document.querySelector('[data-plan-remove]'));
  confirmOk(w);
  assert.strictEqual(w.document.getElementById('f_planName').value, '');
  assert.match(w.document.getElementById('healthPlanRec').textContent, /moves to Past plans/);
  click(w, w.document.querySelector('[data-plan-undo]'));
  assert.strictEqual(w.document.getElementById('f_planName').value, 'Zz Gold');
  click(w, w.document.querySelector('[data-plan-remove]'));
  confirmOk(w);
  await save(w);
  assert.deepStrictEqual(calls.posts[0].plans.map((p) => p.plan_id), [2, 3], 'no health plan sent');
});

test('a new plan for a new household member: no IDs; a new plan covers nobody until picked (Round J)', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  w.addMemberRow({ firstName: 'Zznew', relation: 'Child', dob: '2020-01-01' });
  w.addAncilRow({ type: 'Life', planName: 'Zz Life' });
  await save(w);
  const b = calls.posts[0];
  const nm = b.members[2];
  assert.strictEqual(nm.member_id, undefined);
  assert.ok(nm.ref && /^new\d+$/.test(nm.ref));
  const life = b.plans[3];
  assert.strictEqual(life.plan_id, undefined);
  assert.strictEqual(life.line, 'Life');
  assert.deepStrictEqual(life.covers, { applicant: false, member_ids: [], member_refs: [] });
});

test('Covers can be changed; a person removed from the household drops off every plan', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  const vision = w.document.querySelectorAll('#ancilContainer .ancil-row-wrap')[1];
  click(w, vision.querySelector('[data-covers-toggle]'));
  const boxes = vision.querySelectorAll('[data-cover]');
  assert.strictEqual(boxes.length, 3);
  const box = (k) => Array.from(boxes).find((b) => b.getAttribute('data-cover') === k);
  box('applicant').checked = true; box('applicant').dispatchEvent(new w.Event('change', { bubbles: true }));
  box('id:31').checked = true; box('id:31').dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.match(vision.querySelector('[data-covers-toggle]').textContent, /Zzann, Zzkid, Zzspouse/);
  w.document.querySelectorAll('#membersContainer .member-row-data')[1].remove();
  await save(w);
  assert.deepStrictEqual(calls.posts[0].plans[2].covers, { applicant: true, member_ids: [31], member_refs: [] });
  assert.deepStrictEqual(calls.posts[0].members.map((m) => m.member_id), [31]);
});

test('a changed household SSN is sent; after a records save, a second save waits for a reopen', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  w.document.querySelector('#membersContainer .member-row-data [data-field="ssn"]').value = '900-44-5555';
  await save(w);
  assert.strictEqual(calls.posts[0].members[0].ssn, '900-44-5555');
  await save(w);
  assert.strictEqual(calls.posts.length, 1, 'new IDs exist that this form does not know');
  assert.ok(calls.toasts.some((t) => /Reopen it|did not fully load/.test(t)), 'the second save is refused until a reopen');
  await open(w);
  await save(w);
  assert.strictEqual(calls.posts.length, 2);
});

test('a client not yet switched sends positions; a new plan covers nobody until picked', async () => {
  const w = loadApp();
  const legacy = clone(V2);
  legacy.records_v2 = false;
  legacy.members = legacy.members.map((m, i) => Object.assign(m, { member_id: null, index: i }));
  legacy.plans = legacy.plans.map((p, i) => Object.assign(p, { plan_id: null, index: i, covers: { applicant: false, member_ids: [] } }));
  legacy.past_plans = [];
  const calls = setup(w, legacy);
  await open(w);
  w.addAncilRow({ type: 'Life', planName: 'Zz Life' });
  await save(w);
  const b = calls.posts[0];
  assert.deepStrictEqual(b.members.map((m) => [m.index, m.ref]), [[0, 'idx0'], [1, 'idx1']]);
  assert.deepStrictEqual(b.plans.map((p) => p.index), [0, 1, 2, undefined]);
  assert.deepStrictEqual(b.plans[3].covers, { applicant: false, member_ids: [], member_refs: [] });
});

test('plans kept as records but unreadable: saving is turned off', async () => {
  const w = loadApp();
  const broken = Object.assign(clone(V2), { records_error: 'The plans or household on this record could not be read.' });
  delete broken.plans; delete broken.members;
  const calls = setup(w, broken);
  await open(w);
  await save(w);
  assert.strictEqual(calls.posts.length, 0);
});

test('paste plan summary fills the health plan fields', async () => {
  const w = loadApp();
  setup(w, V2);
  const got = w.parsePlanSummary([
    'Carrier: Zz Health', 'Plan name: Zz Silver Value 2027', 'Metal level: Silver', 'Network: HMO',
    'Deductible: $1,500', 'Out-of-pocket maximum: $7,000.00', 'Premium before tax credit: $612.40',
    'Tax credit: $450.00', 'Your premium after tax credit: $162.40', 'Effective date: 01/01/2027',
  ].join('\n'));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(got)), {
    planCarrier: 'Zz Health', planName: 'Zz Silver Value 2027', level: 'Silver', type: 'HMO', deductible: '$1500.00',
    comoop: '$7000.00', totalPremium: '$612.40', subsidy: '$450.00', premium: '$162.40', healthEffective: '2027-01-01',
  });
});

test('a known plan name fills in its carrier when the carrier is blank', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  w.eval('clients=[{_id:1,f_planName:"Zz Gold",f_planCarrier:"Zz Carrier"},{_id:2,f_planName:"zz gold",f_planCarrier:"Zz Carrier"},{_id:3,f_planName:"Zz Gold",f_planCarrier:"Other Zz"}];');
  val(w, 'f_planCarrier', ''); val(w, 'f_planName', 'Zz Gold');
  w.planCarrierMemory();
  assert.strictEqual(w.document.getElementById('f_planCarrier').value, 'Zz Carrier');
  val(w, 'f_planCarrier', 'Typed Zz'); w.planCarrierMemory();
  assert.strictEqual(w.document.getElementById('f_planCarrier').value, 'Typed Zz', 'a typed carrier is never replaced');
  assert.ok(calls.toasts.some((t) => /from other clients/.test(t)));
});

test('a removed health plan typed in again is a new plan; dates kept as typed and waive dental survive', async () => {
  const w = loadApp();
  const rec = clone(V2);
  rec.plans[1].unreadable_values = { pay_date: 'ASAP' };
  const calls = setup(w, rec);
  await open(w);
  click(w, w.document.querySelector('[data-plan-remove]'));
  confirmOk(w);
  val(w, 'f_planName', 'Zz Platinum');
  const wd = w.document.querySelector('#ancilContainer [data-field="waiveDental"]');
  wd.checked = true;
  await save(w);
  const [h, dental] = calls.posts[0].plans;
  assert.strictEqual(h.plan_id, undefined, 'the old one goes to Past plans; this is a new one');
  assert.strictEqual(h.plan_name, 'Zz Platinum');
  assert.strictEqual(h.moop, null, 'nothing carried over from the removed plan');
  assert.strictEqual(dental.pay_date, null);
  assert.deepStrictEqual(dental.unreadable_values, { pay_date: 'ASAP' }, 'a date box cannot show it, so it is kept');
  assert.strictEqual(dental.waive_dental, true);
});

test('a health plan field with no box on the form keeps its saved value', async () => {
  const w = loadApp();
  const rec = clone(V2);
  rec.plans[0].subsidy = 450;
  const calls = setup(w, rec);
  await open(w);
  const box = w.document.getElementById('f_subsidy');
  if (box) box.remove();
  await save(w);
  assert.strictEqual(calls.posts[0].plans[0].subsidy, 450);
});

test('a Medicare drug plan is its own line: this client only, with a year, looked up in the drug plan list, and its list details are saved', async () => {
  const w = loadApp(), r = clone(V2); r.res_state = 'MI';
  const calls = setup(w, r); await open(w);
  w.eval('_apiToken="fake"');
  w.document.getElementById('f_resSt').value = 'MI';
  w.document.getElementById('ancilTypeSelect').insertAdjacentHTML('beforeend', '<option>Part D</option>'); w.document.getElementById('ancilTypeSelect').value = 'Part D'; w.addAncilRow();
  const row = Array.from(w.document.querySelectorAll('#ancilContainer .ancil-row-wrap')).pop(), get = (f) => row.querySelector('[data-field="' + f + '"]');
  assert.strictEqual(+get('planYear').value, w._renewYear());
  const asked = [], old = w.fetch;
  w.fetch = (u, o) => (/catalog-search/.test(u) ? (asked.push(JSON.parse(o.body)), resp(200, { plans: [{ plan_name: 'Zz Rx Value', carrier: 'Zz Rx Co', market: 'medicare', medicare_kind: 'PDP', plan_year: w._renewYear(), source: 'gov', gov_plan_id: 'S1234-001-0', premium: 12.3, drug_deductible: 615 }] })) : old(u, o));
  const el = get('planName'); await new Promise((ok) => setTimeout(ok, 40));
  w._planBlur();   // straight from the health plan's box
  el.focus(); el.value = 'rx'; w.partDAC(el, { inputType: 'insertText' });
  await new Promise((ok) => setTimeout(ok, 260));
  assert.deepStrictEqual([asked[0].market, asked[0].kind, asked[0].state], ['medicare', 'PDP', 'MI']);
  row.querySelector('[data-partd-list]').children[0].onmousedown();
  assert.deepStrictEqual([el.value, get('carrier').value, get('premium').value], ['Zz Rx Value', 'Zz Rx Co', '$12.30']);
  assert.match(row.querySelector('.partd-picked').textContent, /Medicare plan for \d+, PDP, drug deductible \$615, ID S1234-001-0/);
  const sent = () => clone(w._collectRecords()).plans.find((p) => p.line === 'Part D');
  assert.deepStrictEqual([sent().gov_plan_id, sent().plan_year, sent().covers.applicant, JSON.parse(sent().plan_info).market], ['S1234-001-0', w._renewYear(), true, 'medicare']);
  el.value = 'Zz Other';
  assert.ok(!sent().gov_plan_id, 'another plan does not keep this one\'s ID');
  assert.ok(calls);
});
