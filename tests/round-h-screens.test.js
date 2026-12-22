'use strict';
// Round H screen fixes (independent verification, 2026-12-21). Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub } = require('./harness');

const tick = () => new Promise((r) => setTimeout(r, 0));
function app() { const w = loadApp(); resetStorage(w); return w; }

test('attaching the application PDF carries the open form forward to the new version', () => {
  const w = app();
  stub(w, { stillOnRecord: () => true });
  w.eval("_rowVersion='AA00000000000001';clients=[{_id:'7',f_rowVersion:'aa00000000000001'},{_id:'8',f_rowVersion:'AA00000000000001'}];");
  w._carryClientVersion('7', { from: 'AA00000000000001', to: 'AA00000000000002' });
  assert.strictEqual(w.eval('_rowVersion'), 'AA00000000000002');
  assert.strictEqual(w.eval('clients[0].f_rowVersion'), 'AA00000000000002');
  assert.strictEqual(w.eval('clients[1].f_rowVersion'), 'AA00000000000001', 'another client is untouched');
  // A form at some other version is someone else's change: left for the usual check.
  w.eval("_rowVersion='BB00000000000009';");
  w._carryClientVersion('7', { from: 'AA00000000000002', to: 'AA00000000000003' });
  assert.strictEqual(w.eval('_rowVersion'), 'BB00000000000009');
});

test('Advanced Search compares dates as dates, and a missing date is outside the range', () => {
  const w = app();
  assert.strictEqual(w._inDateRange('06/01/1955', '1940-01-01', '1960-12-31'), true);
  assert.strictEqual(w._inDateRange('1955-06-01', '1940-01-01', '1960-12-31'), true);
  assert.strictEqual(w._inDateRange('12/31/1961', '1940-01-01', '1960-12-31'), false);
  assert.strictEqual(w._inDateRange('', '1940-01-01', ''), false);
  assert.strictEqual(w._inDateRange(null, '', '1960-12-31'), false);
  assert.match(w.runAdvSearch.toString(), /_inDateRange\(c\.f_dob,dobStart,dobEnd\)/);
});

test('removing an Other Income row counts as an edit', () => {
  const w = app();
  stub(w, { updateOtherIncomeAddBtn: () => {}, calcTotalIncome: () => {} });
  w.document.body.insertAdjacentHTML('beforeend', '<div class="oi-row"><button id="zzrm"></button></div>');
  w.eval('_formDirty=false;');
  w.removeOtherIncomeRow(w.document.getElementById('zzrm'));
  assert.strictEqual(w.eval('_formDirty'), true);
});

test('import rows never depend on the carrier list, so a retried file keeps its batch id (Round I)', () => {
  const w = app();
  const m = w._fullAppMapping(['Application file', 'First Name', 'Plan Name']);
  Object.assign(m, { f_firstName: 'First Name', f_planName: 'Plan Name' });
  const row = { 'Application file': 'a.pdf', 'First Name': 'Zzann', 'Plan Name': 'Zzcarrier Gold' };
  w.eval('carriers=[];');
  const a = JSON.stringify(w.clientToDbRow(w._importRowToData(row, m)));
  w.eval("carriers=[{name:'Zzcarrier'}];");
  const b = JSON.stringify(w.clientToDbRow(w._importRowToData(row, m)));
  assert.strictEqual(a, b, 'the carrier list changed the rows, so a retry would get a new batch id');
  // The PDF button fills one form now: it uses the live list.
  assert.strictEqual(w._importRowToData(row, w._appPdfMapping()).f_planCarrier, 'Zzcarrier');
});

test('a PDF read that finishes after the agent left the page fills nothing', async () => {
  const w = app();
  const filled = [], toasts = [];
  stub(w, { toast: (m) => toasts.push(m), _appPdfFields: () => Promise.resolve({ FirstName: 'Zzann' }),
    _appPdfRow: () => ({ 'First Name': 'Zzann' }), _fillNewClientFromRow: (r) => filled.push(r) });
  const file = new w.File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], 'a.pdf', { type: 'application/pdf' });
  w.newClientFromPdf({ target: { files: [file] } });
  w.eval('_viewSeq++;');   // the agent opened another screen
  for (let i = 0; i < 20 && !toasts.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(filled.length, 0);
  assert.ok(toasts.some((t) => /Nothing was filled/.test(t)), JSON.stringify(toasts));
  w.newClientFromPdf({ target: { files: [file] } });
  for (let i = 0; i < 20 && !filled.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(filled.length, 1, 'still on the page: filled');
});
