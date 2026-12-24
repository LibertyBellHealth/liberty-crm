'use strict';
// Renewals: the plan year on the health plan is the only record of one. Renew opens the plan for editing with the
// year moved on; the old version goes to History. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, formDom } = require('./harness');

const tick = async (n) => { for (let i = 0; i < (n || 5); i++) await new Promise((r) => setTimeout(r, 0)); };
const clone = (o) => JSON.parse(JSON.stringify(o));
const resp = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
const HP = { plan_id: 1, line: 'Health', carrier: 'Zz Carrier', plan_name: 'Zz Silver', coverage_type: 'ACA/Marketplace', plan_type: 'PPO', metal_level: 'Silver', deductible: 1500, moop: 7000,
  total_premium: 600, subsidy: 450, premium: 150, effective_date: '2024-03-01', pay_date: null, plan_year: 2026, covers: { applicant: true, member_ids: [31] }, history: [] };
const ROW = { id: 7, first_name: 'Zzann', last_name: 'Zztest', status: 'Active', row_version_hex: '00000000000000AA', records_v2: true, members_json: '[]', ancil_plans_json: '[]',
  plan_name: 'Zz Silver', plan_carrier: 'Zz Carrier', plan_type: 'ACA/Marketplace', plan_network: 'PPO', plan_level: 'Silver', deductible: '$1,500.00', comoop: '$7,000.00',
  total_premium: '$600.00', subsidy: '$450.00', premium: '$150.00', health_effective: '2024-03-01',
  members: [{ member_id: 31, first_name: 'Zzkid', last_name: 'Zztest' }], plans: [HP], past_plans: [], contacts: [] };
const NEXT = { year: 2027, offered: true, plan: { gov_plan_id: '12345MI0010001', plan_year: 2027, plan_name: 'Zz Silver 27', carrier: 'Zz Carrier', plan_type: 'HMO', metal_level: 'Silver', source: 'gov',
  deductible: 2000, moop: 9000, variants: { 94: { ded: 100, moop: 1200 } } } };
const withPlan = (x, row) => Object.assign(clone(ROW), row, { plans: [Object.assign(clone(HP), x)] });

function setup(row, today) {
  const w = loadApp(); resetStorage(w); formDom(w);
  const d = w.document, add = (id, h) => { if (!d.getElementById(id)) d.body.insertAdjacentHTML('beforeend', h); };
  add('formTitle', '<div id="formTitle"></div>'); add('deleteBtn', '<button id="deleteBtn"></button>'); add('deleteBtn2', '<button id="deleteBtn2"></button>');
  add('viewRecord', '<div id="viewRecord"></div>'); add('viewForm', '<div id="viewForm"><div class="form-card"><div class="form-actions"></div></div></div>'); add('healthPlanRec', '<div class="form-section"><div id="healthPlanRec"></div></div>');
  add('ancilTypeSelect', '<select id="ancilTypeSelect"><option value=""></option></select>'); add('f_planYear', '<select id="f_planYear"></select>');
  ['renewModal', 'planChangeNote'].forEach((id) => { const e = d.getElementById(id); if (e) e.remove(); });
  const posts = [], said = [];
  stub(w, { fmtToday: () => today || '2026-12-23', aiTrack: () => {}, addAuditEntry: () => {}, trackRecentRecord: () => {}, loadCarriersToSelect: () => {}, loadClients: () => {}, restoreCounty: () => {},
    showView: (v) => { d.getElementById('viewRecord').style.display = v === 'record' ? 'block' : 'none'; }, wireCopyableFields: () => {}, loadClientDocs: () => {}, loadClientAudit: () => {}, toast: (m) => said.push(String(m)),
    fetch: (u, o) => { if (o && o.method === 'POST') { posts.push(JSON.parse(o.body)); return resp({ id: 7, row_version: '00000000000000BB' }); } return resp(clone(row)); } });
  w.eval('clients=[{_id:7,f_firstName:"Zzann",f_lastName:"Zztest"}];editingId=null;_readViewSupported=null;_formDirty=false;_saveInFlight=false;_todos=[];_dashSupported=true;');
  w.history.replaceState(null, '', '#');
  return { w, d, posts, said, val: (id) => d.getElementById(id).value, renewBtn: () => d.querySelector('#viewRecord [data-renew]'),
    pick: async (how) => { d.querySelector('#viewRecord [data-renew]').click(); d.querySelector('[data-renew-how="' + how + '"]').click(); await tick(8); } };
}
const list = (w, rows) => { w.__rows = rows; w.eval('clients=__rows.map(dbRowToClient)'); return w.eval('clients'); };
const mk = (id, year, x, plan) => Object.assign({ id, first_name: 'Zz' + id, last_name: 'Zztest', status: 'Active', household: [], plan_name: 'Zz Gold', plans: year === undefined ? [] : [Object.assign({ line: 'Health', plan_name: 'Zz Gold', carrier: 'Zz Carrier', plan_year: year, removed_at: '' }, plan)] }, x);

test('the year being sold turns over on October 15', () => {
  const { w } = setup(ROW);
  assert.deepStrictEqual(['2026-12-31', '2027-01-01', '2027-10-14', '2027-10-15'].map((x) => w._renewYear(x)), [2027, 2027, 2027, 2028]);
});

test('Renew shows only for a current client whose plan is on an earlier year', async () => {
  for (const [x, row, shown] of [[{}, {}, 'Renew for 2027'], [{ plan_year: 2027 }, {}, ''], [{ plan_year: null }, {}, ''], [{}, { status: 'Inactive' }, '']]) {
    const t = setup(withPlan(x, row)); t.w.editClient(7); await tick();
    assert.strictEqual(t.renewBtn() ? t.renewBtn().textContent : '', shown, JSON.stringify([x, row]));
    assert.ok(t.d.querySelector('#viewRecord .rv-plan-change'), 'Change plan is always there');
  }
});

test('Cancel changes nothing and stays on the client', async () => {
  const t = setup(ROW); t.w.editClient(7); await tick();
  await t.pick('');
  assert.strictEqual(t.d.getElementById('renewModal'), null);
  assert.strictEqual(t.d.getElementById('viewRecord').style.display, 'block');
  assert.strictEqual(t.w.eval('_focusPlanAfterLoad'), null);
});

test('Same plan: everything filled in, the start date stays, only the year moves; leaving asks first', async () => {
  const t = setup(ROW); t.w.editClient(7); await tick();
  await t.pick('same');
  assert.match(t.d.getElementById('planChangeNote').textContent, /^Renewing for 2027\. These are the 2026 amounts\..*The 2026 plan goes to History\.$/);
  assert.strictEqual(t.w.eval('_formDirty'), true, 'an unsaved renewal');
  t.w.saveClient(); await tick();
  const p = t.posts[0].plans[0];
  assert.deepStrictEqual([p.plan_id, p.plan_year, p.effective_date, p.plan_name, p.premium, p.subsidy, p.deductible], [1, 2027, '2024-03-01', 'Zz Silver', 150, 450, 1500]);
  assert.ok(!('renewed' in t.posts[0]), 'the old field is no longer sent');
});

test('Same plan on next year\'s list: its deductible and MOOP for the same Silver version, last year\'s premium flagged', async () => {
  const info = JSON.stringify({ name: 'Zz Silver', year: 2026, source: 'gov', silver: '94' });
  const t = setup(withPlan({ next_plan: NEXT, gov_plan_id: '12345MI0010001', plan_info: info })); t.w.editClient(7); await tick();
  await t.pick('same');
  assert.match(t.d.getElementById('planChangeNote').textContent, /deductible and MOOP are from the 2027 plan list\. The premium and subsidy are still from 2026/);
  assert.deepStrictEqual(['f_planName', 'f_deductible', 'f_comoop', 'f_premium', 'f_healthEffective'].map(t.val), ['Zz Silver 27', '$100.00', '$1200.00', '$150.00', '2024-03-01']);
  t.w.saveClient(); await tick();
  assert.strictEqual(JSON.parse(t.posts[0].plans[0].plan_info).year, 2027);
  // A list for a later year than the one being renewed fills in nothing.
  const late = setup(withPlan({ next_plan: Object.assign({}, NEXT, { year: 2028 }) })); late.w.editClient(7); await tick();
  await late.pick('same');
  assert.strictEqual(late.val('f_deductible'), '$1,500.00');
});

test('New plan: plan fields empty, plan type and covered people kept, and an empty one is not saved', async () => {
  const t = setup(ROW); t.w.editClient(7); await tick();
  await t.pick('new');
  assert.deepStrictEqual(['f_planName', 'f_planCarrier', 'f_premium', 'f_subsidy', 'f_deductible', 'f_healthEffective'].map(t.val), ['', '', '', '', '', '']);
  assert.strictEqual(t.val('f_planYear'), '2027');
  t.w.saveClient(); await tick();
  assert.strictEqual(t.posts.length, 0);
  assert.match(t.said.join(' '), /Fill in the 2027 health plan/);
  t.d.getElementById('f_planName').value = 'Zz Bronze'; t.d.getElementById('f_healthEffective').value = '2027-01-01';
  t.w.eval('_saveInFlight=false'); t.w.saveClient(); await tick();
  const p = t.posts[0].plans[0];
  assert.deepStrictEqual([p.plan_id, p.plan_year, p.plan_name, p.coverage_type, p.premium, p.covers.member_ids], [1, 2027, 'Zz Bronze', 'ACA/Marketplace', null, [31]]);
});

test('a plan missing from next year\'s list says so on the client, and Renew leads with a new plan', async () => {
  const t = setup(withPlan({ next_plan: { year: 2027, offered: false, plan: null } })); t.w.editClient(7); await tick();
  assert.match(t.d.querySelector('#viewRecord .rv-not-offered').textContent, /Plan not offered for 2027/);
  t.renewBtn().click();
  assert.match(t.d.getElementById('renewModal').textContent, /Plan not offered for 2027/);
  assert.strictEqual(t.d.querySelector('.renew-pick.first').dataset.renewHow, 'new');
});

test('History keeps last year\'s plan whole, with its own numbers', async () => {
  const old = (x) => Object.assign({}, HP, { history: undefined, next_plan: undefined }, x);
  const t = setup(withPlan({ plan_year: 2027, premium: 200, history: [
    { changed_at: '2027-02-01T12:00:00Z', previous: old({ plan_year: 2027, premium: 190 }) },
    { changed_at: '2026-12-01T12:00:00Z', changed_by: 'zz@example.com', previous: old({ premium: 150 }) },
    { changed_at: '2026-06-01T12:00:00Z', previous: old({ premium: 140 }) }] }));
  t.w.editClient(7); await tick();
  const folds = Array.from(t.d.querySelectorAll('#viewRecord .rv-plan-health > details'));
  assert.deepStrictEqual(folds.map((f) => f.querySelector('summary').textContent), ['2026 plan', 'History (3)']);
  assert.match(folds[0].textContent, /\$150\.00/); assert.doesNotMatch(folds[0].textContent, /\$140\.00|\$190\.00/);
  assert.strictEqual(folds[0].querySelector('[data-plan-change]'), null, 'nothing to change on an old one');
  assert.deepStrictEqual(Array.from(folds[1].querySelectorAll('li'), (li) => /Renewed for 2027/.test(li.textContent)), [false, true, false]);
});

test('the Plan year box: a new client is on the year being sold, and follows a start date unless it is in a past year', () => {
  const { w, d, val } = setup(ROW);
  const year = new Date().getFullYear(), type = (s) => { d.getElementById('f_healthEffective').value = s; w.planYearFollow(); return +val('f_planYear'); };
  w._setPlanYear(year + 1, true);
  assert.strictEqual(type('2019-04-01'), year + 1, 'a client since 2019 is on this plan year');
  assert.strictEqual(type(year + '-12-01'), year);
  assert.strictEqual(type((year + 1) + '-01-01'), year + 1);
  w._setPlanYear(year + 1);
  assert.strictEqual(type(year + '-01-01'), year, 'the box matched the old start date, so it follows a corrected one');
  w._setPlanYear(year + 1);
  assert.strictEqual(type(year + '-06-01'), year + 1, 'a renewed plan keeps its year');
});

test('a plan year before the start date is stopped, and a year alone makes no plan', async () => {
  const t = setup(withPlan({ plan_year: 2027, effective_date: '2027-01-01' }, { health_effective: '2027-01-01' })); t.w._openClient(7); await tick();
  t.w._setPlanYear(2026); t.w.saveClient(); await tick();
  assert.match(t.said.join(' '), /plan year is 2026, but it starts in 2027/);
  const n = setup(Object.assign(clone(ROW), { plans: [], plan_name: '', plan_carrier: '', plan_type: '', plan_network: '', plan_level: '', deductible: '', comoop: '', total_premium: '', subsidy: '', premium: '', health_effective: '' }));
  n.w._openClient(7); await tick();
  assert.deepStrictEqual([n.val('f_planYear'), n.w._collectRecords().plans.length], ['2027', 0]);
});

test('clients split into renewed and still to renew; people who left are in neither', () => {
  const { w } = setup(ROW);
  const rows = [mk(1, 2027), mk(2, 2026), mk(3, 2026, { status: 'Inactive' }), mk(4, 2026, { status: 'Pending' }), mk(5), mk(6, null), mk(7, 2025, {}, { not_offered: 2027 })];
  const cs = list(w, rows);
  assert.deepStrictEqual(Array.from(cs, (c) => w._renewState(c)), ['done', 'todo', '', 'todo', '', '', 'todo']);
  const g = (k) => w.dashboardGroups('2026-12-23').find((x) => x.key === k);
  assert.deepStrictEqual([g('renew').label, Array.from(g('renew').items, (i) => i.clientId)], ['Still to renew for 2027', [7, 2, 4]], 'a plan that is gone comes first');
  assert.match(g('renew').items[0].detail, /on a 2025 plan · plan not offered for 2027/);
  assert.deepStrictEqual([g('renewed').label, Array.from(g('renewed').items, (i) => i.clientId)], ['On a 2027 plan', [1]]);
  assert.ok(g('needs').items.find((i) => i.clientId === 6).detail.includes('Plan year'), 'no year: asked for, not guessed');
});

test('the import says which year, and sends the file\'s own year where it has one', async () => {
  const { w } = setup(ROW), sent = [];
  stub(w, { fetch: (u, o) => { sent.push(JSON.parse(o.body)); return resp({}); } });
  const m = { f_firstName: 'First Name', f_planName: 'Plan Name', f_planYear: 'Plan Year' };
  await w._importBatch([{ 'First Name': 'Zza', 'Plan Name': 'Zz', 'Plan Year': '2026' }, { 'First Name': 'Zzb', 'Plan Name': 'Zz', 'Plan Year': '' }], m, false, true);
  assert.deepStrictEqual(sent[0].map((r) => String(r.health_plan_year)), ['2026', '2027']);
});

test('the Clients page filter shows one group or the other', () => {
  const { w, d } = setup(ROW);
  ['searchInput', 'searchSSN4', 'filterAgent', 'filterPlan', 'filterSpecial', 'filterLeadSource', 'filterStatus'].forEach((id) => { if (!d.getElementById(id)) d.body.insertAdjacentHTML('beforeend', '<input id="' + id + '">'); d.getElementById(id).value = ''; });
  const old = d.getElementById('filterYear'); if (old) old.remove();
  d.body.insertAdjacentHTML('beforeend', '<select id="filterYear"></select>');
  list(w, [mk(1, 2027), mk(2, 2026), mk(3, 2026, { status: 'Inactive' })]);
  let shown; stub(w, { renderClientTable: (l) => { shown = Array.from(l, (c) => c._id); } });
  w._fillYearFilters();
  const sel = d.getElementById('filterYear');
  assert.deepStrictEqual(Array.from(sel.options, (o) => o.textContent), ['Any', 'Still to renew for 2027', 'On a 2027 plan']);
  const by = (v) => { sel.value = v; w.filterClients(); return shown; };
  assert.deepStrictEqual([by('todo'), by('done'), by('')], [[2], [1], [1, 2, 3]]);
});

test('Undo after Remove plan brings the plan year back, and plan names are looked up for the year in the box', async () => {
  const t = setup(ROW); t.w._openClient(7); await tick();
  assert.strictEqual(t.w._planLookupYear(), 2026);
  t.w.removeHealthPlan(); t.d.getElementById('confirmOkBtn').click();
  assert.strictEqual(t.val('f_planYear'), '2027');
  t.w.undoRemoveHealthPlan();
  assert.strictEqual(t.val('f_planYear'), '2026');
  t.d.getElementById('f_healthEffective').value = '2028-01-01';
  assert.strictEqual(t.w._planLookupYear(), 2026, 'a year on file is not second-guessed by a date typed after it');
  t.w._setPlanYear(2027, true);
  assert.strictEqual(t.w._planLookupYear(), 2028, 'a new client: the start date can move it on');
});

test('Medigap has no yearly renewal; the drug plan beside it does', () => {
  const { w } = setup(ROW);
  const sup = { plan_type: 'Med Supp', coverage_type: 'Medicare' };
  const rx = (year) => ({ line: 'Part D', plan_name: 'Zz Rx', plan_year: year });
  const row = (id, plans) => Object.assign(mk(id, 2026, sup), { plans: [Object.assign({ line: 'Health', plan_name: 'Zz G', plan_year: 2026 }, sup)].concat(plans) });
  const cs = list(w, [row(1, []), row(2, [rx(2026)]), row(3, [rx(2027)])]);
  assert.deepStrictEqual(Array.from(cs, (c) => [w._renewState(c, '2026-12-23'), String(c.f_planYear)]), [['', '2026'], ['todo', '2026'], ['done', '2027']]);
  const html = (p) => w._rvPlan(Object.assign(clone(HP), p), true, { canRenew: true, canChange: true });
  assert.match(html({}), /data-renew/); assert.doesNotMatch(html(sup), /data-renew/);
});
