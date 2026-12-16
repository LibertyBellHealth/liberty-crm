'use strict';
// A stored value that isn't one of a dropdown's options used to show blank and be saved blank on the
// next save (plan type, gender, agent), and an unknown status became Active. Synthetic values only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, formDom } = require('./harness');

function roundTrip(w, data) {
  w.clearForm();
  w.setFormData(data);
  return w.getFormData();
}

test('off-list plan type, gender and agent survive open-then-save', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  const out = roundTrip(w, { f_firstName: 'Zztest', f_planType: 'Medicare Advantage', f_gender: 'Male', f_agent: 'Former Agent' });
  assert.strictEqual(out.f_planType, 'Medicare Advantage');
  assert.strictEqual(out.f_gender, 'Male');
  assert.strictEqual(out.f_agent, 'Former Agent');
});

test('an unknown status is kept, not turned into Active', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  const out = roundTrip(w, { f_firstName: 'Zztest', f_notes: '[STATUS:Lapsed]\nsome note' });
  assert.strictEqual(w.clientStatus(out), 'Lapsed');
  assert.match(out.f_notes, /^\[STATUS:Lapsed\]\nsome note$/);
});

test('the kept value is visibly marked as not on the list', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  w.clearForm();
  w.setFormData({ f_planType: 'Medicare Advantage' });
  const sel = w.document.getElementById('f_planType');
  assert.strictEqual(sel.options[sel.selectedIndex].textContent, 'Medicare Advantage (not on list)');
});

test('on-list values are unchanged and get no extra option', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  const sel = w.document.getElementById('f_planType');
  w.clearForm();
  const n = sel.options.length;
  const out = roundTrip(w, { f_planType: 'Medicare', f_gender: 'F', f_notes: '[STATUS:Pending]\n' });
  assert.strictEqual(out.f_planType, 'Medicare');
  assert.strictEqual(out.f_gender, 'F');
  assert.strictEqual(w.clientStatus(out), 'Pending');
  assert.strictEqual(sel.options.length, n);
});

test("one patient's off-list value does not leak into the next patient", () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  roundTrip(w, { f_planType: 'Medicare Advantage' });
  const out = roundTrip(w, { f_firstName: 'Other' });   // no plan type stored
  assert.strictEqual(out.f_planType, '');
  const left = w.document.querySelectorAll('#f_planType option[data-offlist]').length;
  assert.strictEqual(left, 0, 'off-list options are cleared with the form');
});

test('re-applying settings to the dropdowns keeps an off-list agent', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  w.clearForm();
  w.setFormData({ f_agent: 'Former Agent' });
  w.applySettingsToDropdowns();
  assert.strictEqual(w.getFormData().f_agent, 'Former Agent');
});
