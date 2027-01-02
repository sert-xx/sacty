import { maxChecks, namePattern } from '@sacty/contracts/config';
import { apiMethods, validateServices } from '../services.js';
import type { Material, ProviderName } from '@sacty/contracts/config';
import type {
  CheckEnvironment,
  Instructions,
  Option,
  PlaceNote,
  Request,
  ToolNeed,
  WorkPlace,
} from '@sacty/contracts/job';
import {
  maxNoteLength,
  maxPlaceNotes,
  maxPlaces,
  maxPullCommentLength,
  maxPullComments,
  RepairBase,
} from '@sacty/contracts/job';
import type { Stage } from '@sacty/contracts/policy';
import { ControllerReport, counterexample } from '@sacty/contracts/policy';

import {
  amendmentTarget,
  applyAmendments,
  canonicalObject,
  questionMode,
  readyForDecision,
  short,
  validateBrief,
  validateCriteria,
  validLens,
  validOrder,
} from '../policy.js';
import { codePoints } from '../policy/text.js';
import { comparisonCommand, validateChecks, validCheck } from './commands.js';
import { validateAgent, validateCredential } from './credential.js';
import {
  byteLength,
  checkDelta,
  checkFiles,
  inSources,
  maxChanges,
  maxFile,
  maxPatch,
  safePath,
  safeSource,
  validateSourcePaths,
} from './files.js';
import { validCommit, validDigest } from './source.js';
import { validId } from './spec.js';
import { isRequest } from './wire.js';

export function supportsDiscovery(stage: Stage): boolean {
  return stage === 'respond' || stage === 'plan' || stage === 'implement';
}

/**
 * Whether a worker is told where the checks of a change run. It has to be able
 * to propose a change or to decide on one, because only then can it ask a person.
 */
export function supportsEnvironment(stage: Stage, mode?: Instructions['mode']): boolean {
  if (stage === 'respond') return mode === 'ask' || mode === 'plan';
  return stage === 'plan' || stage === 'decide';
}

/**
 * Checks a request before anything runs. Each stage only accepts the inputs it
 * is meant to see, so an observer never receives the opinion of another worker,
 * and a verification receives neither a credential nor any opinion.
 */
export function validateRequest(value: unknown): asserts value is Request {
  if (!isRequest(value)) throw new Error('ワーカー要求の形式が不正です');
  if (!validId(value.id) || value.timeout_seconds < 1 || value.timeout_seconds > 7200) {
    throw new Error('ワーカー要求が不正です');
  }
  checkComparison(value);
  checkOptions(value);
  checkBase(value);
  checkAudience(value);
  checkPullReview(value);
  if (value.stage === 'verify') {
    checkVerification(value);
    return;
  }
  checkConsultation(value);
  checkWorker(value);
  if (value.stage === 'choose') {
    checkChoice(value);
    return;
  }
  if (byteLength(value.input.patch ?? '') > maxPatch) throw new Error('候補の差分が上限を超えています');
  checkAgreement(value);
  if (value.stage === 'review' || value.stage === 'observe' || value.stage === 'decide') checkReview(value);
}

/** Everything that belongs to the measured comparison of an operation. */
function checkComparison(request: Request): void {
  const { stage, input, checks = [], probe_input: probe = '' } = request;
  const { repair_bases: bases = [], comparison = '', probe_guide: guide = '' } = input;
  if (bases.length > 0 || input.repeated_sample === true) {
    if (stage !== 'decide' || comparison === '' || bases.length === 0) {
      throw new Error('比較のない工程で修正起点は選べません');
    }
    const known = Object.values(RepairBase);
    if (bases.length > known.length || bases.some((base, i) => base !== known[i])) {
      throw new Error('修正起点が不正です');
    }
  }
  if (input.mode === 'measure' || probe !== '') {
    const [command = []] = checks;
    const single = checks.length === 1 && comparisonCommand(command);
    const plain = request.progress !== true && request.collect_failures !== true;
    const measuring = stage === 'verify' && input.mode === 'measure' && single && plain;
    if (!measuring || probe === '' || canonicalObject(probe) !== probe) {
      throw new Error('実測は登録済みの単一コマンドと一つの入力に限定します');
    }
  }
  if (input.lens === counterexample || guide !== '') {
    if (stage !== 'observe' || input.lens !== counterexample || !short(guide, 1600)) {
      throw new Error('反例探索には対象操作の説明が必要です');
    }
  }
  const measured = stage === 'decide' || stage === 'implement' || stage === 'replan';
  if (comparison !== '' && (!measured || byteLength(comparison) > maxFile)) {
    throw new Error('この工程に実測記録は渡せません');
  }
}

/** Switches and extra records that only some stages support. */
function checkOptions(request: Request): void {
  const { stage, input } = request;
  const { test_changes: tests = '', evidence = [], reports = {} } = input;
  if (request.discovery === true && !supportsDiscovery(stage)) {
    throw new Error('既存実装の候補を検索できるのは相談・計画・実装の工程だけです');
  }
  if (tests !== '' && ((stage !== 'decide' && stage !== 'implement') || byteLength(tests) > maxFile)) {
    throw new Error('テスト対象の比較記録が不正です');
  }
  const escalating = input.can_report_dependency === true;
  if (
    !validOrder(input.work_order, stage, input.part ?? 0) ||
    (escalating && (stage !== 'implement' || input.work_order !== undefined))
  ) {
    throw new Error('担当範囲または計画変更の理由が不正です');
  }
  if (request.progress === true || request.collect_failures === true) {
    if (stage !== 'verify' || input.mode !== undefined || (request.checks ?? []).length < 2) {
      throw new Error('進捗通知と失敗の一括収集は複数の検証でのみ利用できます');
    }
  }
  const carrying = request.carry_corrections === true;
  if (carrying && stage !== 'implement' && stage !== 'decide') {
    throw new Error('採用済みの問題の引き継ぎは実装と総合判断だけで指定できます');
  }
  if (!carrying && Object.hasOwn(reports, ControllerReport.earlier)) {
    throw new Error('引き継ぎが無効な依頼に以前の問題は渡せません');
  }
  if (input.code_only === true && (stage !== 'observe' || evidence.length > 0)) {
    throw new Error('検証記録から独立した観測だけを指定してください');
  }
  if (request.format !== undefined && stage !== 'implement') {
    throw new Error('整形を指定できるのは実装工程だけです');
  }
}

/** The files come either with the request or from a workspace that is already loaded. */
function checkBase({ files, workspace }: Request): void {
  checkFiles(files);
  if (workspace === undefined) return;
  const { digest, delta = {} } = workspace;
  if (!validDigest(digest) || Object.keys(files).length > 0 || Object.keys(delta).length > maxChanges) {
    throw new Error('実行環境の基準版を指定してください');
  }
  checkDelta(delta);
}

/** Inputs that would influence a worker that must judge on its own. */
function checkAudience({ stage, input }: Request): void {
  const { options = [], languages = [], needs = [], places = [] } = input;
  if (stage !== 'choose' && options.length + languages.length + needs.length + places.length > 0) {
    throw new Error('選択肢が不要な工程です');
  }
  const { environment, mode } = input;
  if (environment !== undefined) {
    if (!supportsEnvironment(stage, mode)) throw new Error('作業環境は提案と総合判断だけに渡せます');
    if (!validEnvironment(environment)) throw new Error('作業環境の名前か道具が不正です');
  }
  const { prior_decisions: prior = [], author_note: note = '' } = input;
  if (stage !== 'decide' && (input.reports !== undefined || note !== '' || prior.length > 0)) {
    throw new Error('ほかの担当の観測・実装者の申告・過去の採否は総合判断だけに渡せます');
  }
}

/**
 * Text from GitHub only reaches a worker that judges a verified version. It never
 * reaches an author, nor the observer whose answer becomes a measured operation.
 */
function checkPullReview({ stage, input }: Request): void {
  const { pull_review: review, code_only: independent = false, lens } = input;
  if (review === undefined) return;
  const judging = stage === 'observe' || stage === 'review' || stage === 'decide';
  if (!judging || independent || lens === counterexample) {
    throw new Error('プルリクエストの情報は、検証済みの版の観測・レビュー・総合判断だけに渡せます');
  }
  const { head, comments } = review;
  const valid = (comment: string): boolean =>
    comment.trim() !== '' && codePoints(comment) <= maxPullCommentLength;
  if (!validCommit(head) || comments.length > maxPullComments || !comments.every(valid)) {
    throw new Error('プルリクエストの対象の版かコメントが不正です');
  }
}

function checkVerification({ agent, credential, checks, usage_details: asking, input }: Request): void {
  const { mode } = input;
  const known = mode === undefined || mode === 'inspect' || mode === 'measure';
  if (credential !== undefined || agent.provider !== '' || !known || asking !== undefined) {
    throw new Error('検証にはコマンドだけを指定してください');
  }
  validateChecks(checks);
}

function checkConsultation({ stage, files, input }: Request): void {
  if (input.services) {
    if (stage !== 'respond' || input.inspect_pull) throw new Error('この工程では外部サービスを利用できません');
    validateServices(input.services, input.mode === 'ask');
  }
  if (
    input.previous_service_calls &&
    (!input.services ||
      input.services.some((s) => s.write) ||
      input.previous_service_calls.some(
        (call) =>
          call.method === 'GET' ||
          !apiMethods.some((method) => method === call.method) ||
          !input.services?.some((s) => s.name === call.name) ||
          call.status < 100 ||
          call.status > 599,
      ))
  )
    throw new Error('前回のサービス利用記録は同じ接続を参照するときだけ使えます');
  const { mode, notes_only: notes = false } = input;
  if (input.target_pending && (!notes || (mode !== 'ask' && mode !== 'plan')))
    throw new Error('対象の選択待ちはコードのない相談だけに指定できます');
  if (stage !== 'respond') {
    if (mode !== undefined || notes || input.inspect_pull !== undefined) throw new Error('相談専用の入力です');
    return;
  }
  validateSourcePaths(input.source_paths);
  const names = Object.keys(files);
  if (!names.every((name) => inSources(name, input.source_paths))) {
    throw new Error('相談の資料が指定された範囲を超えています');
  }
  const { amendments = [], evidence = [], patch = '', allowed_paths: allowed = [] } = input;
  if (input.inspect_pull && (mode !== 'ask' || !input.inspect_pull.context.trim()))
    throw new Error('PRの調査入力が不正です');
  const consulting = mode !== undefined && (questionMode(mode) || mode === 'plan');
  const changing =
    amendments.length > 0 ||
    input.approved_brief !== undefined ||
    (patch !== '' && !input.inspect_pull) ||
    evidence.length > 0;
  if (!consulting || changing || (notes && (names.length > 0 || allowed.length > 0))) {
    throw new Error('相談の対象が不正です');
  }
}

/** The connection and the rules of every stage that starts a model. */
function checkWorker({ agent, credential, checks = [], context }: Request): void {
  if (checks.length > 0 || credential === undefined || agent.provider === '') {
    throw new Error('AI 工程の設定が不正です');
  }
  validateAgent(agent);
  validateCredential(credential, agent.provider);
  // The names become file names inside the worker.
  for (const name of Object.keys(context.knowledge ?? {})) {
    if (!namePattern.test(name) || !safePath(`knowledge/${name}.md`)) throw new Error('知識の名前が不正です');
  }
  if (!Object.keys(context.skills).every((name) => namePattern.test(name))) {
    throw new Error('スキル名が不正です');
  }
  checkPacked(context);
  checkDenials(context, agent.provider);
}

/**
 * The instructions of a packed skill are only in the pack, those of any other
 * skill only in the request. If a relay dropped either sign of the pack, a
 * worker would find an empty skill and go on without its instructions.
 */
function checkPacked({ pack, skills, knowledge = {} }: Material): void {
  const entries = Object.values(skills);
  const consistent =
    pack === undefined
      ? entries.every(({ packed, text }) => packed === undefined && text.trim() !== '')
      : validDigest(pack) &&
        entries.length > 0 &&
        entries.every(({ packed, text }) => packed === true && text === '');
  if (!consistent || Object.values(knowledge).some(({ packed }) => packed === true)) {
    throw new Error('スキルの本文とファイル一式の指定が一致しません');
  }
}

/**
 * The last guard before a start. A person should have been told much earlier.
 * It cannot confirm that the worker applies the other denials.
 */
function checkDenials({ denials = [] }: Material, provider: ProviderName): void {
  for (const denial of denials) {
    if ('unenforceable' in denial) {
      if (denial.provider !== provider) continue;
      throw new Error('この CLI では規約の禁止を再現できないため、作業を開始できません');
    }
    const subject = 'rule' in denial ? denial.rule : (denial.command[0] ?? '');
    if (subject.trim() === '') throw new Error('規約の禁止に対象がありません');
  }
}

function checkChoice({ files, workspace, context, input }: Request): void {
  if (context.pack !== undefined) throw new Error('作業環境の選択にスキルのファイルは渡せません');
  const { options = [], needs = [], references = [], patch = '' } = input;
  const sources = Object.keys(files).length + Object.keys(workspace?.delta ?? {}).length + references.length;
  if (
    options.length < 2 ||
    options.length > 32 ||
    sources > 0 ||
    patch !== '' ||
    input.approved_brief !== undefined ||
    !short(input.title, 180)
  ) {
    throw new Error('作業環境の選択には依頼と候補だけを指定してください');
  }
  for (const option of options) checkOption(option);
  if (!needs.every(validNeed)) throw new Error('作業に必要な道具の記録が不正です');
  if (input.places !== undefined) checkPlaces(input.places);
}

/** A single place leaves nothing to decide, and two of the same name could not be told apart. */
function checkPlaces(places: readonly WorkPlace[]): void {
  const paths = new Set(places.map(({ path }) => path));
  const valid = ({ path, needs = [], notes }: WorkPlace): boolean =>
    (path === '.' || safeSource(path)) && needs.every(validNeed) && (notes === undefined || validNotes(notes));
  if (places.length < 2 || places.length > maxPlaces || paths.size < places.length || !places.every(valid)) {
    throw new Error('変更できる場所の記録が不正です');
  }
  for (const { definitions } of places) validateSourcePaths(definitions);
}

/** A few short lines, so that no document can reach the choice in their place. */
function validNotes(notes: readonly PlaceNote[]): boolean {
  const valid = ({ text, source }: PlaceNote): boolean => short(text, maxNoteLength) && safeSource(source);
  return notes.length > 0 && notes.length <= maxPlaceNotes && notes.every(valid);
}

function checkOption({ name, context, purpose = '', confirmed_files: confirmed, tools }: Option): void {
  if (!namePattern.test(name) || !namePattern.test(context) || (purpose !== '' && !short(purpose, 300))) {
    throw new Error('作業環境の候補が不正です');
  }
  if (!validTools(tools)) throw new Error('作業環境の候補の道具が不正です');
  validateSourcePaths(confirmed);
}

function validEnvironment({ name, tools }: CheckEnvironment): boolean {
  return namePattern.test(name) && validTools(tools);
}

/** An empty version is a statement of its own: installed, but not known. */
function validTools(tools: Readonly<Record<string, string>> = {}): boolean {
  return Object.entries(tools).every(
    ([tool, version]) => namePattern.test(tool) && (version === '' || short(version, 100)),
  );
}

function validNeed({ tool, version, source }: ToolNeed): boolean {
  return short(tool, 100) && (version === undefined || short(version, 100)) && short(source, 1024);
}

function sameTexts(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((text, i) => text === b[i]);
}

/** Returns the criteria that applied before any amendment. */
function originalCriteria({ stage, input }: Request): string[] {
  const { criteria, amendments = [], original_criteria: original = [] } = input;
  if (amendments.length === 0) {
    if (original.length > 0) throw new Error('訂正されていない条件が二重に指定されています');
    // Before a plan is approved, the criteria can still be incomplete.
    if (stage !== 'plan' && (stage !== 'respond' || criteria.length > 0)) validateCriteria(criteria);
    return criteria;
  }
  if (stage === 'plan' || stage === 'review' || !sameTexts(applyAmendments(amendments, original), criteria)) {
    throw new Error('訂正履歴と現在の条件が一致しません');
  }
  return original;
}

/** The criteria, their amendments and the approved brief must describe one agreement. */
function checkAgreement(request: Request): void {
  const { stage, input } = request;
  const original = originalCriteria(request);
  const { approved_brief: brief, part = 0 } = input;
  if (brief !== undefined) {
    if (stage === 'plan' || !sameTexts(brief.criteria, original)) {
      throw new Error('承認した提案と依頼の条件が一致しません');
    }
    validateBrief(brief);
  }
  if (input.can_split === true && stage !== 'plan' && stage !== 'respond') {
    throw new Error('分担の提案は計画時だけ行えます');
  }
  // With a work order, the part was already checked against its schedule.
  if (part === 0 || input.work_order !== undefined) return;
  const parts = stage === 'implement' && brief?.parallel === true ? brief.approach.length : 0;
  if (part < 1 || part > parts) throw new Error('承認した提案と担当範囲が一致しません');
}

function checkReview({ stage, input }: Request): void {
  validateSourcePaths(input.source_paths);
  const { lens = '', patch = '', candidate_digest: digest = '' } = input;
  if (stage !== 'review' && !validDigest(digest)) throw new Error('観測対象の版が不正です');
  if (stage === 'decide') {
    const ready = readyForDecision(input.reports, amendmentTarget(input.amendments, digest));
    if (lens !== '' || patch.trim() === '' || !ready) {
      throw new Error('総合判断には同じ候補の差分と全観点の報告が必要です');
    }
  } else if (patch.trim() === '' || (!validLens(lens) && lens !== counterexample)) {
    throw new Error('レビューには差分と有効な観点が 1 つ必要です');
  }
  checkEvidence(input);
}

function checkEvidence({ evidence = [], code_only: independent = false }: Instructions): void {
  if ((evidence.length === 0 && !independent) || evidence.length > maxChecks) {
    throw new Error('レビューには成功した検証の記録が必要です');
  }
  if (!evidence.every((check) => check.exit === 0 && validCheck(check))) {
    throw new Error('成功を確認できない検証記録があります');
  }
}
