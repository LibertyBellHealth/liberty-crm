'use strict';
// Round N: a hidden number can be shown for 30 seconds, one at a time, each time logged by the server.
// It never goes into the form's box and never outlives the client on screen. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, formDom } = require('./harness');

const tick = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
const resp = (status, body) => Promise.resolve({ ok: status < 300, status, headers: { get: () => null }, json: () => Promise.resolve(body) });
const V = '00000000000000AA', CARD = '4111111111111111', MASK = '••••1111';

function setup({ clip, answer } = {}) {
  const w = loadApp(); resetStorage(w); formDom(w);
  const c = { w, posts: [], toasts: [], timers: [], clip: [] };
  Object.defineProperty(w.navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { c.clip.push(t); return clip ? clip() : Promise.resolve(); } } });
  stub(w, { toast: (m) => c.toasts.push(String(m)), restoreCounty: () => {}, _apiToken: 'x',
    fetch: (u, o) => { c.posts.push(JSON.parse(o.body)); return answer ? answer(c.posts.length) : resp(200, { value: CARD }); } });
  w.eval('editingId=7;');
  w.setFormData({ f_cardNumber: MASK, f_routing: '••••0021', members: [], doctors: [], meds: [], ancilPlans: [] });
  w.eval('editingId=7;_rowVersion="' + V + '";');
  const real = w.setTimeout.bind(w);
  w.setTimeout = (f, ms) => { if (ms === 30000) { c.timers.push(f); return 1; } return real(f, ms); };
  c.add = (id) => {
    const i = w.document.getElementById(id), box = w.document.createElement('div');
    box.className = 'field'; box.innerHTML = '<label>X <button type="button" class="secret-show" data-show="' + id + '">Show</button></label>';
    i.parentNode.insertBefore(box, i); box.appendChild(i);
    return box.querySelector('button');
  };
  c.shown = () => Array.from(w.document.querySelectorAll('.secret-shown')).map((e) => e.textContent);
  return c;
}

test('Show asks the server, names the version, and shows the number without touching the box', async () => {
  const c = setup(), b = c.add('f_cardNumber');
  b.click(); await tick();
  assert.deepStrictEqual(c.posts, [{ field: 'card_number', expected_version: V, purpose: 'show' }]);
  assert.deepStrictEqual(c.shown(), ['4111 1111 1111 1111']);
  assert.strictEqual(c.w.document.getElementById('f_cardNumber').value, MASK, 'the form still holds the mask, so a save changes nothing');
  assert.strictEqual(b.textContent, 'Hide');
  b.click(); await tick();
  assert.deepStrictEqual(c.shown(), []);
  assert.strictEqual(b.textContent, 'Show');
  assert.strictEqual(c.posts.length, 1, 'hiding asks nothing');
});

test('it hides itself after 30 seconds, and only one number shows at a time', async () => {
  const c = setup(), card = c.add('f_cardNumber'), routing = c.add('f_routing');
  card.click(); await tick();
  assert.strictEqual(c.timers.length, 1);
  c.timers[0]();
  assert.deepStrictEqual(c.shown(), []);
  card.click(); await tick(); routing.click(); await tick();
  assert.strictEqual(c.shown().length, 1);
  assert.strictEqual(card.textContent, 'Show');
  assert.strictEqual(routing.textContent, 'Hide');
});

test('leaving the page, another client, or signing out hides it', async () => {
  const leave = {
    view: (w) => { w.eval('VIEWS.length=0'); try { w._doShowView('zz'); } catch (_) { /* only the hiding matters */ } },
    client: (w) => w.setFormData({ members: [], doctors: [], meds: [], ancilPlans: [] }),
    signOut: (w) => w.clearCRMStorage(),
  };
  for (const [name, go] of Object.entries(leave)) {
    const c = setup(), b = c.add('f_cardNumber');
    b.click(); await tick();
    assert.strictEqual(c.shown().length, 1);
    go(c.w);
    assert.deepStrictEqual(c.shown(), [], name);
  }
});

test('an answer that arrives after leaving the client or the page is dropped', async () => {
  for (const leave of ['_recordGen++', '_viewSeq++']) {
    let send; const c = setup({ answer: () => new Promise((r) => { send = r; }) }), b = c.add('f_cardNumber');
    b.click(); await tick();
    c.w.eval(leave);
    send(await resp(200, { value: CARD })); await tick();
    assert.deepStrictEqual(c.shown(), [], leave);
  }
});

test('a refusal says so and shows nothing', async () => {
  const c = setup({ answer: () => resp(409, { error: 'This client was changed since you opened it.' }) }), b = c.add('f_cardNumber');
  b.click(); await tick();
  assert.deepStrictEqual(c.shown(), []);
  assert.ok(c.toasts.some((t) => /Could not show it: This client was changed/.test(t)));
  assert.strictEqual(b.disabled, false);
});

test('a number typed and not saved yet is shown from the box; an empty box says so', async () => {
  const c = setup(), b = c.add('f_cardNumber'), i = c.w.document.getElementById('f_cardNumber');
  i.value = '4242 4242 4242 4242';
  b.click(); await tick();
  assert.deepStrictEqual(c.shown(), ['4242 4242 4242 4242']);
  b.click(); i.value = '';
  b.click(); await tick();
  assert.deepStrictEqual(c.shown(), []);
  assert.strictEqual(c.posts.length, 0);
  assert.ok(c.toasts.includes('Nothing on file.'));
});

test('a household SSN is asked for by member id', async () => {
  const c = setup({ answer: () => resp(200, { value: '900-33-4444' }) }), w = c.w;
  w.addMemberRow({ firstName: 'Zzkid', ssn: '•••-••-4444' });
  const row = w._memberRows().slice(-1)[0]; row.dataset.memberId = 31; row.dataset.ssnLoaded = '•••-••-4444';
  row.querySelector('.secret-show').click(); await tick();
  assert.deepStrictEqual(c.posts, [{ field: 'member_ssn', expected_version: V, member_id: 31, purpose: 'show' }]);
  assert.deepStrictEqual(c.shown(), ['900-33-4444']);
});

test('when the browser blocks the copy, the number is shown instead', async () => {
  const c = setup({ clip: () => Promise.reject(new Error('NotAllowedError')) });
  const copy = c.w.document.createElement('button'); c.w.document.getElementById('f_cardNumber').parentNode.appendChild(copy);
  c.w.copyField('f_cardNumber', copy); await tick();
  assert.deepStrictEqual(c.posts, [{ field: 'card_number', expected_version: V }]);
  assert.deepStrictEqual(c.shown(), ['4111 1111 1111 1111']);
  assert.ok(c.toasts.some((t) => /blocked the copy/.test(t)));
  assert.ok(!c.toasts.some((t) => /^Copied/.test(t)));
});

test('every hidden box in the form has a Show button', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  for (const id of ['f_ssn', 'f_routing', 'f_account', 'f_cardNumber', 'f_cardExp', 'f_mothersMaiden']) assert.ok(html.includes('data-show="' + id + '"'), id);
});
