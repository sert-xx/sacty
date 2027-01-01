import type { DefaultTreeAdapterTypes as Html } from 'parse5';

/** HTML の要素を文書順にたどる。コメントや template の非表示の内容は含めない。 */
export function* elements(root: Html.ParentNode): Generator<Html.Element> {
  for (const node of root.childNodes) {
    if ('tagName' in node) {
      yield node;
      yield* elements(node);
    }
  }
}

export function attribute(element: Html.Element, name: string): string | undefined {
  return element.attrs.find((attr) => attr.name === name)?.value;
}
