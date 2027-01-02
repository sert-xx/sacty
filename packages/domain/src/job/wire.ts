import { isServiceReceipt, isServiceInstruction } from '../services.js';
import {
  specialties,
  dispositions,
  riskLevels,
  type ReviewAnalysis,
  type ReviewAssignment,
  type ChangeRisk,
  type Perspective,
  type CandidateFinding,
} from '@sacty/contracts/reviews';
import type {
  Agent,
  ClaudeDenial,
  CodexDenial,
  Denial,
  EnvironmentRule,
  Material,
  References,
  Rule,
  Skill,
  UnavailableFeature,
  UnenforceableDenial,
} from '@sacty/contracts/config';
import type {
  Answer,
  Check,
  CheckEnvironment,
  Choice,
  Credential,
  Entry,
  Formatting,
  Instructions,
  Manifest,
  NoAgent,
  Option,
  PlaceNote,
  Problem,
  PullReviewInput,
  Reference,
  Request,
  Result,
  Sample,
  Source,
  Spec,
  Status,
  TestSelection,
  ToolNeed,
  Unmet,
  Usage,
  WorkPlace,
  Workspace,
} from '@sacty/contracts/job';
import {
  InstructionMode,
  ObservedReason,
  Phase,
  RepairBase,
  SampleStatus,
  version,
} from '@sacty/contracts/job';
import type {
  Amendment,
  Brief,
  Citation,
  Correction,
  DecisionRecord,
  Deliverable,
  Epic,
  Finding,
  Judgment,
  Observation,
  Opinion,
  Order,
  Page,
  Report,
  Response,
  Schedule,
  Section,
  Signal,
} from '@sacty/contracts/policy';
import {
  ControllerReport,
  CorrectionBasis,
  Lens,
  ResponseUse,
  Severity,
  Stage,
  Verdict,
} from '@sacty/contracts/policy';
import type { ModelUsage, TokenCounts, UsageDetails } from '@sacty/contracts/usage';
import { UsageStatus } from '@sacty/contracts/usage';
import type { File } from '@sacty/contracts/worktree';

import { dictionary, flag, integer, list } from '../policy/shape.js';
import { amount, exact, nullable, oneOf, text } from './shape.js';

// These guards only cover fields and types. The rules about the content need
// the stage or the request, and belong to the validation of each contract.

const texts = list(text);
const stage = oneOf(...Object.values(Stage));
const verdict = oneOf(...Object.values(Verdict));

const file = exact<File>({ data: text }, { executable: flag });
const files = dictionary(file);
const delta = dictionary(nullable(file));

const brief = exact<Brief>(
  { goal: text, criteria: texts, approach: texts, excludes: texts, question: text },
  { parallel: flag },
);
const amendment = exact<Amendment>({ revision: integer, number: integer, after: text }, { before: text });
const finding = exact<Finding>(
  {
    severity: oneOf(...Object.values(Severity)),
    criterion: integer,
    file: text,
    line: integer,
    detail: text,
    evidence: text,
  },
  {},
);
const opinion = exact<Opinion>({ verdict, summary: text, findings: list(finding) }, {});
const signal = exact<Signal>({ file: text, line: integer, fact: text, impact: text, uncertainty: text }, {});
const observation = exact<Observation>({ summary: text, signals: list(signal) }, { probe_input: text });
const report = exact<Report>(
  {
    lens: oneOf(...Object.values(Lens), ...Object.values(ControllerReport)),
    digest: text,
    summary: text,
    signals: dictionary(signal),
  },
  {},
);
const reports = dictionary(report);
const response = exact<Response>({ ref: text, use: oneOf(...Object.values(ResponseUse)), reason: text }, {});
const correction = exact<Correction>(
  {
    refs: texts,
    basis: oneOf(...Object.values(CorrectionBasis)),
    source: text,
    example: text,
    expected: text,
  },
  {},
);
const repairBase = oneOf(...Object.values(RepairBase));
const judgment = exact<Judgment>(
  { verdict, action: text, responses: list(response) },
  { repair_from: repairBase, reconsider: text, watch: texts, corrections: list(correction) },
);
const decisionRecord = exact<DecisionRecord>(
  { id: text, candidate_id: text, digest: text, inputs: text, reports, judgment },
  { revision: integer, conditions_revision: integer },
);
const schedule = exact<Schedule>({ reason: text, groups: list(texts) }, {});
const order = exact<Order>({ trigger: text }, { completed: text, schedule, group: integer });
const citation = exact<Citation>(
  { source: text, quote: text, fact: text },
  { criterion: integer, line: integer },
);
const epic = exact<Epic>(
  {
    title: text,
    audience: text,
    problem: text,
    outcome: text,
    measure: text,
    acceptance: texts,
    excludes: texts,
  },
  {},
);
const section = exact<Section>({ heading: text, paragraphs: texts }, {});
const page = exact<Page>({ title: text, intro: text, sections: list(section) }, {});
const deliverable = exact<Deliverable>(
  { reason: text, answer: text, evidence: list(citation), assumptions: texts, unknowns: texts },
  {
    use_inspection: oneOf('plan', 'research', 'epic', 'research-epic'),
    inspect: flag,
    epic,
    proposal: brief,
    page,
  },
);

export const isAgent = exact<Agent>(
  { provider: oneOf('claude', 'codex') },
  { model: text, reasoning_effort: oneOf('low', 'medium', 'high', 'xhigh', 'max'), max_turns: integer },
);

const isNoAgent = exact<NoAgent>({ provider: oneOf('') }, {});
const isAgentOrNone = (value: unknown): value is Agent | NoAgent => isNoAgent(value) || isAgent(value);

const rule = exact<Rule>({ source: text, text }, { name: text, locked: flag });
const skill = exact<Skill>({ source: text, text, locked: flag }, { description: text, packed: oneOf(true) });
const environmentRule = exact<EnvironmentRule>(
  {},
  { description: text, requires: texts, recipe: oneOf('prebuilt') },
);
const references = exact<References>({}, { mcp: texts, services: texts, environments: texts });
const denials = [
  exact<ClaudeDenial>({ provider: oneOf('claude'), source: text, rule: text }, {}),
  exact<CodexDenial>({ provider: oneOf('codex'), source: text, command: texts }, {}),
  exact<UnenforceableDenial>({ provider: oneOf('claude', 'codex'), source: text, unenforceable: text }, {}),
];
const denial = (value: unknown): value is Denial => denials.some((accepts) => accepts(value));
const unavailable = exact<UnavailableFeature>(
  { kind: oneOf('mcp', 'platform', 'image'), source: text },
  { name: text },
);
const material = exact<Material>(
  { rules: list(rule), skills: dictionary(skill) },
  {
    profiles: dictionary(environmentRule),
    knowledge: dictionary(skill),
    references,
    pack: text,
    denials: list(denial),
    unavailable: list(unavailable),
  },
);

export const isCredential = exact<Credential>(
  { mode: oneOf('subscription', 'api-key', 'bedrock', 'openai-compatible', 'runtime'), value: text },
  { base_url: text, region: text, endpoint: text, mantle_path: text },
);

const testSelection = exact<TestSelection>({ count: integer }, { skipped: integer, files: texts });
const check = exact<Check>(
  { command: texts, exit: integer, output: text, truncated: flag, duration_ms: integer },
  { test_selection: testSelection },
);
const answer = exact<Answer>({ question: text, answer: text }, { revision: integer });
const option = exact<Option>(
  { name: text, context: text },
  { purpose: text, confirmed_files: texts, tools: dictionary(text) },
);
const checkEnvironment = exact<CheckEnvironment>({ name: text }, { tools: dictionary(text) });
const toolNeed = exact<ToolNeed>({ tool: text, source: text }, { version: text });
const placeNote = exact<PlaceNote>({ text, source: text }, {});
const workPlace = exact<WorkPlace>(
  { path: text },
  { needs: list(toolNeed), definitions: texts, notes: list(placeNote) },
);
const reference = exact<Reference>({ ref: text, text }, { withheld: flag, ancestor: flag });
const pullReview = exact<PullReviewInput>(
  { head: text, ci: oneOf('none', 'pending', 'success', 'failure', 'unknown'), comments: texts },
  {},
);

const assignment = exact<ReviewAssignment>(
  { pass: oneOf('overview', 'specialist', 'decision'), context: text },
  {},
);
const risk = exact<ChangeRisk>(
  { level: oneOf(...riskLevels), impact: text, evidence: text, gaps: texts, check: text },
  {},
);
const analysis = exact<ReviewAnalysis>(
  {
    summary: text,
    perspectives: list(exact<Perspective>({ name: oneOf(...specialties), reason: text }, {})),
    observations: list(
      exact<CandidateFinding>({ path: text, line: integer, quote: text, fact: text, impact: text }, {}),
    ),
    decisions: list(
      exact<ReviewAnalysis['decisions'][number]>(
        { id: text, state: oneOf(...dispositions), why: text },
        { evidence_id: text },
      ),
    ),
    risk,
  },
  {},
);
const instructions = exact<Instructions>(
  { title: text, request: text, criteria: texts },
  {
    repair_bases: list(repairBase),
    repeated_sample: flag,
    probe_guide: text,
    comparison: text,
    options: list(option),
    languages: texts,
    needs: list(toolNeed),
    places: list(workPlace),
    environment: checkEnvironment,
    mode: oneOf(...Object.values(InstructionMode)),
    services: list(isServiceInstruction),
    previous_service_calls: list(isServiceReceipt),
    inspect_pull: assignment,
    notes_only: flag,
    target_pending: flag,
    references: list(reference),
    original_criteria: texts,
    amendments: list(amendment),
    approved_brief: brief,
    previous_proposal: brief,
    answers: dictionary(answer),
    human_direction: text,
    repair: text,
    allowed_paths: texts,
    source_paths: texts,
    max_files: integer,
    max_lines: integer,
    patch: text,
    evidence: list(check),
    test_changes: text,
    code_only: flag,
    pull_review: pullReview,
    lens: text,
    candidate_digest: text,
    reports,
    author_note: text,
    prior_decisions: list(decisionRecord),
    size_notice: text,
    can_split: flag,
    part: integer,
    work_order: order,
    can_report_dependency: flag,
  },
);
const workspace = exact<Workspace>({ digest: text }, { delta });

export const isRequest = exact<Request>(
  {
    version: oneOf(version),
    id: text,
    stage,
    timeout_seconds: integer,
    files,
    context: material,
    agent: isAgentOrNone,
    input: instructions,
  },
  {
    probe_input: text,
    discovery: flag,
    collect_failures: flag,
    progress: flag,
    format: oneOf('biome'),
    workspace,
    credential: isCredential,
    checks: list(texts),
    carry_corrections: flag,
    usage_details: oneOf(true),
  },
);

const tokenCounts = exact<TokenCounts>(
  {},
  {
    input: integer,
    cache_read: integer,
    cache_write_short: integer,
    cache_write_long: integer,
    output: integer,
  },
);
const modelUsage = exact<ModelUsage>(
  { tokens: tokenCounts },
  { model: text, cache_write: integer, reasoning: integer, single_request: oneOf(true) },
);
const usageDetails = exact<UsageDetails>(
  { status: oneOf(...Object.values(UsageStatus)) },
  { models: list(modelUsage), reported_usd: amount },
);
const usage = exact<Usage>(
  { input_tokens: integer, output_tokens: integer },
  { reported_usd: amount, details: usageDetails },
);
const sample = exact<Sample>({ key: text, status: oneOf(...Object.values(SampleStatus)) }, { value: text });
const formatting = exact<Formatting>({ before: text, after: text, count: integer }, {});
const choice = exact<Choice>({ name: text, reason: text }, { missing: texts, places: texts });
const problem = exact<Problem>({ code: text, message: text }, {});
const unmet = exact<Unmet>({ feature: text, reason: text, done: text, remaining: text }, {});

export const isResult = exact<Result>(
  { usage },
  {
    unmet: list(unmet),
    sample,
    schedule,
    dependency: text,
    question: text,
    formatting,
    choice,
    analysis,
    service_calls: list(isServiceReceipt),
    response: deliverable,
    originals: files,
    problem,
    brief,
    summary: text,
    changes: delta,
    checks: list(check),
    opinion,
    observation,
    judgment,
  },
);

export const isSpec = exact<Spec>(
  { id: text, image: text, stage, ttl_seconds: integer },
  { instance: text, runtime: text, remote: flag },
);

export const isStatus = exact<Status>(
  { id: text, phase: oneOf(...Object.values(Phase)) },
  {
    observed_reason: oneOf(...Object.values(ObservedReason)),
    passed_checks: integer,
    instance: text,
    result: isResult,
  },
);

const companion = exact<import('@sacty/contracts/job').Companion>(
  { folder: text, github: text, commit: text },
  { paths: texts },
);
const together = exact<import('@sacty/contracts/job').Together>({ root: text, others: list(companion) }, {});
export const isSource = exact<Source>(
  { commit: text, files: nullable(files) },
  { github: text, paths: texts, pack: files, together },
);

const entry = exact<Entry>({ digest: text, lines: integer, bytes: integer }, {});

export const isManifest = exact<Manifest>(
  { commit: text, entries: dictionary(entry) },
  { reserved_dirs: dictionary(oneOf(true)), excluded: integer, pack: dictionary(entry) },
);
