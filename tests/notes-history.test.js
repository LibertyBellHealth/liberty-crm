'use strict';
// Phase 3 slice 6: plan history says what changed; "Change plan" opens the form at that
// plan; the contact log adds and removes through the server; tasks show on the read view. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, formDom, confirmOk } = require('./harness');

const tick = () => new Promise((r) => setTimeout(r, 0));
const ticks = async (n) => { for (let i = 0; i < (n || 4); i++) await tick(); };
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
const clone = (o) => JSON.parse(JSON.stringify(o));

function setup(w, row, opts) {
  resetStorage(w); formDom(w);
  const add = (id, html) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', html); };
  add('formTitle', '<div id="formTitle"></div>');
  add('deleteBtn', '<button id="deleteBtn"></button>');
  add('deleteBtn2', '<button id="deleteBtn2"></button>');
  add('viewForm', '<div id="viewForm"><div class="form-card"><div class="form-actions"></div></div></div>');
  add('viewRecord', '<div id="viewRecord" style="display:none"></div>');
  add('healthPlanRec', '<div class="form-section"><div id="healthPlanRec"></div></div>');
  add('pastPlansForm', '<div id="pastPlansForm"></div>');
  add('ancilTypeSelect', '<select id="ancilTypeSelect"><option value=""></option></select>');
  const calls = { posts: [], toasts: [], opened: [] };
  const state = { row: clone(row), next: 50, fail: (opts && opts.fail) || null };
  stub(w, {
    showView: (v) => { w.document.getElementById('viewRecord').style.display = v === 'record' ? 'block' : 'none'; },
    aiTrack: () => {}, addAuditEntry: () => {}, trackRecentRecord: () => {}, loadCarriersToSelect: () => {}, loadClients: () => {},
    toast: (m) => calls.toasts.push(String(m)), restoreCounty: () => {}, wireCopyableFields: () => {}, loadClientDocs: () => {}, loadClientAudit: () => {},
    currentUserEmail: () => 'agent@example.com',
    fetch: (url, o) => {
      url = String(url);
      if (o && o.method === 'POST') {
        calls.posts.push({ url, body: o.body ? JSON.parse(o.body) : null });
        if (state.fail) return resp(state.fail, { error: 'Zz refused' });
        if (/\/contacts$/.test(url)) return resp(201, { contact_id: state.next++ });
        return resp(200, { removed: 1 });
      }
      const r = clone(state.row);
      if (/masked=1/.test(url)) r.masked = true;
      return resp(200, r);
    },
  });
  w.eval('clients=[{_id:7,f_firstName:"Zzann",f_lastName:"Zztest"},{_id:8,f_firstName:"Zzbob"}];editingId=null;_readViewSupported=null;_formDirty=false;_todos=[];');
  return { calls, state };
}
const ROW = {
  id: 7, first_name: 'Zzann', last_name: 'Zztest', row_version_hex: '00000000000000AA', records_v2: true, members_json: '[]', ancil_plans_json: '[]',
  members: [{ member_id: 31, first_name: 'Zzkid', last_name: 'Zztest' }],
  plans: [
    { plan_id: 3, line: 'Health', plan_name: 'Zz Gold <img src=x onerror=alert(1)>', carrier: 'Zz Health', premium: 210, plan_year: 2027,
      covers: { applicant: true, member_ids: [] },
      history: [
        { changed_at: '2026-12-10T10:00:00Z', changed_by: 'zz@example.com', previous: { plan_name: 'Zz Gold <img src=x onerror=alert(1)>', carrier: 'Zz Health', premium: 185, plan_year: 2027, covers: { applicant: true, member_ids: [31] } } },
        { changed_at: '2026-11-01T10:00:00Z', changed_by: 'zz@example.com', previous: { plan_name: 'Zz Gold <img src=x onerror=alert(1)>', carrier: 'Zz Old', premium: 150, plan_year: 2026, covers: { applicant: true, member_ids: [31] } } },
      ] },
    { plan_id: 4, line: 'Dental', plan_name: 'Zz Dental', carrier: 'Zz Teeth', premium: 30, covers: { applicant: true, member_ids: [] }, history: [] },
  ],
  past_plans: [{ plan_id: 2, line: 'Vision', plan_name: 'Zz Eyes', removed_at: '2026-10-01T00:00:00Z', history: [] }],
  contacts: [{ contact_id: 9, kind: 'Call', direction: 'Out', contacted_at: '2026-12-01T12:00:00Z', note: 'Zz <b>renewal</b> call', created_by: 'zz@example.com' }],
};
async function openRead(w) { w.editClient(7); await ticks(); }

test('plan history says what changed in each version, with names for who it covers, escaped', async () => {
  const w = loadApp(); setup(w, ROW);
  await openRead(w);
  const items = Array.from(w.document.querySelectorAll('#rv-coverage .rv-plan-health .rv-history li')).map((li) => li.textContent);
  assert.match(items[0], /Premium: \$185\.00 → \$210\.00/);
  assert.match(items[0], /Covers: Applicant, Zzkid Zztest → Applicant/);
  assert.match(items[1], /Carrier: Zz Old → Zz Health/);
  assert.match(items[1], /Premium: \$150\.00 → \$185\.00/);
  assert.match(items[1], /Renewed for 2027\. /);
  assert.doesNotMatch(items[1], /Plan year/, 'said once');
  assert.ok(!/Plan:/.test(items.join(' ')), 'what did not change is not listed');
  assert.ok(!w.document.querySelector('#rv-coverage img'), 'escaped');
});

test('"Change plan" is on live plans only and opens the form at that plan', async () => {
  const w = loadApp(); setup(w, ROW);
  await openRead(w);
  const btns = w.document.querySelectorAll('#rv-coverage [data-plan-change]');
  assert.strictEqual(btns.length, 2, 'health and dental, not the past Vision plan');
  btns[1].dispatchEvent(new w.Event('click', { bubbles: true }));
  await ticks(6);
  assert.strictEqual(w.document.getElementById('viewRecord').style.display, 'none', 'on the form');
  const wraps = Array.from(w.document.querySelectorAll('#ancilContainer .ancil-row-wrap'));
  const dental = wraps.find((x) => x._plan && x._plan.plan_id === 4);
  assert.ok(dental && dental.querySelector('#planChangeNote'), 'the note sits on the Dental plan');
  assert.match(w.document.getElementById('planChangeNote').textContent, /kept in History/);
  assert.strictEqual(w.eval('_focusPlanAfterLoad'), null, 'used once');
});

test('a plan-change request for one client is not applied to another', async () => {
  const w = loadApp(); setup(w, ROW);
  await openRead(w);
  const left = w.document.getElementById('planChangeNote'); if (left) left.remove();
  w.eval('_focusPlanAfterLoad={client:"8",plan:"3",line:"Health"};');
  w._focusPlanLine();
  assert.strictEqual(w.document.getElementById('planChangeNote'), null);
});

test('the contact log lists entries escaped, adds through the server and shows the new one first', async () => {
  const w = loadApp(); const { calls } = setup(w, ROW);
  await openRead(w);
  const sec = w.document.getElementById('rv-contact-log');
  assert.match(sec.textContent, /Zz <b>renewal<\/b> call/, 'shown as text');
  assert.ok(!sec.querySelector('.cl-note b'));
  const f = sec.querySelector('[data-cl-add]');
  const fld = (n) => f.querySelector('[name="' + n + '"]');
  fld('note').value = '   ';
  f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  assert.strictEqual(calls.posts.length, 0, 'a blank note is not sent');
  fld('kind').value = 'Text'; fld('direction').value = 'In'; fld('contacted_at').value = '2026-12-15'; fld('note').value = ' Zz asked about dental ';
  f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await ticks();
  assert.match(calls.posts[0].url, /\/health-clients\/7\/contacts$/);
  assert.deepStrictEqual(calls.posts[0].body, { kind: 'Text', direction: 'In', contacted_at: '2026-12-15', note: 'Zz asked about dental' });
  const items = Array.from(w.document.querySelectorAll('#rv-contact-log .cl-list li')).map((li) => li.textContent);
  assert.match(items[0], /Text \(incoming\) · agent@example\.com/);
  assert.strictEqual(items.length, 2);
});

test('removing an entry asks first, goes through the server, and takes it off the list', async () => {
  const w = loadApp(); const { calls } = setup(w, ROW);
  await openRead(w);
  w.document.querySelector('[data-cl-remove="9"]').dispatchEvent(new w.Event('click', { bubbles: true }));
  assert.strictEqual(calls.posts.length, 0, 'not before the confirm');
  confirmOk(w); await ticks();
  assert.match(calls.posts[0].url, /\/health-clients\/7\/contacts\/9\/remove$/);
  assert.strictEqual(w.document.querySelectorAll('#rv-contact-log .cl-list li').length, 0);
});

test('a refused add keeps the list as it was and says why; an answer for a client you left is ignored', async () => {
  const w = loadApp(); const { calls, state } = setup(w, ROW, { fail: 400 });
  await openRead(w);
  const f = w.document.querySelector('[data-cl-add]');
  const note = () => f.querySelector('[name="note"]');
  note().value = 'Zz note';
  f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await ticks();
  assert.ok(calls.toasts.some((t) => /Not added: Zz refused/.test(t)));
  assert.strictEqual(w.document.querySelectorAll('#rv-contact-log .cl-list li').length, 1);
  state.fail = null;
  const row = w.eval('_recordViewRow');
  note().value = 'Zz late';
  f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  w.eval('_recordGen++;');
  await ticks();
  assert.strictEqual(row.contacts.length, 1, 'not added to the record left behind');
});

test('no contact log on a server without one; a log that could not be read says so', async () => {
  let w = loadApp(); const r1 = clone(ROW); delete r1.contacts; setup(w, r1);
  await openRead(w);
  assert.strictEqual(w.document.querySelector('[data-cl-add]'), null);
  const r2 = clone(ROW); delete r2.contacts; r2.contacts_error = 'The contact log could not be read.';
  setup(w, r2);
  await openRead(w);
  assert.match(w.document.getElementById('rv-contact-log').textContent, /could not be read/);
  assert.strictEqual(w.document.querySelector('[data-cl-add]'), null);
});

test('tasks for the client show in the read view, and on the form when editing', async () => {
  const w = loadApp(); setup(w, ROW);
  w.eval('_todos=[{id:1,clientId:7,task:"Zz call back",due:"2026-12-30"},{id:2,clientId:8,task:"Zz other"}];');
  await openRead(w);
  const t = w.document.getElementById('rv-tasks-list').textContent;
  assert.strictEqual(w.document.querySelector('#rv-tasks .rv-section-title').textContent, 'Tasks', 'the section keeps its heading');
  assert.ok(t.includes('Zz call back') && !t.includes('Zz other'));
  w.editRecord(); await ticks(6);
  assert.ok(w.document.querySelector('#viewForm #clientTodoSection'), 'on the form');
  assert.strictEqual(w.document.querySelectorAll('#clientTodoSection').length, 1);
});

test('an entry for an earlier day goes below newer ones', async () => {
  const w = loadApp(); setup(w, ROW);
  await openRead(w);
  const f = w.document.querySelector('[data-cl-add]');
  f.querySelector('[name="contacted_at"]').value = '2026-11-20';
  f.querySelector('[name="note"]').value = 'Zz older';
  f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await ticks();
  const items = Array.from(w.document.querySelectorAll('#rv-contact-log .cl-list li')).map((li) => li.textContent);
  assert.match(items[1], /Zz older/);
});

test('a Remove confirmed after moving to another client does nothing', async () => {
  const w = loadApp(); const { calls } = setup(w, ROW);
  await openRead(w);
  w.document.querySelector('[data-cl-remove="9"]').dispatchEvent(new w.Event('click', { bubbles: true }));
  w.eval('_recordGen++;');
  confirmOk(w); await ticks();
  assert.strictEqual(calls.posts.length, 0);
});

test('someone who moved out is still named in the plan history', async () => {
  const w = loadApp();
  const r = clone(ROW); r.members = []; r.moved_members = [{ member_id: 31, name: 'Zzkid Zztest', moved_at: '2026-12-12T00:00:00Z', to_client_id: 12 }];
  setup(w, r);
  await openRead(w);
  const first = w.document.querySelector('#rv-coverage .rv-plan-health .rv-history li').textContent;
  assert.match(first, /Covers: Applicant, Zzkid Zztest → Applicant/);
});

test('when something happened shows on the local calendar; a plain date stays that date', () => {
  const tz = process.env.TZ;
  process.env.TZ = 'America/Detroit';
  try {
    const w = loadApp();
    assert.strictEqual(w._rvStamp('2026-12-20T02:00:00Z'), w._rvDate('2026-12-19'), 'an evening save is that day, not tomorrow');
    assert.strictEqual(w._rvStamp('2026-12-15'), w._rvDate('2026-12-15'), 'a date typed on the page');
    assert.strictEqual(w._rvStamp('2026-12-15T12:00:00Z'), w._rvDate('2026-12-15'), 'a logged contact (kept as noon UTC)');
    assert.strictEqual(w._rvStamp(''), '');
  } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
});
