import { compilePattern, limitTime } from './pattern.js';
import {
  type Collection,
  lookupCandidates,
  lookupDiscovery,
  LookupError,
  type LookupMode,
  lookupSources,
  type Query,
} from './query.js';
import { related } from './related.js';
import { boundary, excerpt, paginate } from './text.js';

const maxPattern = 512;
const maxLimit = 100;
const maxBytes = 12 * 1024;
/** Longer lines are split into several entries, so that no text is lost. */
const maxEntry = 2000;

const snapshotNotice = '[Stage-start snapshot only. Check current files before acting.]\n';

/** Throws a LookupError if the query is invalid or not offered in this mode. */
export function lookup(collection: Collection, query: Query, mode: LookupMode): string {
  const { operation, path, pattern, offset } = query;
  if (offset < 0 || Buffer.byteLength(pattern) > maxPattern) throw new LookupError('invalid query');
  if (query.limit !== undefined && (mode === lookupSources || query.limit < 1)) {
    throw new LookupError('invalid query');
  }
  const limit = query.limit === undefined ? undefined : Math.min(query.limit, maxLimit);

  if (operation === 'related' && mode !== lookupSources) {
    const found = related(collection, query, limit);
    return mode === lookupCandidates ? snapshotNotice + found : found;
  }
  if (mode === lookupCandidates) {
    // The files may have changed since. Only the worktree shows their content.
    throw new LookupError('only related is available. Check current files directly');
  }
  if (operation !== 'list' && operation !== 'search' && operation !== 'read') {
    throw new LookupError('invalid query');
  }
  if ((path !== '' || operation === 'read') && !collection.has(path)) {
    throw new LookupError('path not found in selected text');
  }
  const names = path === '' ? [...collection.keys()].sort() : [path];
  const size = limit ?? (mode === lookupDiscovery && operation !== 'list' ? 30 : maxLimit);
  if (operation === 'read') return paginate(lines(collection, names), offset, size, maxBytes);

  const regex = compilePattern(pattern);
  return limitTime(() => {
    const entries =
      operation === 'list' ? names.filter((name) => regex.test(name)) : lines(collection, names, regex);
    return paginate(entries, offset, size, maxBytes);
  });
}

/** Every line, or only the matching ones, with its one-based number. */
function* lines(collection: Collection, names: readonly string[], regex?: RegExp): Generator<string> {
  for (const name of names) {
    for (const [index, line] of (collection.get(name) ?? '').split(/\r?\n/).entries()) {
      let text = line;
      if (regex !== undefined) {
        const at = line.search(regex);
        if (at < 0) continue;
        // Short enough to remain one entry per match.
        if (line.length > maxEntry) text = excerpt(line, at - 400, at + 1500);
      }
      let start = 0;
      do {
        const end = boundary(text, start + maxEntry);
        yield `${name}:${index + 1}: ${text.slice(start, end)}`;
        start = end;
      } while (start < text.length);
    }
  }
}
