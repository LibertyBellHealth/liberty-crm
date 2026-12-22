'use strict';
// Round J part 2 (independent review 2026-12-22): text readers never invent or silently change values.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, formDom } = require('./harness');
const J = (o) => JSON.parse(JSON.stringify(o));

test('#6 tobacco: only clear answers become Yes/No; "non-smoker", "quit", vaping stay blank and are kept in the notes', () => {
  const w = loadApp();
  const read = (a) => w.parseDiscoveryText(['Name- Zzann Zztest', 'Tobacco- ' + a].join('\n'));
  assert.strictEqual(read('Yes').data.f_tobacco, 'Yes');
  assert.strictEqual(read('no').data.f_tobacco, 'No');
  assert.strictEqual(read('Never smoked').data.f_tobacco, 'No');
  for (const a of ['Non-smoker', 'No smoking', 'Quit 2019', 'Former smoker', 'Vapes sometimes', 'occasionally']) {
    const out = read(a);
    assert.notStrictEqual(out.data.f_tobacco, 'Yes', a + ' became a tobacco user');
    assert.ok(!out.data.f_tobacco, a + ' was turned into an answer');
    assert.ok(out.notesExtras.some((n) => n.includes(a)), a + ' was not kept for the agent');
  }
});

test('#7 medicines: strengths read exactly, nothing invented, uncertain lines flagged and kept as typed', () => {
  const w = loadApp();
  const p = (l) => J(w.parseMedLine(l));
  assert.strictEqual(p('Zzmed .5 mg daily').mg, '0.5mg');
  assert.strictEqual(p('Zzmed 1,000 mg daily').mg, '1,000mg');
  assert.strictEqual(J(w._splitMedLine('Zzmed 1,000 mg daily')).length, 1, '1,000 was split into two medications');
  assert.strictEqual(p('Zzmed 20/10 mg daily').mg, '20/10mg');
  assert.strictEqual(p('Zzmed 50 mg/5 mL twice').mg, '50mg/5ml');
  assert.strictEqual(p('Zzmed 100 mcg').mg, '100mcg');
  assert.strictEqual(p('Zzmed 10 units').mg, '10units');
  const tab = p('Zzmed 1 tablet daily');
  assert.strictEqual(tab.mg, '', 'a tablet count became a strength');
  assert.ok(tab.check && tab.original === 'Zzmed 1 tablet daily');
  assert.strictEqual(p('Zzinhaler 2 puffs twice daily').mg, '');
  // The original line and the flag survive save and reopen (they ride in the medication record).
  resetStorage(w); formDom(w);
  w.document.getElementById('medsContainer').innerHTML = '';
  w.addMedRow(tab);
  const saved = J(w.getFormData().meds[0]);
  assert.strictEqual(saved.original, 'Zzmed 1 tablet daily');
  w.document.getElementById('medsContainer').innerHTML = '';
  w.addMedRow(saved);
  assert.strictEqual(J(w.getFormData().meds[0]).check, tab.check);
  assert.ok(w.document.querySelector('#medsContainer .needs-check'), 'not marked for checking');
});

test('#12 two-digit birth years are never in the future (discovery paste, PDF button)', () => {
  const w = loadApp();
  const now = new Date(), yy = String(now.getFullYear() % 100).padStart(2, '0'), next = String((now.getFullYear() + 2) % 100).padStart(2, '0');
  const today = now.toISOString().slice(0, 10);
  const d1 = w.parseDiscoveryText('Name- Zzann Zztest\nDOB- 03/15/' + next).data.f_dob;
  assert.ok(d1 < today, 'discovery DOB in the future: ' + d1);
  const d2 = w._appPdfRow({ 'First NameRow1': 'Zzann', 'Date Of BirthRow1': '12/31/' + yy })['Date of Birth'];
  assert.ok(d2 <= today, 'PDF DOB in the future: ' + d2);
});

test('#14 #15 #21 phone, card and money formatting keep what was typed', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  assert.strictEqual(w.formatPhoneStr('+1 555 123 4567'), '(555) 123-4567');
  const el = (v) => { const e = w.document.createElement('input'); e.value = v; return e; };
  const ph = el('1-555-123-4567'); w.formatPhone(ph); assert.strictEqual(ph.value, '(555) 123-4567');
  const card = el('4111111111111111123'); w.formatCardNumber(card); assert.strictEqual(card.value.replace(/\s/g, ''), '4111111111111111123');
  const exp = el('12/2030'); w.formatCardExp(exp); assert.strictEqual(exp.value, '12/30');
  const loss = el('-1,250.5'); w.fmtMoney(loss); w.fmtMoneyBlur(loss); assert.strictEqual(loss.value, '-$1250.50');
  const bad = el('1.2.3'); w.fmtMoneyBlur(bad); assert.strictEqual(bad.value, '1.2.3', 'a malformed amount was turned into a number');
  assert.ok(bad.classList.contains('needs-check'));
});

test('#22 opening a client keeps the saved household income total', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  w.setFormData({ f_firstName: 'Zzann', f_primaryIncome: '$20,000.00', f_totalIncome: '$45,000', f_otherIncome1: 'Zzside', f_otherIncomeAmt1: '$5,000.00' });
  assert.strictEqual(w.document.getElementById('f_totalIncome').value, '$45,000');
});
