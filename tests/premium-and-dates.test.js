'use strict';
// Premium = Total Premium minus Subsidy, but a typed premium wins; a year can be typed digit by digit.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub } = require('./harness');

function setup() {
  const w = loadApp(); resetStorage(w);
  const d = w.document;
  ['f_totalPremium', 'f_subsidy', 'f_premium', 'premiumNote'].forEach((id) => { const e = d.getElementById(id); if (e) e.remove(); });
  d.body.insertAdjacentHTML('beforeend', '<input id="f_totalPremium"><input id="f_subsidy"><input id="f_premium"><small id="premiumNote"></small>');
  const el = (id) => d.getElementById(id);
  w._premiumReset();
  return { w, d, el, prem: () => el('f_premium').value, note: () => el('premiumNote').textContent,
    // One key at a time, as the page's own handlers run.
    type: (id, v) => {
      w.premiumReady(); el(id).value = '';
      for (const ch of v || ' ') { el(id).value += ch.trim(); w.fmtMoney(el(id)); w.premiumFill(); }
      w.fmtMoneyBlur(el(id)); w.premiumFill();
    },
    own: (v) => { const p = el('f_premium'); p.value = v; w.premiumTyped(p); w.fmtMoneyBlur(p); w.premiumLeft(p); } };
}

test('premium fills in once both are typed, follows changes, and never goes below $0', () => {
  const f = setup();
  f.type('f_totalPremium', '500');
  assert.strictEqual(f.prem(), '', 'no subsidy typed yet: not guessed');
  f.type('f_subsidy', '400.50');
  assert.strictEqual(f.prem(), '$99.50');
  f.type('f_totalPremium', '650');
  assert.strictEqual(f.prem(), '$249.50');
  f.type('f_subsidy', '900');
  assert.strictEqual(f.prem(), '$0.00');
  f.type('f_subsidy', '0');
  assert.strictEqual(f.prem(), '$650.00', 'a typed 0 is an answer');
  f.type('f_subsidy', '');
  assert.strictEqual(f.prem(), '', 'no leftover figure');
});

test('a typed premium stays, says so when it differs, and emptying it hands it back', () => {
  const f = setup();
  f.type('f_totalPremium', '500'); f.type('f_subsidy', '400');
  f.own('120');
  assert.strictEqual(f.prem(), '$120.00');
  assert.strictEqual(f.note(), 'Total minus subsidy is $100.00');
  f.type('f_subsidy', '300');
  assert.strictEqual(f.prem(), '$120.00');
  f.own('200');
  assert.strictEqual(f.note(), '', 'nothing to say when they agree');
  f.type('f_subsidy', '100');
  assert.strictEqual(f.prem(), '$200.00', 'typed by hand, even though it matched');
  f.own('');
  assert.strictEqual(f.prem(), '$400.00');
  assert.strictEqual(f.note(), '');
});

test('an existing client keeps its saved premium when opened, and when the math never matched', () => {
  const f = setup();
  f.el('f_totalPremium').value = '$500.00'; f.el('f_subsidy').value = '$400.00'; f.el('f_premium').value = '$130.00';
  f.w._premiumReset();
  assert.strictEqual(f.prem(), '$130.00');
  f.type('f_subsidy', '350');
  assert.strictEqual(f.prem(), '$130.00');
  f.el('f_premium').value = '$150.00'; f.w._premiumReset();
  f.type('f_subsidy', '300');
  assert.strictEqual(f.prem(), '$200.00', 'a saved premium that was the math keeps following it');
});

test('a year can be typed one digit at a time; a sixth digit is trimmed; a bad year is cleared on leaving', () => {
  const w = loadApp(); resetStorage(w);
  const d = w.document;
  const said = []; stub(w, { toast: (m) => said.push(m) });
  d.body.insertAdjacentHTML('beforeend', '<input type="date" id="zzDate"><input type="date" id="zzOld" value="1850-01-01">');
  const e = d.getElementById('zzDate');
  const key = (v) => { e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); return e.value; };
  const leave = (x) => x.dispatchEvent(new w.Event('focusout', { bubbles: true }));
  for (const v of ['0002-05-24', '0020-05-24', '0200-05-24', '2000-05-24']) assert.strictEqual(key(v), v);
  leave(e);
  assert.strictEqual(e.value, '2000-05-24');
  assert.strictEqual(key('20001-05-24'), '2000-05-24');
  let changed = 0; e.addEventListener('change', () => { changed++; });
  key('0020-05-24'); leave(e);
  assert.strictEqual(e.value, '');
  assert.strictEqual(changed, 1, 'so the age clears too');
  assert.match(said.join(), /all four digits/);
  leave(d.getElementById('zzOld'));
  assert.strictEqual(d.getElementById('zzOld').value, '1850-01-01', 'a date on file is not touched by passing through');
});

test('leaving an SSN short of digits says how many are missing, and finishing it clears the message', () => {
  const w = loadApp(); resetStorage(w);
  const d = w.document;
  d.body.insertAdjacentHTML('beforeend', '<div class="field" id="zzF"><input data-field="ssn" id="zz_ssn"></div>');
  const e = d.getElementById('zz_ssn');
  const note = () => (d.querySelector('#zzF .num-note') || {}).textContent;
  const type = (v) => { e.value = v; w.formatSSN(e); e.dispatchEvent(new w.Event('input', { bubbles: true })); };
  const leave = () => e.dispatchEvent(new w.Event('focusout', { bubbles: true }));
  type('12345678');
  assert.strictEqual(note(), undefined, 'not while still typing');
  leave();
  assert.strictEqual(note(), 'Missing 1 digit');
  type('123456');
  assert.strictEqual(note(), 'Missing 3 digits');
  type('123456789');
  assert.strictEqual(note(), undefined);
  type('000000000'); leave();
  assert.strictEqual(note(), 'Not a valid SSN');
  type(''); leave();
  assert.strictEqual(note(), undefined, 'blank is allowed');
  type('12'); leave(); w._formNotesReset();
  assert.strictEqual(note(), undefined, 'does not follow to the next client');
});

test('Tab goes from one box to the next, not to the copy icon', () => {
  const w = loadApp(); resetStorage(w);
  const d = w.document;
  if (!d.getElementById('viewForm')) d.body.insertAdjacentHTML('beforeend', '<div id="viewForm"></div>');
  d.getElementById('viewForm').insertAdjacentHTML('beforeend', '<div class="field" id="zzCopy"><input id="zz_copy"></div>');
  w.wireCopyableFields();
  assert.strictEqual(d.querySelector('#zzCopy .copy-hover-btn').tabIndex, -1);
});

test('Use applicant puts the applicant\'s name on the account', () => {
  const w = loadApp(); resetStorage(w);
  const d = w.document, said = [];
  let dirty = 0;
  stub(w, { toast: (m) => said.push(m), markFormDirty: () => { dirty++; } });
  ['f_firstName', 'f_lastName', 'f_accountName'].forEach((id) => { const e = d.getElementById(id); if (e) e.remove(); d.body.insertAdjacentHTML('beforeend', '<input id="' + id + '">'); });
  d.getElementById('f_accountName').value = 'Zz Kept';
  w.useApplicantName();
  assert.strictEqual(d.getElementById('f_accountName').value, 'Zz Kept', 'no name yet: nothing is wiped');
  assert.strictEqual(said.length, 1);
  d.getElementById('f_firstName').value = ' Zzann '; d.getElementById('f_lastName').value = 'Zztest';
  w.useApplicantName();
  assert.strictEqual(d.getElementById('f_accountName').value, 'Zzann Zztest');
  assert.strictEqual(dirty, 1);
});

test('the card type comes from the number, and the matching name lights up', () => {
  const w = loadApp(); resetStorage(w);
  const d = w.document;
  ['f_cardType', 'f_cardNumber', 'cardBrands'].forEach((id) => { const e = d.getElementById(id); if (e) e.remove(); });
  d.body.insertAdjacentHTML('beforeend', '<input id="f_cardNumber"><span id="cardBrands"></span><select id="f_cardType"><option></option><option>Visa</option><option>Mastercard</option><option>Amex</option><option>Discover</option></select>');
  const cn = d.getElementById('f_cardNumber'), ct = d.getElementById('f_cardType');
  const lit = () => Array.from(d.querySelectorAll('#cardBrands .on')).map((e) => e.textContent).join();
  const type = (v) => { cn.value = v; w.autoDetectCardType(cn); return ct.value + '/' + lit(); };
  w._formNotesReset();
  assert.strictEqual(d.querySelectorAll('#cardBrands .card-brand').length, 4);
  assert.strictEqual(lit(), '');
  assert.strictEqual(type('4'), 'Visa/Visa');
  assert.strictEqual(type('5'), 'Mastercard/Mastercard');
  assert.strictEqual(type('2221'), 'Mastercard/Mastercard');
  assert.strictEqual(type('37'), 'Amex/Amex');
  assert.strictEqual(type('30'), '/', 'Diners is not Amex');
  assert.strictEqual(type('6011'), 'Discover/Discover');
  assert.strictEqual(type(''), '/', 'a removed card leaves no type behind');
  w._setSelectValue(ct, '<b>Zz Card</b>'); w._formNotesReset();
  assert.strictEqual(lit(), '<b>Zz Card</b>', 'an odd saved type still shows, as text');
  ct.value = ''; cn.value = '4111'; w._formNotesReset();
  assert.strictEqual(ct.value, '', 'opening a client changes nothing');
});

test('a card or routing number that cannot be real says so on leaving the box', () => {
  const w = loadApp(); resetStorage(w);
  const d = w.document;
  ['f_cardNumber', 'f_routing'].forEach((id) => { const e = d.getElementById(id); if (e) e.remove(); d.body.insertAdjacentHTML('beforeend', '<div class="field" id="zz_' + id + '"><input id="' + id + '"></div>'); });
  const leave = (id, v) => { const e = d.getElementById(id); e.value = v; e.dispatchEvent(new w.Event('focusout', { bubbles: true })); return (d.querySelector('#zz_' + id + ' .num-note') || {}).textContent; };
  assert.strictEqual(leave('f_cardNumber', '4111 1111 1111 1111'), undefined);
  assert.strictEqual(leave('f_cardNumber', '4111 1111 1111 1112'), 'Not a real card number. Check for a wrong or swapped digit.');
  assert.strictEqual(leave('f_cardNumber', '4111 1111 1111 112'), 'Missing 1 digit');
  assert.strictEqual(leave('f_cardNumber', '3782 822463 1000'), 'Missing 1 digit', 'Amex has 15');
  assert.strictEqual(leave('f_cardNumber', '•••• 1111'), undefined, 'a hidden number on file is not judged');
  assert.strictEqual(leave('f_routing', '110000000'), undefined);
  assert.strictEqual(leave('f_routing', '110000001'), 'Check the digits');
  assert.strictEqual(leave('f_routing', '11000'), 'Missing 4 digits');
  assert.strictEqual(leave('f_routing', ''), undefined);
});
