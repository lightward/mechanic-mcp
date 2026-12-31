module.exports = {
  root: true,
  ignorePatterns: ['dist/', 'vendor/'],
  env: {es2022: true, node: true},
  parser: '@typescript-eslint/parser',
  parserOptions: {sourceType: 'module', ecmaVersion: 2022},
  extends: ['eslint:recommended'],
  rules: {
    'no-constant-condition': ['error', {checkLoops: false}],
    // TypeScript resolves types, imports and globals during the strict build.
    'no-undef': 'off',
    'no-unused-vars': 'off',
  }
};
