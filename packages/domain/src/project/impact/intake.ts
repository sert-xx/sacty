import { definitionFiles } from '@sacty/contracts/project';
import type { SettingsImpact } from '@sacty/contracts/project-edit';

import { startProblems } from '../../job/start.js';
import { lookup } from '../../policy/shape.js';
import { holdsPack, resolveEnvironment } from '../environment.js';
import { actorFor, definitionOf, impact } from './outlook.js';
import type { BrokenDefinition, DefinitionOutlook, Findings, ImpactSettings } from './outlook.js';

type Settings = ImpactSettings['config'];

/** What people can ask for, by the stage that it starts with. */
const works = { respond: '相談と調査', plan: '開発の提案', implement: '実装' } as const;
type Work = keyof typeof works;
const everyWork = Object.keys(works) as Work[];

/** The reasons that one message lists. The rest follows once these are corrected. */
const maxReasons = 3;

/** Why a kind of work cannot be requested at all, whichever target it is about. */
interface Obstacle {
  reason: string;
  needs?: SettingsImpact['needs'];
}

/** Tells which kinds of work the project stops or starts to accept as a whole. */
export function compareIntake(
  before: DefinitionOutlook | BrokenDefinition,
  after: DefinitionOutlook | BrokenDefinition,
  config: Settings,
): Findings {
  const old = obstaclesOf(before, config);
  const now = obstaclesOf(after, config);
  const found: Findings = { impacts: [], stops: [] };
  const started = everyWork.filter((work) => old.has(work) && !now.has(work));
  if (started.length > 0) {
    found.impacts.push(impact('gained', `${nameWorks(started)}を受け付けられるようになります`));
  }
  for (const [reason, entries] of Map.groupBy(now, ([, obstacle]) => obstacle.reason)) {
    const [[, { needs }]] = entries;
    const stopped = entries.map(([work]) => work);
    const newly = stopped.filter((work) => !old.has(work));
    if (newly.length > 0) {
      const message = `${nameWorks(newly)}を受け付けられなくなります。${reason}`;
      found.impacts.push(impact('lost', message, { needs }));
      found.stops.push(message);
    } else if (stopped.some((work) => old.get(work)?.reason !== reason)) {
      // Somebody has worked on it, so they should learn that it was not enough.
      const message = `${nameWorks(stopped)}は、変更後もまだ受け付けられません。${reason}`;
      found.impacts.push(impact('changed', message, { needs }));
    }
  }
  return found;
}

/** The backends that can run the work without an environment of its own. */
export function baseBackends(outlook: DefinitionOutlook, config: Settings): string[] {
  const { base_environment: base } = definitionOf(outlook);
  return Object.keys(config.backends ?? {}).filter(
    (backend) => resolveEnvironment(config, base, backend).problem === undefined,
  );
}

function obstaclesOf(outlook: DefinitionOutlook | BrokenDefinition, config: Settings): Map<Work, Obstacle> {
  const everywhere = (obstacle: Obstacle): Map<Work, Obstacle> =>
    new Map(everyWork.map((work) => [work, obstacle]));
  if (outlook.fault !== undefined) {
    return everywhere({ reason: outlook.fault.message, needs: actorFor(outlook.fault) });
  }
  const { guidance } = outlook;
  if (guidance.fault !== undefined) {
    const { fault } = guidance;
    return everywhere({ reason: `規約を読めません。${fault.message}`, needs: actorFor(fault) });
  }

  const { stages } = guidance.snapshot;
  const packed = Object.values(stages).some((material) => material?.pack !== undefined);
  if (packed && !Object.values(config.backends ?? {}).some(holdsPack)) {
    const reason =
      '使うスキルに補助ファイルがあり、渡せる実行先がありません。運用者が実行先に workspace: task を指定し、再起動してください';
    return everywhere({ reason, needs: 'operator' });
  }

  const found = new Map<Work, Obstacle>();
  // Like the preview: a prohibition never moves the work to another CLI, so only the first one counts.
  const agent = lookup(config.agents, config.defaults.agent);
  for (const work of everyWork) {
    const context = stages[work];
    if (agent === undefined || context === undefined) continue;
    const problems = startProblems({ agent, context, stage: work });
    if (problems.length === 0) continue;
    const reasons = problems.slice(0, maxReasons).join('').replace(/。$/, '');
    found.set(work, { reason: `規約の禁止を守れません。${reasons}`, needs: 'editor' });
  }
  if (!found.has('respond') && baseBackends(outlook, config).length === 0) {
    const { base_environment: base } = definitionOf(outlook);
    const reason = `作業環境 ${base} を使える実行先がありません。運用者が運用設定の environments を確認するか、プロジェクトの編集者が ${definitionFiles.project} の base_environment を直してください`;
    found.set('respond', { reason, needs: 'operator' });
  }
  return found;
}

function nameWorks(selected: readonly Work[]): string {
  if (selected.length === everyWork.length) return '新しい依頼';
  return selected.map((work) => works[work]).join('、');
}
