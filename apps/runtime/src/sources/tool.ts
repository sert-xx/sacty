import { lookup } from './lookup.js';
import type { Tool, ToolReply } from './protocol.js';
import {
  type Collection,
  lookupCandidates,
  LookupError,
  type LookupMode,
  lookupSources,
  parseQuery,
  type Query,
} from './query.js';

/** Offers no command, network or write access. */
export function lookupTool(collection: Collection, mode: LookupMode): Tool {
  return {
    name: 'lookup',
    definition: define(mode),
    call: (args) => {
      const query = parseQuery(args);
      return query && find(collection, query, mode);
    },
  };
}

function find(collection: Collection, query: Query, mode: LookupMode): ToolReply {
  try {
    return { text: lookup(collection, query, mode), isError: false };
  } catch (error) {
    return { text: error instanceof LookupError ? error.message : 'lookup failed', isError: true };
  }
}

function define(mode: LookupMode): object {
  const basic =
    'Look up approved source text. list filters file names by regular expression, search finds matching lines (optionally in one path), read shows lines at the exact path. Start a pattern with (?i) to ignore case. offset skips that many results or lines. Omit pattern to match all.';
  const related =
    'Prioritize likely examples, callers or tests with related: 1-16 space-separated literal terms in pattern, case insensitive. Combine UI words and identifiers. Ranks by term rarity and name or call matches, not proof. Returns up to two lines per file. offset skips files. Default: 8 files per page.';
  let description = basic;
  let operations = ['list', 'search', 'read'];
  if (mode === lookupCandidates) {
    description = `Stage-start snapshot only. Check current files before acting. ${related}`;
    operations = ['related'];
  } else if (mode !== lookupSources) {
    description = `${related} Narrow read and search with limit (default 30 entries). ${basic}`;
    operations.push('related');
  }
  const limit = {
    type: 'integer',
    minimum: 1,
    description: 'Requested page size. Large replies continue at the returned offset.',
  };
  return {
    description,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        operation: { type: 'string', enum: operations },
        path: { type: 'string' },
        pattern: { type: 'string' },
        offset: { type: 'integer', minimum: 0 },
        ...(mode === lookupSources ? {} : { limit }),
      },
      required: ['operation'],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  };
}
