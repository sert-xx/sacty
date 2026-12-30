// The scheme and the host, or the user and the host of the short SSH form.
const rootPattern = /^(?:(?:https|ssh):\/\/[^/]+\/|[^/:]+:\/?)/;

export function isRelativeUrl(text: string): boolean {
  return /^\.\.?\//.test(text);
}

/**
 * Resolves the URL of a submodule like Git does, from the URL of the repository
 * that contains it. Undefined if it leaves the host. The result still has to be
 * parsed, because the rest of the text is taken over unchanged.
 */
export function resolveUrl(base: string, relative: string): string | undefined {
  const root = rootPattern.exec(base)?.[0];
  if (root === undefined) return undefined;
  const parts = base.slice(root.length).split('/');
  const steps = relative.split('/');
  while (steps[0] === '.' || steps[0] === '..') {
    if (steps.shift() === '..' && parts.pop() === undefined) return undefined;
  }
  return root + [...parts, ...steps].join('/');
}
