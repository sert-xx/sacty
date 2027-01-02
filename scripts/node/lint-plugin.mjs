// Oxlint に同等の組み込みルールがない、Sacty 固有の検査。
const invisible =
  /[\v\f\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u2064\u2066-\u2069\ufeff]/;
export default {
  meta: { name: 'sacty' },
  rules: {
    'await-assertion': {
      create(context) {
        return {
          'ExpressionStatement > CallExpression'(node) {
            if (['rejects', 'doesNotReject'].includes(node.callee.property?.name))
              context.report({ node, message: 'await しないと、失敗しても試験が通ります。' });
          },
        };
      },
    },
    'visible-text': {
      create(context) {
        const check = (node) => {
          if (invisible.test(context.sourceCode.getText(node)))
            context.report({
              node,
              message: '見えない文字が含まれています。必要なら \\u で始まるエスケープで書いてください。',
            });
        };
        return { Literal: check, TemplateElement: check, JSXText: check };
      },
    },
  },
};
