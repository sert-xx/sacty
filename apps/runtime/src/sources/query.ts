/** Commands of the runtime. Each one offers a different set of operations. */
export const lookupSources = 'sources';
export const lookupDiscovery = 'discovery';
export const lookupCandidates = 'candidates';

export type LookupMode = typeof lookupSources | typeof lookupDiscovery | typeof lookupCandidates;

export function isLookup(command: string): command is LookupMode {
  return command === lookupSources || command === lookupDiscovery || command === lookupCandidates;
}

/** The frozen text of one stage by its name. A name is never opened as a path. */
export type Collection = ReadonlyMap<string, string>;

export interface Query {
  operation: string;
  path: string;
  pattern: string;
  offset: number;
  limit?: number | undefined;
}

/** The message is shown to the agent, so that it can correct its request. */
export class LookupError extends Error {}

/** Returns undefined for any unknown field or wrong type. Null counts as absent. */
export function parseQuery(value: unknown): Query | undefined {
  if (!isRecord(value)) return undefined;
  const { operation, path, pattern, offset, limit, ...rest } = value;
  const query = {
    operation,
    path: path ?? '',
    pattern: pattern ?? '',
    offset: offset ?? 0,
    limit: limit ?? undefined,
  };
  return Object.keys(rest).length === 0 && isQuery(query) ? query : undefined;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isQuery(value: { [Field in keyof Query]: unknown }): value is Query {
  return (
    typeof value.operation === 'string' &&
    typeof value.path === 'string' &&
    typeof value.pattern === 'string' &&
    Number.isSafeInteger(value.offset) &&
    (value.limit === undefined || Number.isSafeInteger(value.limit))
  );
}
