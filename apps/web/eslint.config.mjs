import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

const rawHTML = 'HTML を文字列のまま差し込まず、React の要素として描画してください。';

// 全角空白を除く、見えない空白と制御文字。
const invisible = String.raw`/[\v\f\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u2064\u2066-\u2069\ufeff]/`;

export default defineConfig([
  globalIgnores(['.next/', 'out/', 'next-env.d.ts']),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    plugins: { 'react-hooks': reactHooks },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      eqeqeq: 'error',
      'no-alert': 'error',
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      // 和文の全角空白は、画面に出す文章の中でだけ認める。コードとコメントでは認めない。
      // 文章の中でも、ほかの見えない文字は下の no-restricted-syntax で止める。
      'no-irregular-whitespace': ['error', { skipStrings: true, skipTemplates: true, skipJSXText: true }],
      'no-restricted-syntax': [
        'error',
        { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: rawHTML },
        {
          selector: 'MemberExpression[property.name=/^(innerHTML|outerHTML|insertAdjacentHTML)$/]',
          message: rawHTML,
        },
        {
          selector: `Literal[raw=${invisible}], TemplateElement[value.raw=${invisible}], JSXText[raw=${invisible}]`,
          message: '見えない文字が含まれています。必要なら \\u で始まるエスケープで書いてください。',
        },
      ],
    },
  },
]);
