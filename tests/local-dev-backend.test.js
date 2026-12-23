'use strict';
// The Health CRM had its backend and sign-in redirect hard-wired to production, so the only place
// it could run was the live site — there was nowhere safe to test it, ahead of a 1,000-record
// import. Served from localhost it now talks to the DEV backend (fake data) and redirects sign-in
// back to localhost, mirroring the switch Home Care has had for months.
//
// The property that matters most is the negative one: only the production site talks to production;
// localhost and PR previews never do. A switch that got either wrong would be
// the worst bug this file could have, so each direction is asserted against the real app.js.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const PROD_API = 'https://liberty-health-api.azurewebsites.net/api';
const DEV_API = 'https://liberty-health-api-dev.azurewebsites.net/api';
const PROD_APP = 'cd91282b-ecf9-42f7-b6eb-37d81e48456d';
const DEV_APP = '28359e78-563f-48fd-a2a9-8af7939b98b2';
const PROD_SITE = 'https://polite-pebble-039f4a010.7.azurestaticapps.net';

// Load the real app.js at a given address and read what it chose. The choice is made in the first
// lines of the file, before anything that needs a full page, so a later startup error in this bare
// DOM cannot affect it.
function configAt(url) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url, runScripts: 'outside-only' });
  const w = dom.window;
  w.fetch = () => new Promise(() => {});
  try { w.eval(src); } catch (e) { /* startup may throw without the real page; config is already set */ }
  const out = { api: w.API_BASE, redirect: w.REDIRECT_URI, appId: w.API_APP_ID };
  w.close();
  return out;
}

test('served from localhost, it talks to the dev backend and signs in back to localhost', () => {
  const c = configAt('http://localhost:4280/');
  assert.strictEqual(c.api, DEV_API, 'localhost must use the dev backend, got ' + c.api);
  assert.strictEqual(c.redirect, 'http://localhost:4280', 'sign-in must return to localhost, got ' + c.redirect);
  assert.strictEqual(c.appId, DEV_APP, 'localhost must ask for a dev-backend token');
});

test('the production site still talks to production, unchanged', () => {
  const c = configAt(PROD_SITE + '/');
  assert.strictEqual(c.api, PROD_API, 'production must never use the dev backend');
  assert.strictEqual(c.redirect, PROD_SITE);
  assert.strictEqual(c.appId, PROD_APP, 'production must keep its own sign-in registration');
});

test('our own address is production too, and sign-in returns to it', () => {
  const c = configAt('https://crm.libertybellhealth.com/');
  assert.strictEqual(c.api, PROD_API);
  assert.strictEqual(c.appId, PROD_APP);
  assert.strictEqual(c.redirect, 'https://crm.libertybellhealth.com');
});

test('a PR preview talks to the dev backend, never production', () => {
  const c = configAt('https://polite-pebble-039f4a010-25.centralus.7.azurestaticapps.net/');
  assert.strictEqual(c.api, DEV_API, 'only the production site may use the production backend');
  assert.strictEqual(c.appId, DEV_APP);
});

test('a lookalike host does not count as production', () => {
  for (const url of ['https://polite-pebble-039f4a010.7.azurestaticapps.net.example.com/',
                     'https://xpolite-pebble-039f4a010.7.azurestaticapps.net/',
                     'https://crm.libertybellhealth.com.example.com/', 'https://xcrm.libertybellhealth.com/']) {
    assert.strictEqual(configAt(url).api, DEV_API, url);
  }
});
