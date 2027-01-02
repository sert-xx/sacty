import { specialties, dispositions, riskLevels } from '@sacty/contracts/reviews';
import type { InstructionMode, Request } from '@sacty/contracts/job';
import { counterexample } from '@sacty/contracts/policy';

import { reportsUnmet } from './unmet.js';

interface ObjectSchema {
  type: 'object';
  additionalProperties: false;
  required: string[];
  properties: Record<string, Schema>;
}

type Schema =
  | { type: 'string'; enum?: readonly string[] }
  | { type: 'integer' | 'boolean' | 'null' }
  | { type: 'array'; items: Schema }
  | ObjectSchema
  | { anyOf: Schema[] };

const text: Schema = { type: 'string' };
const integer: Schema = { type: 'integer' };
const boolean: Schema = { type: 'boolean' };
const texts = list(text);

function oneOf(...values: string[]): Schema {
  return { type: 'string', enum: values };
}

function list(items: Schema): Schema {
  return { type: 'array', items };
}

// Every field is required. The providers do not support omitted fields.
function object(properties: Record<string, Schema>): ObjectSchema {
  return { type: 'object', additionalProperties: false, required: Object.keys(properties), properties };
}

function optional(schema: Schema): Schema {
  return { anyOf: [{ type: 'null' }, schema] };
}

const brief = object({
  goal: text,
  criteria: texts,
  approach: texts,
  excludes: texts,
  parallel: boolean,
  question: text,
});

const opinion = object({
  verdict: oneOf('pass', 'change', 'unsure'),
  summary: text,
  findings: list(
    object({
      severity: oneOf('must', 'note'),
      criterion: integer,
      file: text,
      line: integer,
      detail: text,
      evidence: text,
    }),
  ),
});

const observation = object({
  summary: text,
  signals: list(object({ file: text, line: integer, fact: text, impact: text, uncertainty: text })),
});

const page = object({
  title: text,
  intro: text,
  sections: list(object({ heading: text, paragraphs: texts })),
});

const epic = object({
  title: text,
  audience: text,
  problem: text,
  outcome: text,
  measure: text,
  acceptance: texts,
  excludes: texts,
});

const consultation = {
  reason: text,
  evidence: list(object({ criterion: integer, source: text, line: integer, quote: text, fact: text })),
  assumptions: texts,
  unknowns: texts,
};

const unmet = list(object({ feature: text, reason: text, done: text, remaining: text }));

/** Only an open request can choose the deliverable or ask for the inspection report. */
function deliverable(mode: InstructionMode | undefined): ObjectSchema {
  switch (mode) {
    case 'research':
      return object({ ...consultation, answer: text });
    case 'epic':
      return object({ ...consultation, epic });
    case 'research-epic':
      return object({ ...consultation, answer: text, epic });
    case 'page':
      return object({ ...consultation, page });
    case 'plan':
      return object({ ...consultation, proposal: brief });
    default:
      return object({
        ...consultation,
        use_inspection: oneOf('', 'research', 'epic', 'research-epic', 'plan'),
        inspect: boolean,
        answer: text,
        page: optional(page),
        epic: optional(epic),
        proposal: optional(brief),
      });
  }
}

function judgment({ input }: Request): ObjectSchema {
  const uses = Object.hasOwn(input.reports ?? {}, 'earlier')
    ? ['fix', 'keep', 'dismiss', 'ask']
    : ['fix', 'dismiss', 'ask'];
  const bases = input.repair_bases ?? [];
  return object({
    verdict: oneOf('pass', 'change', 'unsure', 'needs_check'),
    action: text,
    corrections: list(
      object({
        refs: texts,
        basis: oneOf('explicit', 'necessary', 'regression'),
        source: text,
        example: text,
        expected: text,
      }),
    ),
    responses: list(object({ ref: text, use: oneOf(...uses), reason: text })),
    ...(bases.length > 0 ? { repair_from: oneOf(...bases), reconsider: text, watch: texts } : {}),
  });
}

/**
 * The place comes first, because the needed tools depend on it. The offered
 * paths are names from the project, so they stay with the data.
 */
function choice({ input }: Request): ObjectSchema {
  const answer = { name: text, reason: text, missing: texts };
  return object(input.places === undefined ? answer : { places: texts, ...answer });
}

const analysis = object({
  summary: text,
  perspectives: list(object({ name: oneOf(...specialties), reason: text })),
  observations: list(object({ path: text, line: integer, quote: text, fact: text, impact: text })),
  decisions: list(object({ id: text, state: oneOf(...dispositions), why: text, evidence_id: text })),
  risk: object({ level: oneOf(...riskLevels), impact: text, evidence: text, gaps: texts, check: text }),
});

function schemaFor(request: Request): ObjectSchema {
  switch (request.stage) {
    case 'choose':
      return choice(request);
    case 'respond':
      if (request.input.inspect_pull) return analysis;
      if (request.input.mode === 'ask' && request.input.services?.some((s) => s.write)) {
        return object({
          ...deliverable(request.input.mode).properties,
          actions: list(
            object({
              service: text,
              action: oneOf('create_child', 'append_page', 'replace_text', 'comment'),
              target: text,
              instruction: text,
              title: text,
              before: text,
              text,
            }),
          ),
        });
      }
      return deliverable(request.input.mode);
    case 'plan':
      return brief;
    case 'replan':
      return object({ reason: text, groups: list(texts) });
    case 'implement':
      return object({ summary: text, dependency: text, question: text });
    case 'observe':
      return request.input.lens === counterexample ? object({ summary: text, probe_input: text }) : observation;
    case 'decide':
      return judgment(request);
    case 'review':
      return opinion;
    case 'verify':
      throw new Error('検証の工程にはAIの返答がありません');
  }
}

/**
 * The JSON schema of the reply. It only constrains the wire format. The limits
 * and the approved conditions are checked after the reply has been parsed.
 */
export function requestSchema(request: Request): string {
  const schema = schemaFor(request);
  return JSON.stringify(reportsUnmet(request) ? object({ ...schema.properties, unmet }) : schema);
}
