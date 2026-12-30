import type { Inspection, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import type { InspectionItem, InspectionReport, InspectionStatus } from '@sacty/contracts/task';

import { validCheck } from '../job/commands.js';
import { short } from '../policy/text.js';
import { same } from './compare.js';
import { unprepared } from './dependencies.js';
import { sourceOf } from './scope.js';

type Registered = Pick<Project, 'checks' | 'inspections' | 'source'>;
type Inspected = Omit<Project, 'pages'>;

/** Only the operator can mark a check as suitable for reading without changes. */
export function validateInspections({ checks, inspections = [], source }: Registered): void {
  const seen = new Set<number>();
  for (const { check, title, scope, impact } of inspections) {
    const known = Number.isInteger(check) && check >= 1 && check <= checks.length;
    if (source === 'notes' || !known || seen.has(check)) {
      throw new Error('inspections は検証の番号を1から順に数えて、重複せず指定してください');
    }
    if (!short(title, 100) || !short(scope, 200) || !short(impact, 240)) {
      throw new Error('検査の題名・確認対象・条件から外れたときの影響を指定してください');
    }
    seen.add(check);
  }
}

/** A wrong number would run or disclose another command, so it is rejected here. */
function registered(project: Registered): [Inspection, string[]][] {
  validateInspections(project);
  return (project.inspections ?? []).map((item) => [item, project.checks[item.check - 1]]);
}

/** The commands of an inspection, in the order of its report. */
export function inspectionCommands(project: Registered): string[][] {
  return registered(project).map(([, command]) => command);
}

function inspectionOf(project: Registered, command: readonly string[]): Inspection | undefined {
  return registered(project).find(([, inspected]) => same(inspected, command))?.[0];
}

/** The command as it is recorded. The arguments of an inspection stay private. */
export function recordedCommand(project: Registered, index: number, command: string[]): string[] {
  const inspection = inspectionOf(project, command);
  return inspection === undefined ? command : [`点検 ${index + 1}\u3000${inspection.title}（コマンド非表示）`];
}

/**
 * Replaces the command and the output of an inspection by its registered
 * description. Undefined for any other check. Validate the original first.
 */
export function inspectionEvidence(project: Registered, index: number, check: Check): Check | undefined {
  const inspection = inspectionOf(project, check.command);
  if (inspection === undefined) return undefined;
  const { scope, impact } = inspection;
  return {
    command: recordedCommand(project, index, check.command),
    exit: check.exit,
    output: `対象\u3000${scope}\n条件を外れた場合\u3000${impact}\n終了コード ${check.exit}`,
    truncated: false,
    duration_ms: check.duration_ms,
  };
}

/** A later commit keeps the rule. Another repository, selection, scope or command does not. */
function ruleOf(project: Inspected, { scope }: Inspection, command: string[]): string {
  return digest({ ...sourceOf(project), scope, command });
}

/**
 * Whether a project still has the inspections that an earlier report relied
 * on, by their rules. More inspections and another order are accepted.
 */
export function coversInspections(project: Inspected, rules: readonly string[]): boolean {
  if (rules.length === 0) return true;
  const present = new Set(registered(project).map(([item, command]) => ruleOf(project, item, command)));
  return rules.every((rule) => present.has(rule));
}

/** Builds the report from the executed checks. No text of a command enters it. */
export function inspectionReport(project: Inspected, checks: readonly Check[]): InspectionReport {
  const inspections = registered(project);
  if (checks.length !== inspections.length) throw new Error('点検の検査件数が一致しません');
  const items = inspections.map(([inspection, command], index): InspectionItem => {
    const check = checks[index];
    if (!validCheck(check) || !same(check.command, command)) {
      throw new Error('点検の実行記録と指定された検査が一致しません');
    }
    const { exit } = check;
    return { ...inspection, rule: ruleOf(project, inspection, command), status: statusOf(exit), exit };
  });
  const limit =
    '登録された項目のみが対象です。検査不能の項目や対象外の安全性、実運用での影響は判定していません。';
  const outdated =
    'package.json か package-lock.json が作業イメージの構築時と違うため、実行していない検査があります。対象の版の定義でイメージを作り直して登録し、点検し直してください。';
  return summarize(items, unprepared(checks) ? outdated + limit : limit);
}

/** The report if the checks could not be completed. The reason is a full sentence. */
export function unfinishedInspection(project: Inspected, reason: string): InspectionReport {
  const items = registered(project).map(([inspection, command]): InspectionItem => ({
    ...inspection,
    rule: ruleOf(project, inspection, command),
    status: 'unknown',
  }));
  return summarize(items, `${reason} 検査を完了できなかったため、適合性を判定していません。`);
}

/** The report for a project without inspections. Nothing was checked. */
export function unregisteredInspection(): InspectionReport {
  return {
    summary: '点検の設定がないため検査は未実施です。',
    items: [],
    limit: '対象のプロジェクトに検査を登録してから新しく依頼してください。',
  };
}

/** Any other exit code means that the check itself did not work. */
function statusOf(exit: number): InspectionStatus {
  if (exit === 0) return 'pass';
  return exit === 1 ? 'difference' : 'unknown';
}

function summarize(items: InspectionItem[], limit: string): InspectionReport {
  // Counting zero problems in zero items would read like a success.
  if (items.length === 0) throw new Error('点検する検査が登録されていません');
  const count = (wanted: InspectionStatus): number => items.filter(({ status }) => status === wanted).length;
  const summary = `適合 ${count('pass')} 件、違いあり ${count('difference')} 件、検査不能 ${count('unknown')} 件`;
  return { summary, items, limit };
}
