import type { ProjectFault, TargetDefinition } from '@sacty/contracts/project';
import type { CatalogProject, ProjectPreview, RegisteredProject } from '@sacty/contracts/task';

import { row, shortDigest } from '../extra/output.js';
import { table } from '../table.js';
import { draftLines } from './drafts.js';
import { type GuidanceSummary, overviewLines, summarize } from './guidance.js';
import { brief, localTime } from './labels.js';

/** Where the changes of a project of the settings become drafts by themselves. Empty if they do not. */
export type Drafting = Partial<Pick<CatalogProject, 'github' | 'pr_first'>>;

/** A project in the list. Neither Git nor a login is needed to show it. */
export interface ProjectRow extends RegisteredProject, Drafting {
  name: string;
  /** Whether Git defines it. The settings of the operator define the others. */
  registered: boolean;
}

/** Everything about a project but the text of its guidance. */
export type PreviewSummary = Omit<ProjectPreview, 'context'> & { context?: GuidanceSummary };

interface Target {
  name: string;
  definition?: TargetDefinition;
  fault?: ProjectFault;
  /** Why only a question can use it. */
  limit?: ProjectFault;
  /** What a request can name with -environment, preferred ones first. */
  environments?: string[];
  /** Whether the service reads a copy on its side instead of the repository itself. */
  local: boolean;
}

export function listLines(projects: readonly ProjectRow[]): string[] {
  if (projects.length === 0) {
    return [
      'プロジェクトはまだありません。管理者が ~/.sacty/config.yaml の projects に、名前と Git の URL を登録してください。',
    ];
  }
  const lines = table(projects.map((project) => [project.name, describeProject(project)]));
  const usable = projects.filter(({ fault }) => fault === undefined);
  const broken = projects.length - usable.length;
  if (broken > 0) lines.push(`使えない登録が ${broken} 件あります。ほかのプロジェクトには影響しません。`);
  if (usable.some(({ registered }) => registered)) {
    lines.push(row('内容の確認', 'projects 名前', 'ドラフト PR を自動で作る作業対象も表示'));
  }
  return lines;
}

/** What a request has to know before it is made. The text of the guidance has its own option. */
export function previewLines(name: string, preview: ProjectPreview): string[] {
  const { commit, context, context_fault: fault, definition, url, warnings = [] } = preview;
  const targets = listTargets(preview);
  const shortened = targets.some(shortensPaths);
  const { format } = definition.context;
  const guidance =
    context === undefined
      ? [row('規約', format, '使えません', fault?.message ?? '')]
      : [
          row('規約', format, `${context.versions.length} 層（番号の順に重ねる）`),
          ...overviewLines(context),
          row('規約の全件', `projects ${name} -context`),
        ];
  return [
    `${definition.name}（${name}）`,
    row('定義の Git の版', `${url}@${shortDigest(commit)}`),
    '',
    ...targetLines(targets),
    ...featureLines(preview),
    ...(shortened ? [row('範囲の全件', `-json projects ${name} の definition.targets`)] : []),
    ...draftLines('PR 方式の作業対象', Object.entries(preview.pr_first ?? {})),
    row('コードを変えない依頼の作業環境', definition.base_environment),
    '',
    ...guidance,
    '',
    ...warnings.map((text) => row('注意', text)),
    ...stopLines(preview),
    ...requestLines(name, preview, targets),
  ];
}

function featureLines({ definition, features, pages = [], read_only, faults }: ProjectPreview): string[] {
  const lines = Object.entries(definition.targets).map(([name, target]) => {
    const enabled = features && Object.hasOwn(features, name) ? features[name] : undefined;
    const blocked = Object.hasOwn(read_only ?? {}, name) || Object.hasOwn(faults ?? {}, name);
    if (blocked) return row(name, '開発と点検は利用不可。対象の要対応を確認してください');
    if (!enabled)
      return row(name, '点検・操作比較は未設定。repositories.yaml の features で運用者の登録名を選びます');
    return row(
      name,
      `機能 ${target.features}`,
      `点検 ${enabled.inspections.join('、') || '未設定'}`,
      `操作比較 ${enabled.comparison ? 'あり' : '未設定'}`,
      '修正を引き継ぐ',
    );
  });
  lines.push(row('ページの反映先', pages.join('、') || '未設定', 'sacty.project.yaml の pages で選択'));
  if (definition.pages?.some((name) => !pages.includes(name)))
    lines.push(row('注意', '選択した反映先の一部は運用設定にありません'));
  return [...lines, row('機能と反映先の登録', '運用設定の git_access.features')];
}

/** Beside the request, because the end of a long output is what a person sees first. */
function stopLines({ stops = [] }: ProjectPreview): string[] {
  return stops.flatMap(({ message, reasons = [] }) => [
    row('要対応', message),
    ...reasons.map((reason) => row('  理由', reason)),
  ]);
}

export function summarizePreview({ context, ...rest }: ProjectPreview): PreviewSummary {
  return context === undefined ? rest : { ...rest, context: summarize(context) };
}

function describeProject({ checked, fault, github = '', pr_first, registered, url }: ProjectRow): string {
  if (!registered) {
    const defined = '運用設定で定義';
    return pr_first ? row(defined, '検証後にドラフト PR を自動で作成', github) : defined;
  }
  const place = url === undefined ? [] : [url];
  if (fault !== undefined) return row(...place, '使えません', fault.message);
  if (checked === undefined) return row(...place);
  const { at, commit = '', fault: found, title = '' } = checked;
  const result = found === undefined ? `${title}@${shortDigest(commit)}` : `使えません。${found.message}`;
  return row(...place, `${localTime(at)} の確認では ${result}`);
}

/** A target with an error counts as well, so that the one beside it is never taken for the only one. */
function listTargets({ definition, environments, faults, local = [], read_only }: ProjectPreview): Target[] {
  const reasons = new Map(Object.entries({ ...definition.faults, ...faults }));
  const limits = new Map(Object.entries(read_only ?? {}));
  const permitted = new Map(Object.entries(environments ?? {}));
  const defined = new Map(Object.entries(definition.targets));
  return [...new Set([...defined.keys(), ...reasons.keys()])].map((name) => ({
    name,
    definition: defined.get(name),
    fault: reasons.get(name),
    limit: limits.get(name),
    environments: permitted.get(name) ?? defined.get(name)?.environments,
    local: local.includes(name),
  }));
}

function targetLines(targets: readonly Target[]): string[] {
  if (targets.length === 0) return [row('作業対象', 'なし', '相談、調査、企画を依頼できます')];
  const lines = targets.flatMap(({ definition, environments, fault, limit, local, name }) => {
    if (definition === undefined || fault !== undefined) {
      return [row(`  ${name}`, '使えません', fault?.message ?? '')];
    }
    const place = placeCells(definition, local);
    if (limit === undefined) return [row(`  ${name}`, ...place, ...describeTarget(definition, environments))];
    return [
      row(`  ${name}`, ...place, '相談や調査だけに使えます', fetchedCell(definition)),
      row('    ほかの依頼に使えない理由', limit.message),
    ];
  });
  return [row('作業対象', `${targets.length} 件`), ...lines];
}

/**
 * The address stays the same when the service reads a copy on its side, so the copy
 * is named beside it. Without one nothing is claimed, because an earlier service
 * does not tell.
 */
function placeCells({ branch = '既定のブランチ', repository }: TargetDefinition, local: boolean): string[] {
  return [repository, branch, ...(local ? ['取得元 サービス側のローカル Git'] : [])];
}

function describeTarget(target: TargetDefinition, environments: string[] | undefined): string[] {
  const { allowed_paths, checks = [], source_paths } = target;
  const cells = [
    environments === undefined
      ? '環境は許可されたものから選定'
      : `環境 ${brief(environments.join('、'))}（先頭を優先）`,
    fetchedCell(target),
    // Without its own list, everything that is fetched may be changed.
    `変更範囲 ${describePaths(allowed_paths ?? source_paths)}`,
  ];
  if (checks.length > 0) cells.push(`検証 ${brief(checks.map((check) => check.join(' ')).join(' / '))}`);
  return cells;
}

/** Always shown, or a limit on changes would look like a limit on what the AI receives. */
function fetchedCell({ source_paths: paths }: TargetDefinition): string {
  return `取得範囲 ${describePaths(paths)}`;
}

/** A cut list has its number, because it can end in the middle of a path. */
function describePaths(paths: string[] | undefined): string {
  if (paths === undefined) return 'リポジトリ全体';
  const text = brief(paths.join('、'));
  return isCut(paths) ? `${text}（全 ${paths.length} 件）` : text;
}

function isCut(paths: string[] = []): boolean {
  const text = paths.join('、');
  return brief(text) !== text;
}

/** Only for the paths that the line of the target shows. */
function shortensPaths({ definition, fault, limit }: Target): boolean {
  if (definition === undefined || fault !== undefined) return false;
  return isCut(definition.source_paths) || (limit === undefined && isCut(definition.allowed_paths));
}

function requestLines(name: string, preview: ProjectPreview, targets: readonly Target[]): string[] {
  if (preview.context === undefined) {
    return ['規約を使えるようになるまで、このプロジェクトには依頼できません。ほかのプロジェクトは使えます。'];
  }
  const usable = targets.filter(({ fault }) => fault === undefined);
  const changeable = usable.some(({ limit }) => limit === undefined);
  const placeholder = targets.length === 1 ? targets[0].name : '名前';
  // A change finds a target that is alone without its name. A question never does.
  const named = usable.length > 0 && (targets.length > 1 || !changeable);
  const option = named ? ` -target ${placeholder}` : '';
  const { pack_backends: able } = preview;
  // The default backend may be one of the others, and only the service knows it.
  const place = able === undefined ? '' : ` -backend ${able[0]}`;
  const command = `create -project ${name}${option}${place} -preview ${preview.preview} -title '…'`;
  const lines = [row('確認値', preview.preview), row('依頼', command)];
  if (able !== undefined) {
    lines.push(`  使うスキルに補助ファイルがあるため、使える実行先は ${able.join('、')} だけです。`);
  }
  if (usable.length === 0) return lines;
  if (!changeable) {
    lines.push('  コードを変える依頼は、今はできません。相談や調査では、-target を付けるとコードを読みます。');
  } else if (named) {
    lines.push('  コードを変える依頼には -target が必要です。相談や調査では、コードを読む場合だけ指定します。');
  } else {
    lines.push(`  相談や調査では、コードを読む場合だけ -target ${placeholder} を付けます。`);
  }
  return lines;
}
