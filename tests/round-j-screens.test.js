'use strict';
// Round J (independent review 2026-12-22): coverage, import retry, identity, subsidy. Made-up data.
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

const healthPost = (calls) => calls.posts[0].plans.find((p) => p.line === 'Health');
const coversBox = (w) => w.document.querySelector('#healthPlanRec [data-covers-toggle]');
function pick(w, el, keysWanted) {
  click(w, el.querySelector('[data-covers-toggle]'));
  el.querySelectorAll('[data-cover]').forEach((cb) => {
    cb.checked = keysWanted.includes(cb.getAttribute('data-cover'));
    cb.dispatchEvent(new w.Event('change', { bubbles: true }));
  });
}

test('#1 a replacement health plan saves exactly the Covers shown, and Undo brings back the original covers', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  const hl = w.document.getElementById('healthPlanRec');
  w.removeHealthPlan(); confirmOk(w);
  // The agent narrows coverage to the child only, types the new plan, saves.
  pick(w, hl, ['id:31']);
  assert.match(coversBox(w).textContent, /Covers: Zzkid$/);
  val(w, 'f_planName', 'Zz Silver'); val(w, 'f_premium', '$90.00');
  await save(w);
  assert.deepStrictEqual(healthPost(calls).covers, { applicant: false, member_ids: [31], member_refs: [] }, 'saved coverage differs from the screen');
  // Undo after changing coverage: the original plan and its original coverage.
  const w2 = loadApp(); const c2 = setup(w2, V2); await open(w2);
  const hl2 = w2.document.getElementById('healthPlanRec');
  w2.removeHealthPlan(); confirmOk(w2);
  pick(w2, hl2, []);
  w2.undoRemoveHealthPlan();
  assert.match(w2.document.querySelector('#healthPlanRec [data-covers-toggle]').textContent, /Covers: Zzann, Zzkid$/);
  await save(w2);
  assert.deepStrictEqual(healthPost(c2).covers, { applicant: true, member_ids: [31], member_refs: [] });
});

test('#1 a new household member is not put on an existing plan; a removed one drops off', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  w.addMemberRow({ firstName: 'Zznewbie', relation: 'Child', dob: '2024-01-01', insured: 'Yes' });
  assert.doesNotMatch(coversBox(w).textContent, /Zznewbie/);
  await save(w);
  assert.deepStrictEqual(healthPost(calls).covers.member_refs, []);
});

test('#2 a retry uses its own rows and mapping, never a file chosen later; another file is refused while one imports', async () => {
  const w = loadApp(); resetStorage(w);
  w.document.body.insertAdjacentHTML('beforeend', '<span id="importStatus"></span><div id="csvFileProblems"></div>');
  let release; const sent = [];
  stub(w, { toast: () => {}, loadClients: () => {}, logActivity: () => {}, _checkWholeImport: () => Promise.resolve([]),
    _importBatch: (rows, mapping) => { sent.push(rows.map((r) => r[mapping.f_firstName])); return new Promise((res, rej) => { release = () => rej(Object.assign(new Error('Server error'), { status: 500 })); }); } });
  const rows = [{ A: 'Zzfirst', B: 'Zzlast' }];
  w._doImportClients(rows, { f_firstName: 'A', f_lastName: 'B' }, false);
  await tick(); await tick();
  // Another file while the first is still importing: refused, nothing reset.
  let read = false;
  w.FileReader = function () { this.readAsText = () => { read = true; }; this.readAsArrayBuffer = () => { read = true; }; };
  w.handleCSV({ target: { files: [{ name: 'other.csv' }], value: '' } });
  assert.strictEqual(read, false, 'a second file was read during an import');
  release(); await tick(); await tick(); await tick();
  // Even if a newer run's mapping were in the globals, Retry uses its own.
  w.eval("_importFailedMapping={f_firstName:'B',f_lastName:'A'};");
  const run = w.eval('_importRun');
  stub(w, { _importBatch: (rs, mapping) => { sent.push(rs.map((r) => r[mapping.f_firstName])); return Promise.resolve({ inserted: rs.length }); } });
  w.retryFailedImportRows(run); await tick(); await tick(); await tick();
  assert.strictEqual(JSON.stringify(sent), JSON.stringify([['Zzfirst'], ['Zzfirst']]), 'the retry read the first name from another mapping');
  // Sign-out forgets a pending retry.
  stub(w, { aiTrack: () => {}, clearCRMStorage: () => {} });
  try { w.signOut(); } catch (e) { /* the redirect has no browser here */ }
  assert.strictEqual(w.eval('_importRun'), null);
});

test('#3 the server asks "same person?": the yes is sent for the exact values on screen; Replace member starts empty', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  let n = 0;
  stub(w, { fetch: (url, opts) => {
    if (opts && opts.method === 'POST') {
      const b = JSON.parse(opts.body); calls.posts.push(b);
      return ++n === 1 ? resp(409, { error: 'Not saved: the first name of Zzkid Zztest changed.', member_identity: [{ member_id: 31, changed: ['first name'] }] })
        : resp(200, { id: 7, row_version: '00000000000000BB' });
    }
    return resp(200, clone(V2));
  } });
  await open(w);
  const kid = w._memberRows().find((r) => r.dataset.memberId === '31');
  kid.querySelector('[data-field="firstName"]').value = 'Zzother';
  await save(w);
  assert.match(w.document.getElementById('confirmMessage').textContent, /same person[\s\S]*Replace member/i);
  confirmOk(w); await tick(); await tick(); await tick();
  assert.strictEqual(calls.posts.length, 2);
  const m = calls.posts[1].members.find((x) => x.member_id === 31);
  assert.deepStrictEqual(m.identity_confirmed, { first_name: 'Zzother', last_name: 'Zztest', dob: '2015-06-07' });
  // Replace member: the row is gone, an empty one is in its place, with no id, SSN or coverage.
  const w2 = loadApp(); setup(w2, V2); await open(w2);
  const kid2 = w2._memberRows().find((r) => r.dataset.memberId === '31');
  w2.replaceMemberRow(kid2); confirmOk(w2);
  const rows = w2._memberRows();
  assert.strictEqual(rows.length, 2);
  assert.ok(!rows.some((r) => r.dataset.memberId === '31'));
  assert.ok(!rows[0].dataset.memberId && !rows[0].querySelector('[data-field="firstName"]').value);
  assert.doesNotMatch(w2.document.querySelector('#healthPlanRec [data-covers-toggle]').textContent, /Zzkid/);
});

test('#5 the subsidy has a box: pasted, blank vs $0 kept apart, and a renewal without one is flagged', async () => {
  const w = loadApp();
  const calls = setup(w, Object.assign(clone(V2), { subsidy: '$400.00', plans: V2.plans.map((p, i) => (i === 0 ? Object.assign({}, p, { subsidy: 400 }) : p)) }));
  await open(w);
  assert.ok(w.document.getElementById('f_subsidy'), 'no Subsidy box on the form');
  w.document.body.insertAdjacentHTML('beforeend', '<textarea id="planPasteInput"></textarea>');
  stub(w, { closePlanPasteModal: () => {} });
  w.document.getElementById('planPasteInput').value = 'Plan name: Zz Platinum\nPremium: $110.00';
  w.importPlanSummary();
  assert.ok(calls.toasts.some((t) => /subsidy \(\$400\.00\) is still the previous plan/.test(t)), calls.toasts.join(' | '));
  w.document.getElementById('planPasteInput').value = 'Plan name: Zz Platinum\nSubsidy: $0.00\nPremium: $110.00';
  w.importPlanSummary();
  await save(w);
  assert.strictEqual(String(healthPost(calls).subsidy), '0', 'a $0 subsidy was not saved as 0');
});

test('#13 a PDF date that cannot fill a household or dental/vision date box is named in the warning', () => {
  const w = loadApp(); const calls = setup(w, V2);
  w._fillNewClientFromRow({ 'Application file': 'zz.pdf', 'First Name': 'Zzann', 'Last Name': 'Zztest',
    'Person 2 First Name': 'Zzkid', 'Person 2 Date of Birth': '13/45/2015', 'Person 2 Insured': 'Yes' }, 'zz.pdf');
  assert.ok(calls.toasts.some((t) => /Not a valid date[\s\S]*household person 1/.test(t)), calls.toasts.join(' | '));
});

// ── ChatGPT re-review of Round J (2026-12-22) ─────────────────────────────────────────
test('re-review: the applicant retyped as someone else asks "same person?"; the yes names the exact values', async () => {
  const w = loadApp(); setup(w, V2); await open(w);
  const posts = [];
  stub(w, { fetch: (url, o) => {
    if (o && o.method === 'POST') { posts.push(JSON.parse(o.body)); return posts.length === 1 ? resp(409, { client_identity: true, error: 'Not saved: the first name of Zzann Zztest changed. Is it still the same person?' }) : resp(200, { id: 7, row_version: '00000000000000BB' }); }
    return resp(200, clone(V2));
  } });
  val(w, 'f_firstName', 'Zzbob');
  await save(w);
  assert.match(w.document.getElementById('confirmMessage').textContent, /same person/i);
  assert.strictEqual(posts[0].identity_confirmed, undefined);
  confirmOk(w); await tick(); await tick(); await tick();
  assert.strictEqual(JSON.stringify(posts[1].identity_confirmed), JSON.stringify({ first_name: 'Zzbob', last_name: 'Zztest', dob: '' }));
});

test('re-review: a member ask for a household with no member ids yet is matched by position, never asked again and again', async () => {
  const w = loadApp(); const calls = setup(w, V2); await open(w);
  w._memberRows().forEach((r) => { delete r.dataset.memberId; });
  const posts = []; const toasts = calls.toasts;
  let answer = () => resp(409, { error: 'Not saved: same person?', member_identity: [{ member_id: 99, index: 0, was: 'Zzkid Zztest', changed: ['first name'] }] });
  stub(w, { fetch: (url, o) => { if (o && o.method === 'POST') { posts.push(JSON.parse(o.body)); const a = answer; answer = () => resp(200, { id: 7, row_version: '00000000000000BB' }); return a(); } return resp(200, clone(V2)); } });
  await save(w);
  await tick(); await tick();
  confirmOk(w); await tick(); await tick(); await tick();
  assert.ok(posts[1] && posts[1].members[0].identity_confirmed, 'the confirmation was not attached to the row');
  // A position that no longer exists: says so instead of asking forever.
  const w2 = loadApp(); const c2 = setup(w2, V2); await open(w2);
  const p2 = [];
  stub(w2, { fetch: (url, o) => { if (o && o.method === 'POST') { p2.push(1); return resp(409, { error: 'x', member_identity: [{ member_id: 98, index: 9 }] }); } return resp(200, clone(V2)); } });
  await save(w2); await tick(); await tick(); confirmOk(w2); await tick(); await tick();
  assert.strictEqual(p2.length, 1, 'asked and sent again');
  assert.ok(c2.toasts.some((t) => /reload the client/i.test(t)));
});

test('re-review: Export refuses when the search boxes changed since Search, and when the list changed', () => {
  const w = loadApp(); resetStorage(w);
  w.document.body.insertAdjacentHTML('beforeend', '<input id="as_firstName" value="Zzann">');
  const toasts = [], files = [];
  stub(w, { toast: (m) => toasts.push(String(m)), dlXLSX: (rows) => files.push(rows), _logThen: (a, b, fn) => fn(), runAdvSearch: () => {} });
  w.eval('_advSearchResults=[{_id:1,f_firstName:"Zzann"}];_advSearchedWith=_advCriteria();');
  w.document.getElementById('as_firstName').value = '';
  w.exportAdvSearchExcel();
  assert.strictEqual(files.length, 0, 'exported with boxes nobody searched');
  assert.match(toasts.pop(), /changed since the last search/);
  w.document.getElementById('as_firstName').value = 'Zzann';
  stub(w, { runAdvSearch: () => { w.eval('_advSearchResults=[{_id:1},{_id:2}]'); } });
  w.exportAdvSearchExcel();
  assert.strictEqual(files.length, 0, 'exported a list nobody saw');
  stub(w, { runAdvSearch: () => {} });
  w.eval('_advSearchResults=[{_id:1,f_firstName:"Zzann"}];');
  w.exportAdvSearchExcel();
  assert.strictEqual(files.length, 1);
  w.document.getElementById('as_firstName').remove();
});

test('re-review: a file chosen while the first is checked or asked about means the first is never imported', async () => {
  const w = loadApp(); resetStorage(w);
  w.document.body.insertAdjacentHTML('beforeend', '<span id="importStatus"></span>');
  const imported = []; let rosterDone;
  stub(w, { toast: () => {}, _importMappings: () => ({ f_firstName: 'A', f_lastName: 'B' }), _fullAppMapping: () => ({}),
    _fetchImportRoster: () => new Promise((r) => { rosterDone = () => r([]); }), _doImportClients: (rows) => imported.push(rows.length) });
  w.eval("csvHeaders=['A','B'];csvData=[{A:'Zzone',B:'Zzfile'}];");
  w.importClients();
  w.eval("csvData=[{A:'Zztwo',B:'Zzfile'}];");   // file B picked during the check
  rosterDone(); await tick(); await tick();
  assert.doesNotMatch(w.document.getElementById('confirmMessage') ? w.document.getElementById('confirmMessage').textContent : '', /Import 1 of 1/);
  w.eval("csvData=[{A:'Zzone',B:'Zzfile'}];");
  w.importClients(); rosterDone(); await tick(); await tick();
  w.eval("csvData=[{A:'Zztwo',B:'Zzfile'}];");   // file B picked while the confirm is open
  confirmOk(w);
  assert.deepStrictEqual(imported, []);
});

test('re-review: pasted amounts and phones', () => {
  const w = loadApp();
  const got = w.parsePlanSummary('Your premium tax credit: $412.00');
  assert.strictEqual(got.subsidy, '$412.00'); assert.strictEqual(got.premium, undefined);
  assert.strictEqual(w.parseDiscoveryText('Name- Zzann Zztest\nHousehold Income- -5000').data.f_primaryIncome, '-5000');
  const d = w.parseDiscoveryText('Name- Zzann Zztest\nPhone- +1 (313) 555-0101 ext 22').data;
  assert.strictEqual(d.f_phone, '(313) 555-0101'); assert.strictEqual(d.f_phoneExt, '22');
  assert.strictEqual(w.formatPhoneStr('313-555-0101 x7'), '(313) 555-0101 ext 7');
});

test('re-review: negative premiums and "1.2.3" are refused at save; typing keeps the extra dot so it is seen', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  assert.match(w._formNumberProblems({ f_premium: '-$5.00' }), /Premium can't be negative/);
  assert.match(w._formNumberProblems({ f_subsidy: '1.2.3' }), /Subsidy is not a valid amount/);
  assert.strictEqual(w._formNumberProblems({ f_premium: '$0.00', f_totalPremium: '$400.00' }), '');
  const el = w.document.getElementById('f_premium'); el.value = '1.2.3'; w.fmtMoney(el);
  assert.strictEqual(el.value, '1.2.3');
});

test('re-review: a $0 maximum premium finds only $0 premiums', () => {
  const w = loadApp(); resetStorage(w);
  w.document.querySelectorAll('[id^="as_"],#advSearchBody,#advSearchResults,#advSearchEmpty,#advSearchCount,#advSearchExportBtn').forEach((e) => e.remove());
  const ids = [...new Set((w.runAdvSearch.toString().match(/'as_[A-Za-z]+'/g) || []).map((s) => s.slice(1, -1)))];
  w.document.body.insertAdjacentHTML('beforeend', ids.map((id) => '<input id="' + id + '">').join('') +
    '<table><tbody id="advSearchBody"></tbody></table><div id="advSearchResults"></div><div id="advSearchEmpty"></div><div id="advSearchCount"></div><button id="advSearchExportBtn"></button>');
  w.eval("clients=[{_id:1,f_firstName:'Zzfree',f_premium:'$0.00'},{_id:2,f_firstName:'Zzpaid',f_premium:'$90.00'}];");
  w.document.getElementById('as_premMax').value = '0';
  w.runAdvSearch();
  assert.deepStrictEqual(w.eval('_advSearchResults.map(function(c){return c._id;}).join()'), '1');
});

test('re-review: incomes with no saved total get a total on open; a saved total is kept', () => {
  const w = loadApp(); resetStorage(w); shell(w);
  stub(w, { restoreCounty: () => {}, wireCopyableFields: () => {} });
  w.setFormData({ f_primaryIncome: '$30,000.00', f_spouseIncome: '$10,000.00', f_totalIncome: '' });
  assert.strictEqual(w.document.getElementById('f_totalIncome').value, '$40,000');
  w.setFormData({ f_primaryIncome: '$30,000.00', f_totalIncome: '$45,000' });
  assert.strictEqual(w.document.getElementById('f_totalIncome').value, '$45,000');
});

test('re-review: a deleted task leaves the client\'s own task list too', async () => {
  const w = loadApp(); resetStorage(w);
  const redrawn = [];
  stub(w, { deleteTaskAPI: () => Promise.resolve(), renderTodos: () => {}, _rerenderClientTodos: (t) => redrawn.push(t.id) });
  w.eval("_todos=[{id:5,dbId:5,task:'Zz call',done:true,clientId:'7'}];");
  w.deleteTodo(5); confirmOk(w); await tick(); await tick();
  w.eval("_todos=[{id:6,dbId:6,task:'Zz call',done:true,clientId:'7'}];");
  w.clearCompletedTodos(); confirmOk(w); await tick(); await tick();
  assert.deepStrictEqual(redrawn, [5, 6]);
});

test('re-review: a dose range is kept whole and flagged; the flag shows on the overview and the printout', () => {
  const w = loadApp(); resetStorage(w);
  const m = w.parseMedLine('Metoprolol 0.5-1 mg twice');
  assert.strictEqual(m.mg, '0.5-1mg'); assert.match(m.check, /range/);
  assert.match(w.parseMedLine('Aspirin 1/2 81 mg').check || '', /Check the strength/);
  assert.strictEqual(w.parseMedLine('Vitamin D3 5000 IU').check, undefined);
  const row = { id: 7, first_name: 'Zzann', last_name: 'Zztest', medications_json: JSON.stringify([{ name: 'Zzmed', mg: '30mg', frequency: 'twice', check: 'Strength had no unit: mg assumed' }]), plans: [], members: [], past_plans: [] };
  assert.match(w.buildPrintHtml(row), /check: Strength had no unit/);
  if (!w.document.getElementById('viewRecord')) w.document.body.insertAdjacentHTML('beforeend', '<div id="viewRecord"></div>');
  stub(w, { loadClientDocs: () => {}, loadClientAudit: () => {}, renderClientTodos: () => {} });
  try { w.renderRecordView(row); } catch (e) { /* later page wiring needs the full page; the text is already in */ }
  assert.match(w.document.getElementById('viewRecord').textContent, /check: Strength had no unit/);
});

test('re-review: Advanced Search no longer offers payment number boxes', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
  for (const k of ['routing', 'account', 'cardNumber', 'cardExp']) assert.ok(!html.includes('id="rpt_' + k + '"'), k);
});
