'use strict';
// Catches mistakes the jsdom tests can miss in the page scripts: undefined names, duplicate keys,
// unreachable code. The three page scripts share one global scope, so each sees the others' names.
const globals = require('globals');
const RULES = {
  'no-undef': 'error', 'no-dupe-keys': 'error', 'no-duplicate-case': 'error', 'no-unreachable': 'error',
  'no-self-assign': 'error', 'no-unsafe-finally': 'error', 'use-isnan': 'error', 'valid-typeof': 'error',
  'no-const-assign': 'error', 'no-func-assign': 'error', 'no-dupe-args': 'error',
};
module.exports = [
  { ignores: ['**/node_modules/**'] },
  {
    files: ['*.js'], ignores: ['tests/**'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'script',
      globals: Object.assign({}, globals.browser, { msal: 'readonly', XLSX: 'readonly', pdfjsLib: 'readonly', appInsights: 'readonly', ROUTING_LOOKUP: 'readonly', ZIP_COUNTIES: 'readonly' }) },
    rules: RULES,
  },
  { files: ['tests/*.js'], languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs', globals: globals.node }, rules: RULES },
];
