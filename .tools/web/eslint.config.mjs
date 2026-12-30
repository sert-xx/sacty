import js from '@eslint/js';
import globals from 'globals';
export default [
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: globals.node },
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-constant-binary-expression': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-unneeded-ternary': 'error',
      'no-caller': 'error',
      'no-alert': 'error',
      'prefer-const': 'warn',
      eqeqeq: 'error',
    },
  },
];
