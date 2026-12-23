'use strict';
// Lead sources on a client: a typed one takes the listed spelling, and a new one joins the shared list. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, formDom } = require('./harness');

function setup(state) {
  const w = loadApp(); resetStorage(w);
  const typed = [];
  stub(w, { _listQuiet: (list, name) => { typed.push(name); return Promise.resolve(); } });
  w.eval('_lists.lead_source=[{id:1,name:"Next Gen",old_names:["Zz Old Gen"]},{id:2,name:"Zz Gone",hidden:true},{id:3,name:"Referral"}];_listsState="' + (state || 'ready') + '";');
  return { w, typed };
}

test('a typed source takes the listed spelling, also from a name it used to have or one that is hidden', () => {
  const { w } = setup();
  assert.deepStrictEqual(['  next gen ', 'zz OLD gen', 'zz gone', ' Zz New Vendor ', ''].map((v) => w.canonicalLeadSource(v)), ['Next Gen', 'Next Gen', 'Zz Gone', 'Zz New Vendor', '']);
  formDom(w);
  w.document.getElementById('f_leadSource').value = 'next GEN';
  assert.strictEqual(w.getFormData().f_leadSource, 'Next Gen');
});

test('only a new source is added; known, hidden, renamed, referral and overlong ones are not, nor any before the list is known', () => {
  const { w, typed } = setup();
  for (const v of ['Zz New Vendor', 'next gen', 'Zz Gone', 'zz old gen', 'Referral: Zz Friend', '', 'x'.repeat(61)]) w._rememberLeadSource(v);
  assert.deepStrictEqual(typed, ['Zz New Vendor']);
  const late = setup('failed');
  late.w._rememberLeadSource('Zz New Vendor');
  assert.deepStrictEqual(late.typed, []);
});
