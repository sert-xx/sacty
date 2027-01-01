import { parseFragment, type DefaultTreeAdapterTypes as Html } from 'parse5';
import { elements } from '../scripts/html';

export { attribute } from '../scripts/html';

export function all(root: string | Html.ParentNode, tag: string): Html.Element[] {
  const parent = typeof root === 'string' ? parseFragment(root) : root;
  return [...elements(parent)].filter((node) => node.tagName === tag);
}

export function textOf(node: Html.Node): string {
  if ('value' in node) return node.value;
  return 'childNodes' in node ? node.childNodes.map(textOf).join('') : '';
}
