'use strict';
// Round D: the same number rules as the server, Excel import with a whole-file check before any write,
// "not confirmed" when an answer is lost, one upload id per file, and a yes before a move to someone
// who no longer matches. Made-up data and test card/routing numbers.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, confirmOk, stub, formDom } = require('./harness');
const X = require('../vendor/xlsx-0.20.3.full.min.js');

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n) => { for (let i = 0; i < (n || 8); i++) await tick(); };
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });

test('the screen uses the server\'s number rules (same cases as the server\'s round-d-validate test)', () => {
  const w = loadApp();
  const cases = [['ssn', '900-11-2222'], ['ssn', '1.23E+08'], ['ssn', '000000000'], ['ssn', '90011222'], ['ssn', '•••-••-1234'],
    ['card_number', '4111 1111 1111 1111'], ['card_number', '4111111111111112'], ['card_number', '4.11111E+15'],
    ['routing', '011000015'], ['routing', '11000015'], ['routing', '011000016'], ['account_num', '000123456'], ['account_num', '12'],
    ['card_exp', '12/29'], ['card_exp', '13/29'], ['card_exp', '1/2029'], ['ssn', ''], ['ssn', null]];
  const expect = [null, 'must be 9 digits', 'must be 9 digits', 'must be 9 digits', null,
    null, 'is not a valid card number (check the digits)', 'must be 13 to 19 digits',
    null, 'must be 9 digits', 'is not a valid routing number (check the digits)', null, 'must be 4 to 17 digits',
    null, 'must be MM/YY', null, null, null];
  assert.deepStrictEqual(cases.map(([f, v]) => w._sensitiveProblem(f, v)), expect);
});

test('a save with a damaged SSN or a mistyped card is refused before it is sent, without the value', async () => {
  const app = loadApp(); resetStorage(app); formDom(app);
  const calls = { toasts: [], posts: [] };
  stub(app, { toast: (m) => calls.toasts.push(String(m)), aiTrack: () => {}, addAuditEntry: () => {}, loadClients: () => {},
    showView: () => {}, openRecordView: () => {}, fetch: (url, o) => { if (o && o.method === 'POST') calls.posts.push(o.body); return resp(201, { id: 5 }); } });
  app.eval('editingId=null;_formDirty=false;_saveInFlight=false;');
  const set = (id, v) => { const el = app.document.getElementById(id); if (el) el.value = v; };
  set('f_firstName', 'Zzsave'); set('f_ssn', '1.23E+08');
  if (!app.document.getElementById('f_cardNumber')) app.document.body.insertAdjacentHTML('beforeend', '<input id="f_cardNumber">');
  set('f_cardNumber', '4111111111111112');
  app.saveClient(); await settle();
  assert.strictEqual(calls.posts.length, 0);
  const t = calls.toasts.join(' ');
  assert.match(t, /Not saved: SSN must be 9 digits; Card number is not a valid card number/);
  assert.ok(!/1\.23E|4111/.test(t));
  set('f_ssn', '900-11-2222'); set('f_cardNumber', '4111 1111 1111 1111');
  app.saveClient(); await settle();
  assert.strictEqual(calls.posts.length, 1, 'fixed, it saves');
});

test('a lost answer on a new client says so, and saving again reuses the same save id', async () => {
  const app = loadApp(); resetStorage(app); formDom(app);
  const calls = { toasts: [], bodies: [] };
  let n = 0;
  stub(app, { toast: (m) => calls.toasts.push(String(m)), aiTrack: () => {}, addAuditEntry: () => {}, loadClients: () => {}, showView: () => {},
    fetch: (url, o) => { calls.bodies.push(JSON.parse(o.body)); return ++n === 1 ? Promise.reject(new TypeError('Failed to fetch')) : resp(201, { id: 5, repeated: true }); } });
  app.eval('editingId=null;_formDirty=false;_saveInFlight=false;');
  app.document.getElementById('f_firstName').value = 'Zzlost';
  app.saveClient(); await settle();
  assert.match(calls.toasts.join(' '), /could not confirm the save .* It is safe, it won't make a second copy/);
  app.saveClient(); await settle();
  assert.strictEqual(calls.bodies.length, 2);
  assert.ok(calls.bodies[0].op_id && calls.bodies[0].op_id === calls.bodies[1].op_id);
  assert.match(calls.toasts.join(' '), /had already been saved/);
});

// ── Import ──────────────────────────────────────────────────────
function importApp() {
  const w = loadApp();
  resetStorage(w);
  if (!w.document.getElementById('mappingBody')) {
    w.document.body.insertAdjacentHTML('beforeend', '<div id="mappingSection"><table><tbody id="mappingBody"></tbody></table>' +
      '<div id="importPreview"></div><span id="importStatus"></span></div><div id="csvFileProblems"></div>');
  }
  w.IMPORT_BATCH_SIZE = 2;
  stub(w, { loadClients: () => {}, _fetchImportRoster: () => Promise.resolve([]), logActivity: () => {},
    _sha256Hex: (t) => Promise.resolve(require('node:crypto').createHash('sha256').update(t).digest('hex')) });
  return w;
}
const load = (w, headers, rows) => {
  w.eval('csvHeaders=' + JSON.stringify(headers) + ';csvData=' + JSON.stringify(rows) + ';');
  w.renderCsvMapping(headers);
};
const status = (w) => w.document.getElementById('importStatus').textContent;
function server(w, opts) {
  const log = [];
  stub(w, { toast: () => {}, fetch: (url, o) => {
    const dry = /dry_run=1/.test(url), body = JSON.parse(o.body);
    log.push({ dry, n: body.length, url });
    if (dry && !body.length) return opts.old ? resp(400, { error: 'Expected array of clients' }) : resp(200, { dry_run: true });
    if (dry) return opts.check ? opts.check(body, log) : resp(200, { dry_run: true, ok: true, row_errors: [], duplicates: [] });
    return opts.write ? opts.write(body, log) : resp(201, { inserted: body.length });
  } });
  return log;
}
const five = () => ['Zza', 'Zzb', 'Zzc', 'Zzd', 'Zze'].map((n) => ({ 'First Name': n, Email: n + '@example.com' }));

test('every batch is checked before any is written; a problem anywhere writes nothing', async () => {
  const w = importApp();
  load(w, ['First Name', 'Email'], five());
  const log = server(w, { check: (body) => (body[0]['first_name'] === 'Zze'
    ? resp(400, { error: '1 problem', row_errors: [{ index: 0, field: 'email', msg: 'is not a valid email' }] })
    : resp(200, { dry_run: true, ok: true, row_errors: [], duplicates: [] })) });
  w.importClients(); await settle(); confirmOk(w); await settle(20);
  assert.deepStrictEqual(log.map((x) => x.dry), [true, true, true], 'all three batches checked, and no write');
  assert.match(status(w), /^Nothing was imported\. Fix these in the file and choose it again:\nLine 6: email is not a valid email/);
});

test('a clean file is checked whole, then written batch by batch', async () => {
  const w = importApp();
  load(w, ['First Name', 'Email'], five());
  const log = server(w, {});
  w.importClients(); await settle(); confirmOk(w); await settle(30);
  assert.deepStrictEqual(log.map((x) => (x.dry ? 'check' : 'write') + x.n), ['check2', 'check2', 'check1', 'write2', 'write2', 'write1']);
  const ids = log.filter((x) => x.n).map((x) => (x.url.match(/batch_id=([0-9a-f]{64})/) || [])[1]);
  assert.ok(ids.every(Boolean));
  assert.deepStrictEqual(ids.slice(0, 3), ids.slice(3), 'the check and the write name the same batch');
  assert.match(status(w), /Imported 5 clients/);
});

test('duplicates the server finds in the check stop the import, unless "Import anyway" was chosen', async () => {
  const w = importApp();
  load(w, ['First Name'], [{ 'First Name': 'Zza' }, { 'First Name': 'Zzb' }]);
  server(w, { check: () => resp(200, { dry_run: true, ok: true, row_errors: [], duplicates: [{ index: 1, duplicate_of: 3 }] }) });
  w.importClients(); await settle(); confirmOk(w); await settle(20);
  assert.match(status(w), /Nothing was imported[\s\S]*Already in the CRM or repeated in this file: line 3\./);
});

test('a check that fails (an old server, a cold start, an expired session) imports nothing', async () => {
  for (const code of [400, 401, 503]) {
    const w = importApp();
    load(w, ['First Name'], [{ 'First Name': 'Zza' }]);
    const log = server(w, { check: () => resp(code, { error: 'Expected array of clients' }) });
    w.importClients(); await settle(); confirmOk(w); await settle(20);
    assert.deepStrictEqual(log.map((x) => (x.dry ? 'check' : 'write') + x.n), ['check1'], code + ': no write');
    assert.match(status(w), /^Nothing was imported/, String(code));
  }
});

test('the batch id depends on the rows alone, not on what the screen has loaded', async () => {
  const w = importApp();
  load(w, ['First Name'], [{ 'First Name': 'Zza' }]);
  const ids = [];
  for (const flag of [false, true]) {
    w.eval('_appTrackSupported=' + flag);
    const log = server(w, {});
    await w._importBatch(w.eval('csvData'), w._importMappings(), false, true);
    ids.push((log[0].url.match(/batch_id=([0-9a-f]{64})/) || [])[1]);
  }
  assert.ok(ids[0]);
  assert.strictEqual(ids[0], ids[1]);
});

test('if the check cannot run, nothing is imported', async () => {
  const w = importApp();
  load(w, ['First Name'], [{ 'First Name': 'Zza' }]);
  const log = [];
  stub(w, { toast: () => {}, fetch: (url) => { log.push(url); return Promise.reject(new TypeError('Failed to fetch')); } });
  w.importClients(); await settle(); confirmOk(w); await settle(20);
  assert.strictEqual(log.length, 1);
  assert.match(status(w), /Nothing was imported: the file could not be checked/);
});

test('a batch whose answer is lost is "not confirmed", and the retry is the same batch', async () => {
  const w = importApp();
  load(w, ['First Name'], [{ 'First Name': 'Zza' }, { 'First Name': 'Zzb' }]);
  let writes = 0;
  const log = server(w, { write: (body) => (++writes === 1 ? Promise.reject(new TypeError('Failed to fetch')) : resp(201, { inserted: 2, already_imported: true })) });
  w.importClients(); await settle(); confirmOk(w); await settle(20);
  assert.match(status(w), /Imported 0 of 2\. Not confirmed: lines 2.3 — We could not confirm these went in .* Retrying is safe/);
  const btn = w.document.querySelector('#importStatus button');
  assert.match(btn.textContent, /Retry 2 rows/);
  btn.click(); await settle(20);
  const w1 = log.filter((x) => !x.dry);
  assert.strictEqual(w1.length, 2);
  assert.strictEqual(w1[0].url.match(/batch_id=\w+/)[0], w1[1].url.match(/batch_id=\w+/)[0]);
  assert.match(status(w), /2 had already gone in on an earlier attempt/);
});

test('SSNs Excel damaged are refused by line before anything is sent, without the values', async () => {
  const w = importApp();
  load(w, ['First Name', 'SSN'], [{ 'First Name': 'Zza', SSN: '900-11-2222' }, { 'First Name': 'Zzb', SSN: '1.23E+08' }, { 'First Name': 'Zzc', SSN: '12345678' }]);
  const log = server(w, {});
  w.importClients(); await settle();
  assert.strictEqual(log.length, 0);
  assert.match(status(w), /Nothing was imported\. SSN must be 9 digits on lines 3.4\. In Excel, format the column as Text/);
  assert.ok(!/1\.23E|12345678/.test(status(w)));
});

test('an Excel file is read from its first sheet, dates as YYYY-MM-DD, rows numbered as in Excel', () => {
  const w = importApp();
  w.XLSX = X;
  const ws = X.utils.aoa_to_sheet([[], ['First Name', 'SSN', 'Date of Birth'], ['Zza', '900-11-2222', { t: 'n', v: 29222, z: 'm/d/yy' }], [], ['Zzb', 4111111111111111, '01/02/1990']]);
  const wb = X.utils.book_new(); X.utils.book_append_sheet(wb, ws, 'Clients'); X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([['x']]), 'Other');
  const p = w.parseWorkbook(new Uint8Array(X.write(wb, { type: 'array', bookType: 'xlsx' })));
  const J = (v) => JSON.parse(JSON.stringify(v));
  assert.deepStrictEqual(J(p.headers), ['First Name', 'SSN', 'Date of Birth']);
  assert.deepStrictEqual(J(p.problems), []);
  assert.deepStrictEqual(J(p.rows.map((r) => [r._line, r['First Name'], r.SSN, r['Date of Birth']])),
    [[3, 'Zza', '900-11-2222', '1980-01-02'], [5, 'Zzb', '4.11111E+15', '01/02/1990']]);
  assert.match(p.rows._note, /Only the first sheet \("Clients"\)/);
  assert.match(w.parseWorkbook(new Uint8Array([1, 2, 3])).problems[0].msg, /not an Excel workbook/);
  assert.match(w.parseWorkbook(new TextEncoder().encode('<html><table></table></html>')).problems[0].msg, /not an Excel workbook/);
  const xls = X.write(wb, { type: 'array', bookType: 'biff8' });
  assert.strictEqual(w.parseWorkbook(new Uint8Array(xls)).rows.length, 2, 'an old .xls opens too');
  const dup = X.utils.book_new(); X.utils.book_append_sheet(dup, X.utils.aoa_to_sheet([['SSN', 'SSN', ''], ['1', '2', 'x']]), 'S');
  assert.deepStrictEqual(J(w.parseWorkbook(new Uint8Array(X.write(dup, { type: 'array', bookType: 'xlsx' }))).problems.map((q) => q.msg)),
    ['the header "SSN" appears twice', 'column 3 has values but no header']);
});

test('the template has exactly the import columns, so they map themselves', () => {
  const w = importApp();
  let written;
  w.XLSX = Object.assign({}, X, { writeFile: (wb, name) => { written = { wb, name }; } });
  w.downloadImportTemplate();
  assert.strictEqual(written.name, 'health-crm-import-template.xlsx');
  const headers = X.utils.sheet_to_json(written.wb.Sheets.Clients, { header: 1 })[0];
  assert.deepStrictEqual(JSON.parse(JSON.stringify(headers)), JSON.parse(JSON.stringify(w.CRM_IMPORT_FIELDS.map((f) => f.label))));
  load(w, headers, []);
  assert.strictEqual(w.document.querySelectorAll('.map-guessed').length, 0, 'every column matched exactly');
  assert.ok(w.CRM_IMPORT_FIELDS.every((f) => w.document.getElementById('map_' + f.key).value === f.label));
});

// ── Uploads ─────────────────────────────────────────────────────
test('each picked file keeps one upload id, so a resend after a lost answer is not stored twice', async () => {
  const w = loadApp(); resetStorage(w);
  w.document.body.insertAdjacentHTML('beforeend', '<input id="docFileInput" type="file"><div id="docUploadStatus"></div>');
  const file = new w.File(['%PDF-1.4'], 'zz.pdf', { type: 'application/pdf' });
  Object.defineProperty(w.document.getElementById('docFileInput'), 'files', { value: [file], configurable: true });
  const ids = [], toasts = [];
  let n = 0;
  stub(w, { stillOnRecord: () => true, loadClientDocs: () => {}, aiTrack: () => {}, authUploadHeaders: () => ({}), toast: (m) => toasts.push(String(m)),
    fetch: (url, o) => { ids.push(o.body.get('uploadId')); return ++n === 1 ? Promise.reject(new TypeError('Failed to fetch')) : resp(201, { uploaded: [{ name: 'd_x.pdf', existing: true }] }); } });
  w.eval('editingId=42;');
  w.uploadClientDoc(42); await settle();
  assert.match(w.document.getElementById('docUploadStatus').textContent, /Not confirmed: zz\.pdf — click Upload again; it is safe/);
  w.uploadClientDoc(42); await settle();
  assert.ok(ids[0] && /^[A-Za-z0-9_-]{8,64}$/.test(ids[0]));
  assert.strictEqual(ids[0], ids[1]);
  assert.match(toasts.join(' '), /zz\.pdf had already been uploaded .* not stored twice/);
  const other = new w.File(['%PDF-1.4'], 'zz.pdf');
  Object.defineProperty(w.document.getElementById('docFileInput'), 'files', { value: [other], configurable: true });
  w.uploadClientDoc(42); await settle();
  assert.notStrictEqual(ids[2], ids[0], 'a new pick is a new upload');
});

test('a check that fails for any other reason (server not set up, no answer) imports nothing', async () => {
  const w = importApp();
  load(w, ['First Name'], [{ 'First Name': 'Zza' }]);
  const log = server(w, { check: () => resp(503, { error: 'Import is not set up on this server yet (its safety table is missing). Nothing was imported.' }) });
  w.importClients(); await settle(); confirmOk(w); await settle(20);
  assert.ok(log.every((x) => x.dry), 'no write');
  assert.match(status(w), /Nothing was imported: the file could not be checked \(Import is not set up/);
});

test('only a server that says it checked counts as checking: an OK without that is treated as the old server', async () => {
  const w = importApp();
  load(w, ['First Name'], [{ 'First Name': 'Zza' }]);
  const log = [];
  stub(w, { toast: () => {}, fetch: (url, o) => { log.push(/dry_run=1/.test(url) ? 'check' : 'write'); return resp(201, { inserted: JSON.parse(o.body).length }); } });
  w.importClients(); await settle(); confirmOk(w); await settle(20);
  assert.deepStrictEqual(log, ['check', 'write'], 'no per-batch check that such a server would treat as a real import');
});
