// Lint rules for correctness only; Prettier owns layout.
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/', 'reports/'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs', globals: globals.node },
    rules: {
      eqeqeq: 'error',
      'no-nested-ternary': 'error',
      'no-var': 'error',
      'prefer-const': 'error'
    }
  },
  {
    // scrollOneViewport() is serialized and runs inside the page.
    files: ['core/scroll.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } }
  }
];
