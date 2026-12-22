'use strict';
// Phase 3 slice 1: opening a client shows the read view with masked values; "Copy securely" goes
// through the server; an older server (no Phase 2) falls back to the form with one fetch. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, formDom } = require('./harness');

const tick = () => new Promise((r) => setTimeout(r, 0));
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });

function shell(w) {
  formDom(w);
  const add = (id, html) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', html); };
  add('formTitle', '<div id="formTitle"></div>');
  add('deleteBtn', '<button id="deleteBtn"></button>');
  add('deleteBtn2', '<button id="deleteBtn2"></button>');
  add('viewForm', '<div id="viewForm" style="display:none"><div class="form-card"><div class="form-actions"></div></div></div>');
  add('viewRecord', '<div id="viewRecord" style="display:none"></div>');
  w.document.getElementById('viewRecord').style.display = 'none';
  w.document.getElementById('viewForm').style.display = 'none';
}
function setup(w, fetchImpl) {
  resetStorage(w); shell(w);
  const calls = { views: [], toasts: [], audits: [], fetches: [], copied: [] };
  stub(w, {
    showView: (v) => {
      calls.views.push(v);
      w.document.getElementById('viewRecord').style.display = v === 'record' ? 'block' : 'none';
      w.document.getElementById('viewForm').style.display = v === 'form_edit' ? 'block' : 'none';
    },
    aiTrack: () => {}, addAuditEntry: (n, a) => calls.audits.push(a), trackRecentRecord: () => {},
    loadCarriersToSelect: () => {}, loadClients: () => {}, toast: (m) => calls.toasts.push(String(m)),
    restoreCounty: () => {}, wireCopyableFields: () => {}, loadClientDocs: () => {}, loadClientAudit: () => {},
    fetch: (url, opts) => { calls.fetches.push({ url: String(url), opts }); return fetchImpl(String(url), opts); },
  });
  Object.defineProperty(w.navigator, 'clipboard', { configurable: true,
    value: { writeText: (t) => { calls.copied.push(t); return Promise.resolve(); } } });
  w.eval('clients=[{_id:7,f_firstName:"Zzann",f_lastName:"Zztest"}];editingId=null;_readViewSupported=null;_formDirty=false;');
  w.history.replaceState(null, '', '#');
  return calls;
}

const MASKED = {
  id: 7, first_name: 'Zzann', last_name: 'Zztest', dob: '1980-02-03', phone: '(555) 010-0001', agent: 'Zz Agent',
  notes: '[STATUS:Pending]\nCalled about renewal <b>bold</b>', lead_source: 'Referral: Zz Friend',
  ssn: '•••-••-2222', card_number: '••••4242', routing: '••••0015', account_num: '••••6789', mothers_maiden: '•••••', card_exp: '12/29',
  bill_address: '[BILL] 9 Zz Rd', bill_city: 'Zzton', res_address: '1 Zz St', members_json: '[]',
  masked: true, records_v2: true, row_version_hex: '00000000000000AA',
  members: [{ member_id: 31, first_name: 'Zzkid<img src=x onerror=alert(1)>', relation: 'Child', dob: '2015-06-07', ssn: '•••-••-4444' }],
  plans: [
    { plan_id: 1, line: 'Health', carrier: 'Zz Carrier<img src=x onerror=alert(2)>', plan_name: 'Zz Gold', premium: 175, deductible: 1500, plan_year: 2028,
      covers: { applicant: true, member_ids: [31] },
      history: [{ changed_at: '2026-12-19T01:00:00Z', changed_by: 'agent@example.com', previous: { plan_name: 'Zz Silver', premium: 150, plan_year: 2027 } }] },
    { plan_id: 2, line: 'Vision', plan_name: 'Zz Vision', premium: 12, history: [] },
  ],
  past_plans: [{ plan_id: 3, line: 'Dental', plan_name: 'Zz Dental', removed_at: '2026-12-19T02:00:00Z', unreadable_values: { premium: 'TBD' }, history: [] }],
};

test('opening a client shows the read view in application order, with masked values only', async () => {
  const w = loadApp();
  const calls = setup(w, () => resp(200, MASKED));
  w.editClient(7); await tick(); await tick();
  assert.deepStrictEqual(calls.views, ['record']);
  assert.match(calls.fetches[0].url, /\/health-clients\/7\?masked=1$/);
  const view = w.document.getElementById('viewRecord');
  const ids = Array.from(view.querySelectorAll('section.rv-section')).map((s) => s.id);
  assert.deepStrictEqual(ids, ['rv-lead', 'rv-coverage', 'rv-household', 'rv-contact', 'rv-payment', 'rv-dates', 'rv-income', 'rv-doctors', 'rv-notes', 'rv-tasks', 'rv-files']);
  const text = view.textContent;
  assert.ok(text.includes('•••-••-2222') && text.includes('•••-••-4444') && text.includes('••••4242'));
  assert.ok(!/12\/29/.test(text), 'card expiry shown masked');
  assert.ok(text.includes('Pending') && text.includes('Zz Friend') && text.includes('Billing address'));
  assert.ok(!text.includes('[STATUS:'), 'status marker hidden');
  assert.ok(!view.querySelector('img'), 'names are escaped');
  assert.ok(view.querySelector('.rv-notes').textContent.includes('<b>bold</b>'), 'notes are shown as typed, not as HTML');
  assert.strictEqual(view.querySelectorAll('.rv-secure').length, 7, 'applicant SSN, member SSN, maiden, routing, account, card, expiry');
  assert.ok(view.querySelector('.rv-history').textContent.includes('Zz Silver'));
  assert.ok(view.querySelector('.rv-past').textContent.includes('Zz Dental') && view.querySelector('.rv-past').textContent.includes('TBD'));
  assert.strictEqual(calls.audits.length, 1);
});

test('Copy securely asks the server for that one value and says the copy is logged', async () => {
  const w = loadApp();
  const calls = setup(w, (url, opts) => (/\/reveal$/.test(url) ? resp(200, { value: '900-44-4444' }) : resp(200, MASKED)));
  w.editClient(7); await tick(); await tick();
  const btn = w.document.querySelector('#viewRecord .rv-secure[data-member-id="31"]');
  btn.dispatchEvent(new w.Event('click', { bubbles: true }));
  await tick(); await tick(); await tick();
  const post = calls.fetches.find((f) => /\/reveal$/.test(f.url));
  assert.match(post.url, /\/health-clients\/7\/reveal$/);
  assert.deepStrictEqual(JSON.parse(post.opts.body), { field: 'member_ssn', expected_version: '00000000000000AA', member_id: 31 },
    'the version on screen goes with it, so an older screen copies nothing');
  assert.deepStrictEqual(calls.copied, ['900-44-4444']);
  assert.ok(calls.toasts.some((t) => /logged/.test(t)));
});

test('Copy securely for a card strips spaces; a refusal is reported, nothing copied', async () => {
  const w = loadApp();
  let answer = resp(200, { value: '4111 1111 1111 4242' });
  const calls = setup(w, (url) => (/\/reveal$/.test(url) ? answer : resp(200, MASKED)));
  w.editClient(7); await tick(); await tick();
  const card = w.document.querySelector('#viewRecord .rv-secure[data-field="card_number"]');
  card.dispatchEvent(new w.Event('click', { bubbles: true })); await tick(); await tick(); await tick();
  assert.deepStrictEqual(calls.copied, ['4111111111114242']);
  answer = resp(500, { error: 'Server error. Please try again.' });
  card.dispatchEvent(new w.Event('click', { bubbles: true })); await tick(); await tick(); await tick();
  assert.strictEqual(calls.copied.length, 1);
  assert.ok(calls.toasts.some((t) => /Could not copy/.test(t)));
});

test('an unmasked answer is refused: an error shows and no full value reaches the page (Round F)', async () => {
  const w = loadApp();
  const full = { id: 7, first_name: 'Zzann', last_name: 'Zztest', ssn: '900-11-2222', row_version_hex: '00000000000000AA', members_json: '[]', masked: false };
  const calls = setup(w, () => resp(200, full));
  w.editClient(7); await tick(); await tick(); await tick();
  assert.deepStrictEqual(calls.views, ['record'], 'no fallback to the form with full values');
  assert.strictEqual(calls.fetches.length, 1);
  assert.ok(!w.document.documentElement.outerHTML.includes('900-11-2222'));
  assert.strictEqual(w.eval('_fullRecordFailed'), true, 'nothing can be saved');
});

test('Edit application opens the form masked: no stored SSN, card or bank value reaches the page (Round C)', async () => {
  const w = loadApp();
  const calls = setup(w, (url) => resp(200, /masked=1/.test(url) ? MASKED : { id: 7, first_name: 'Zzann', ssn: '900-11-2222', row_version_hex: 'AB', members_json: '[]' }));
  w.editClient(7); await tick(); await tick();
  w.editRecord(); await tick(); await tick(); await tick();
  assert.strictEqual(calls.fetches.length, 2);
  assert.match(calls.fetches[1].url, /\/health-clients\/7\?masked=1$/, 'the form asks for masked values too');
  assert.ok(!w.document.documentElement.outerHTML.includes('900-11-2222'));
  assert.strictEqual(w.document.getElementById('f_ssn').value, '•••-••-2222');
  assert.strictEqual(w.document.getElementById('f_cardNumber').value, '••••4242');
  assert.strictEqual(w.eval('_rowVersion'), '00000000000000AA');
  assert.strictEqual(calls.views[calls.views.length - 1], 'form_edit');
  assert.strictEqual(w.eval('_fullRecordFailed'), false, 'the form can be saved');
  w.cancelEdit(); await tick(); await tick();
  assert.strictEqual(calls.views[calls.views.length - 1], 'record');
});

test('the form never asks for full values, whatever the record says about its storage (Round F)', async () => {
  const w = loadApp();
  const old = Object.assign({}, MASKED, { records_v2: false });
  const calls = setup(w, () => resp(200, old));
  w.editClient(7); await tick(); await tick();
  w.editRecord(); await tick(); await tick(); await tick(); await tick();
  assert.ok(calls.fetches.every((f) => /\?masked=1$/.test(f.url)), calls.fetches.map((f) => f.url).join(' '));
  assert.ok(!w.document.documentElement.outerHTML.includes('900-11-2222'));
});

test('nothing can be saved from the read view, or while it loads', async () => {
  const w = loadApp();
  let release;
  const calls = setup(w, () => new Promise((r) => { release = () => r({ ok: true, status: 200, json: () => Promise.resolve(MASKED) }); }));
  const saves = [];
  stub(w, { saveClientAPI: (d) => { saves.push(d); return Promise.resolve({ id: 7 }); } });
  w.editClient(7);
  w.saveClient(); await tick();
  release(); await tick(); await tick();
  w.saveClient(); await tick();
  assert.deepStrictEqual(saves, []);
  assert.ok(calls.toasts.length === 2 && calls.toasts.every((t) => /Edit application/.test(t)), JSON.stringify(calls.toasts));
});

test('a reply for a client no longer on screen is dropped', async () => {
  const w = loadApp();
  let release;
  setup(w, () => new Promise((r) => { release = () => r({ ok: true, status: 200, json: () => Promise.resolve(MASKED) }); }));
  w.eval('clients.push({_id:8,f_firstName:"Zzbob"});');
  w.editClient(7);
  const first = release;
  w.editClient(8);
  first(); await tick(); await tick();
  assert.ok(!w.document.getElementById('viewRecord').textContent.includes('Zz Gold'), 'client 7 drawn while 8 is open');
});

test('a failed open says why: expired sign-in, deleted client, or connection', async () => {
  for (const [status, re] of [[401, /sign-in has expired/], [404, /no longer exists/], [500, /connection/]]) {
    const w = loadApp();
    setup(w, () => resp(status, { error: 'x' }));
    w.editClient(7); await tick(); await tick(); await tick();
    assert.match(w.document.querySelector('#viewRecord .rv-loading').textContent, re);
    assert.strictEqual(w.eval('_fullRecordFailed'), true);
  }
});

test('after the read view, nothing saves even if it is closed without opening the form', async () => {
  const w = loadApp();
  const calls = setup(w, () => resp(200, MASKED));
  const saves = [];
  stub(w, { saveClientAPI: (d) => { saves.push(d); return Promise.resolve({ id: 7 }); } });
  w.editClient(7); await tick(); await tick();
  w.document.getElementById('viewRecord').style.display = 'none';
  w.saveClient(); await tick();
  assert.deepStrictEqual(saves, [], 'masked or list-only values were sent as a save');
  assert.ok(calls.toasts.length >= 1);
});

test('a past plan names someone who has since left the household (Round A)', async () => {
  const w = loadApp();
  const row = Object.assign(JSON.parse(JSON.stringify(MASKED)), {
    past_plans: [{ plan_id: 3, line: 'Dental', plan_name: 'Zz Dental', removed_at: '2026-12-19T02:00:00Z', covers: { applicant: true, member_ids: [41] }, history: [] }],
    former_members: [{ member_id: 41, first_name: 'Zzformer', last_name: 'Zztest' }] });
  row.plans[1].covers = { applicant: false, member_ids: [] };
  setup(w, () => resp(200, row));
  w.editClient(7); await tick(); await tick();
  const past = w.document.querySelector('#viewRecord .rv-past').textContent;
  assert.match(past, /Zzformer Zztest/);
  assert.ok(!/a former household member/.test(past));
  const plans = Array.from(w.document.querySelectorAll('#viewRecord .rv-plan')).map((p) => p.textContent);
  assert.ok(/Covers\s*Applicant, Zzkid/.test(plans[0]), 'the health plan names who it covers');
  assert.ok(!/Covers/.test(plans[1]), 'never-recorded coverage is not shown as "Nobody"');
});

test('the record view shows household History (Round B)', async () => {
  const w = loadApp();
  const row = JSON.parse(JSON.stringify(MASKED));
  row.members[0].history = [{ changed_at: '2026-12-21T15:00:00Z', changed_by: 'agent@example.com', previous: { relation: 'Spouse', ssn_changed: true } }];
  setup(w, () => resp(200, row));
  w.editClient(7); await tick(); await tick();
  const hh = w.document.getElementById('rv-household').textContent;
  assert.match(hh, /Household member changes \(1\)/);
  assert.match(hh, /Relation was Spouse; SSN changed/);
});

test('Files and History exist once as the client goes read view → edit → read view (Round E)', async () => {
  const w = loadApp();
  setup(w, () => resp(200, MASKED));
  const count = () => ['clientDocsSection', 'clientAuditSection'].map((id) => w.document.querySelectorAll('[id="' + id + '"]').length);
  w.editClient(7); await tick(); await tick();
  assert.deepStrictEqual(count(), [1, 1]);
  w.editRecord(); for (let i = 0; i < 6; i++) await tick();
  assert.deepStrictEqual(count(), [1, 1]);
  assert.ok(w.document.getElementById('viewForm').contains(w.document.getElementById('clientDocsSection')), 'the form has them now');
  w.clearFormDirty();
  w.editClient(7); for (let i = 0; i < 4; i++) await tick();
  assert.deepStrictEqual(count(), [1, 1]);
  assert.ok(w.document.getElementById('viewRecord').contains(w.document.getElementById('clientDocsSection')), 'and the read view after');
});

test('saving the masked form with a household member sends records only, never a masked SSN (final check)', async () => {
  const w = loadApp();
  const calls = setup(w, (url, o) => o && o.method === 'POST' ? resp(200, { id: 7, row_version_hex: '00000000000000AB' }) : resp(200, MASKED));
  w.editClient(7); await tick(); await tick();
  w.editRecord(); for (let i = 0; i < 4; i++) await tick();
  w.saveClient(); for (let i = 0; i < 6; i++) await tick();
  const post = calls.fetches.find((f) => f.opts && f.opts.method === 'POST');
  assert.ok(post, 'a save went out');
  const body = JSON.parse(post.opts.body);
  assert.ok(Array.isArray(body.members) && body.members.length === 1 && body.members[0].member_id === 31);
  assert.ok(!('members_json' in body) && !('ancil_plans_json' in body), 'the server rebuilds those from the records');
  assert.ok(!post.opts.body.includes('•••-••-4444') || body.members[0].ssn === '•••-••-4444', 'masked SSN only as the unchanged-marker on its record');
});

test('a household SSN is copied by member id only; a member without one has no copy button (Round F, M17)', async () => {
  const w = loadApp();
  const row = Object.assign({}, MASKED, { members: [MASKED.members[0], { first_name: 'Zznoid', relation: 'Child', ssn: '•••-••-5555' }] });
  setup(w, () => resp(200, row));
  w.editClient(7); await tick(); await tick();
  const btns = Array.from(w.document.querySelectorAll('#viewRecord .rv-secure[data-field="member_ssn"]'));
  assert.strictEqual(btns.length, 1);
  assert.strictEqual(btns[0].getAttribute('data-member-id'), '31');
  assert.ok(!w.document.querySelector('[data-member-index]'));
  assert.ok(w.document.getElementById('viewRecord').textContent.includes('•••-••-5555'), 'the masked value still shows');
});

test('people who left the household show in its history, with no SSN (Round G, M12)', async () => {
  const w = loadApp();
  const row = Object.assign({}, MASKED, { removed_members: [{ member_id: 40, first_name: 'Zzgone', last_name: 'Zztest', removed_at: '2026-12-01T10:00:00Z',
    removed_by: 'agent@example.com', history: [{ changed_at: '2026-11-01T10:00:00Z', changed_by: 'agent@example.com', previous: { relation: 'Spouse' } }] }] });
  setup(w, () => resp(200, row));
  w.editClient(7); await tick(); await tick();
  const txt = w.document.getElementById('viewRecord').textContent;
  assert.match(txt, /Zzgone Zztest: removed from the household/);
  assert.match(txt, /Zzgone Zztest: Relation was Spouse|Zzgone Zztest: relation was Spouse/);
});
