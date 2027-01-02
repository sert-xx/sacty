import assert from 'node:assert/strict';
import { Children, isValidElement, type ReactNode } from 'react';

type Submit = (event: { preventDefault: () => void }) => void;

/** Follow the rendered form, independent of the layout wrappers around it. */
export function submitRequest(node: ReactNode) {
  function find(children: ReactNode): Submit | undefined {
    for (const child of Children.toArray(children)) {
      if (!isValidElement<{ children?: ReactNode; onSubmit?: Submit }>(child)) continue;
      if (child.type === 'form') return child.props.onSubmit;
      const found = find(child.props.children);
      if (found) return found;
    }
  }
  const submit = find(node);
  assert.ok(submit, '依頼フォームの送信先がありません');
  submit({ preventDefault: () => {} });
}

export function selectedKind(html: string) {
  const options = /<select[^>]* name="mode"[^>]*>(.*?)<\/select>/s.exec(html)?.[1] ?? '';
  return /<option(?=[^>]* selected="")[^>]* value="([^"]+)"/.exec(options)?.[1];
}
