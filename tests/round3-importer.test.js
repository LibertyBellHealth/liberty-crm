'use strict';
// Round 3 of the 2026-12-18 review: the importer, before the AgencyBloc patients go in. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const nodeCrypto = require('node:crypto');
const {loadApp, resetStorage, confirmOk, stub: stubBase} = require('./harness');
// Every server now has the whole-file check (dry_run=1); these tests are about what happens after it passes.
const stub = (w, o) => {
  if (o && o.fetch) {
    const f = o.fetch;
    o.fetch = (url, opts) => (/dry_run=1/.test(String(url))
      ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ dry_run: true, ok: true, row_errors: [], duplicates: [] }) })
      : f(url, opts));
  }
  if (o && o._importBatch) {
    const ib = o._importBatch;
    o._importBatch = (rows, mapping, dup, dry) => (dry ? Promise.resolve({ dry_run: true, ok: true, row_errors: [], duplicates: [] }) : ib(rows, mapping, dup, dry));
  }
  return stubBase(w, o);
};
const AB = require('./agencybloc-headers');

function app() {
  const w = loadApp();
  resetStorage(w);
  if (!w.document.getElementById('csvFileProblems')) w.document.body.insertAdjacentHTML('beforeend', '<div id="csvFileProblems" style="display:none"></div>');
  if (!w.document.getElementById('mappingBody')) {
    w.document.body.insertAdjacentHTML('beforeend',
      '<div id="mappingSection"><table><tbody id="mappingBody"></tbody></table>' +
      '<div id="importPreview"></div><span id="importStatus"></span></div>');
  }
  w.document.getElementById('mappingBody').innerHTML = '';
  w.eval('csvHeaders=[];csvData=[];_importFailedRows=[];');
  stub(w, { loadClients: () => {}, _fetchImportRoster: () => Promise.resolve([]), toast: () => {}, logActivity: () => {} });
  return w;
}
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const mapped = (w, key) => w.document.getElementById('map_' + key).value;
const withLines = (rows) => rows.map((r, i) => Object.defineProperty(Object.assign({}, r), '_line', { value: i + 2, enumerable: false }));
function loadRows(w, headers, rows) {
  w.eval('csvHeaders=' + JSON.stringify(headers) + ';csvData=[];');
  withLines(rows).forEach((r) => w.eval('csvData').push(r));
}

test('a good file reads cleanly, and rows keep their real file line', () => {
  const w = app();
  const out = w.parseCSV('First Name,Notes\nAda,"line one\nline two"\n\nBo,plain\n');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(out.problems)), []);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(out.rows.map((r) => r._line))), [2, 5], 'the quoted line break and the blank line count');
  assert.strictEqual(out.rows[0].Notes, 'line one\nline two');
});

test('a stray quote in the middle of a cell is reported and does not swallow the rows after it', () => {
  const w = app();
  const out = w.parseCSV('First Name,Notes\nAda,said "hi\nBo,ok\nCy,ok\n');
  assert.strictEqual(out.rows.length, 3, 'the following rows were merged into one cell');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(out.problems.map((p) => p.line))), [2]);
});

test('an unclosed quote, a repeated column name and a short or long row are each reported by line', () => {
  const w = app();
  let out = w.parseCSV('First Name,Notes\nAda,"never closed\nBo,ok\n');
  assert.match(out.problems.map((p) => p.line + ' ' + p.msg).join('|'), /^2 a quote mark that is never closed/);
  out = w.parseCSV('First Name,Phone,phone\nAda,1,2\n');
  assert.match(out.problems[0].msg, /appears more than once/);
  out = w.parseCSV('First Name,Last Name,Phone\nAda,X\nBo,Y,1,extra\nCy,Z,1,\n');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(out.problems.map((p) => p.line))), [2, 3], 'a trailing empty cell is harmless; data past the header is not');
});

test('a damaged file stops at the reader: no mapping, a clear message', async () => {
  const w = app();
  w.document.getElementById('mappingSection').style.display = 'block';
  const file = new w.File(['First Name,Notes\nAda,"open\n'], 'x.csv', { type: 'text/csv' });
  w.handleCSV({ target: { files: [file] } });
  await settle(20);
  assert.strictEqual(w.document.getElementById('mappingSection').style.display, 'none');
  // The list must be somewhere the operator can see it, not inside the hidden mapping section.
  const box = w.document.getElementById('csvFileProblems');
  assert.ok(box && !box.closest('#mappingSection'), 'problem list is inside the hidden section');
  assert.strictEqual(box.style.display, 'block');
  assert.match(box.textContent, /looks damaged[\s\S]*Line 2: a quote mark that is never closed/);
  assert.strictEqual(w.eval('csvData.length'), 0);
});

test('AgencyBloc columns: the servicing agent is the agent, and one column fills one field', () => {
  const w = app();
  w.renderCsvMapping(AB);
  assert.strictEqual(mapped(w, 'f_agent'), 'Servicing Agent Name');
  assert.strictEqual(mapped(w, 'f_totalMonthly'), 'Total Monthly Premium');
  assert.notStrictEqual(mapped(w, 'f_premium'), 'Total Monthly Premium');
  const used = Array.from(w.document.querySelectorAll('#mappingBody select')).map((s) => s.value).filter(Boolean);
  assert.strictEqual(new Set(used).size, used.length, 'a column was guessed for two fields');
});

test('choosing one column for two fields is refused before anything is sent', async () => {
  const w = app();
  const sent = [];
  stub(w, { fetch: (u) => { sent.push(u); return Promise.resolve({ ok: true, json: () => Promise.resolve({}) }); } });
  loadRows(w, ['First Name', 'Total'], [{ 'First Name': 'Zza', Total: '10' }]);
  w.renderCsvMapping(['First Name', 'Total']);
  w.document.getElementById('map_f_premium').value = 'Total';
  w.document.getElementById('map_f_totalMonthly').value = 'Total';
  w.importClients();
  await settle();
  assert.match(w.document.getElementById('importStatus').textContent, /"Total" is chosen for Premium and Total Monthly/);
  assert.strictEqual(sent.length, 0);
});

test('a row with no agent is not given one; the confirm lists those rows', async () => {
  const w = app();
  assert.strictEqual(w._importRowToData({ 'First Name': 'Zza' }, { f_firstName: 'First Name' }).f_agent, undefined);
  loadRows(w, ['First Name', 'Agent'], [{ 'First Name': 'Zza', Agent: 'A One' }, { 'First Name': 'Zzb', Agent: '' }]);
  w.renderCsvMapping(['First Name', 'Agent']);
  w.importClients();
  await settle();
  assert.match(w.document.getElementById('confirmMessage').textContent, /No agent in the file[^\n]*line 3\./);
});

test('rows with no name are left out and listed; the rest still import', async () => {
  const w = app();
  let sent = null;
  stub(w, { _importBatch: (rows) => { sent = rows; return Promise.resolve({ inserted: rows.length }); } });
  loadRows(w, ['First Name', 'Last Name', 'Phone'], [{ 'First Name': 'Zza', 'Last Name': '', Phone: '1' }, { 'First Name': '', 'Last Name': '', Phone: '2' }, { 'First Name': '', 'Last Name': 'Zzc', Phone: '3' }]);
  w.renderCsvMapping(['First Name', 'Last Name', 'Phone']);
  w.importClients();
  await settle();
  assert.match(w.document.getElementById('confirmMessage').textContent, /No first or last name, NOT imported: line 3\./);
  confirmOk(w);
  await settle();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(sent.map((r) => r._line))), [2, 4]);
});

test('duplicate check ignores accents but not other alphabets', () => {
  const w = app();
  assert.strictEqual(w._patientKey('José', "O'Brien", '1980-01-02'), w._patientKey('Jose', 'OBRIEN', '01/02/1980'));
  assert.notStrictEqual(w._patientKey('李', 'Smith', '1980-01-02'), w._patientKey('王', 'Smith', '1980-01-02'));
});

test('each batch carries its fingerprint; the same rows give the same one, "import anyway" a different one', async () => {
  const w = app();
  Object.defineProperty(w, 'crypto', { value: nodeCrypto.webcrypto, configurable: true });
  w.TextEncoder = TextEncoder;
  const urls = [], bodies = [];
  stub(w, { fetch: (u, o) => { urls.push(String(u)); bodies.push(o.body); return Promise.resolve({ ok: true, status: 201, json: () => Promise.resolve({ inserted: 1 }) }); } });
  const rows = withLines([{ 'First Name': 'Zza' }]);
  const m = { f_firstName: 'First Name' };
  await w._importBatch(rows, m, false);
  await w._importBatch(rows, m, false);
  await w._importBatch(rows, m, true);
  const id = (u) => (u.match(/batch_id=([0-9a-f]{64})/) || [])[1];
  assert.ok(id(urls[0]), 'no batch id sent');
  assert.strictEqual(id(urls[0]), nodeCrypto.createHash('sha256').update(bodies[0]).digest('hex'));
  assert.strictEqual(id(urls[1]), id(urls[0]));
  assert.notStrictEqual(id(urls[2]), id(urls[0]));
  assert.match(urls[2], /allow_duplicates=1&batch_id=/);
});

test('a batch the server already had is reported as gone in earlier, not as new', async () => {
  const w = app();
  stub(w, { _importBatch: () => Promise.resolve({ inserted: 2, already_imported: true }) });
  w._doImportClients(withLines([{ 'First Name': 'Zza' }, { 'First Name': 'Zzb' }]), { f_firstName: 'First Name' }, false);
  await settle();
  const t = w.document.getElementById('importStatus').textContent;
  assert.match(t, /^Imported 0 clients\. 2 had already gone in on an earlier attempt/);
});

test('in the real page, the damaged-file box sits outside the hidden mapping section', () => {
  const { JSDOM } = require('jsdom');
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  const doc = new JSDOM(html).window.document;
  const box = doc.getElementById('csvFileProblems');
  assert.ok(box, 'index.html has no csvFileProblems box');
  assert.strictEqual(box.closest('#mappingSection'), null);
});

test('after a damaged file, choosing the fixed file again (same name) is read again', async () => {
  const w = app();
  const target = { files: [new w.File(['First Name\n"open\n'], 'x.csv')], value: 'C:\\fakepath\\x.csv' };
  w.handleCSV({ target });
  assert.strictEqual(target.value, '', 'the picker keeps the old choice, so the same file fires no change');
});
