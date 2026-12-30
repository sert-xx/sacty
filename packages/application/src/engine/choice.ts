import type { Environment } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Choice, Result, ToolNeed, WorkPlace } from '@sacty/contracts/job';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type { Pinned, Selection, Survey, Task } from '@sacty/contracts/task';
import { lookup } from '@sacty/domain/policy/shape';
import { chooseEnvironment, conflictingNeeds, demoImage, matchTools } from '@sacty/domain/project';
import { commandTools } from '@sacty/domain/project/tools';

import { ApplicationError } from '../errors.js';
import { evidence, replacePin } from '../evidence.js';
import type { Dependencies } from '../service.js';
import { finish, type Transition } from '../transitions.js';
import { needsAbove, placeNeeds, projectRoot } from './places.js';
import { activeAttempt, type Turn } from './turn.js';

/** The most items that a sentence for people lists. The stored records have all of them. */
const maxListed = 4;

const nextSteps =
  '候補は受付時の登録に固定しています。依頼についての情報で決まる場合は、何についての回答かが分かるように補足を付けて再試行してください。環境や道具の登録を直す場合は、運用者が直した後に新しく依頼してください。';

const registerAdvice =
  '定義が示す道具と版がそろうと確認できる候補はありません。必要なものを一つにそろえた作業環境をこの対象で使えるように、運用者に登録と許可を頼んでください。';

const divideAdvice = '変更を分けられるなら、場所ごとに依頼を分けて進められる見込みもあります。';

const tiedAdvice =
  '場所ごとに依頼を分けるのは、必須検証がその場所の道具だけで動くことを運用者に確かめてからにしてください。';

/**
 * Adopts the choice of an environment and its context. The choice is only a
 * name: everything behind it was fixed at intake, and nothing else is read. An
 * answer without a name stops the task for a person, and so does a name that is
 * known not to suit the places in the same answer. A conflict that cannot be
 * assigned to these places is only shown.
 */
export async function acceptChoice(
  _deps: Pick<Dependencies, never>,
  { task, pinned }: Turn,
  { choice, usage }: Result,
): Promise<Transition> {
  const { environment: preparation, candidate } = task;
  const { selection } = pinned;
  if (selection === undefined || preparation === undefined || candidate !== undefined) {
    throw new ApplicationError('snapshot');
  }
  const record = evidence(`selection/${activeAttempt(task).spec.id}`, { choice, usage });
  const { needs: shared = [], places: offered = [] } = placeNeeds(preparation.survey, task.input.allowed_paths);
  const paths = offered.map(({ path }) => path);
  const named = choice?.places ?? [];
  if (named.some((path) => !paths.includes(path))) {
    throw new ApplicationError('invalid', '提示した場所から選んでください');
  }
  const changed = offered.filter(({ path }) => named.includes(path));
  const above = needsAbove({ needs: shared, places: offered }, named);
  if (choice?.name === '') {
    // The answer can also list places because it is open which of them is meant.
    const advice =
      changed.length > 1 ? `これらの場所をまとめて変更する場合、${remedy(selection, changed, above)}` : '';
    return awaitPerson(task, choice, paths, advice, record);
  }
  const chosen = choice && fixedChoice(pinned, choice.name);
  if (choice === undefined || chosen === undefined) {
    throw new ApplicationError('invalid', '提示した候補から選んでください');
  }
  const tools = chosen.pinned.environment?.tools;
  const own = changed.flatMap(({ needs = [] }) => needs);
  const conflicts = conflictingNeeds(tools, own, above);
  if (conflicts.length > 0) {
    const facts = `登録と合わない条件: ${shortList(conflicts)}。${remedy(selection, changed, above)}`;
    return refuseChoice(task, choice, paths, facts, record);
  }

  const { option } = chosen;
  const rules = lookup(selection.contexts, option.context);
  // They describe the chosen rules. Those of another option would be checked against the wrong access.
  const settings: Pinned = {
    ...chosen.pinned,
    context_record: rules?.record,
    context_origins: rules?.origins,
    context_anonymous: rules?.anonymous,
  };
  const { image } = settings.backend;
  const place = explainPlaces('対象の場所', choice.places, paths);
  const unconfirmed = openNeeds(preparation.survey, option.name, offered, choice.places);
  // Those of the chosen places would have been refused, so nothing is listed twice.
  const caution = explainOpen(settings.environment, unconfirmed, conflictingNeeds(tools, above, shared));
  const reason = `${place}${caution === '' ? choice.reason : sentence(choice.reason)}${caution}`;
  const next = structuredClone(task);
  next.input.environment = option.name;
  next.input.context = option.context;
  next.environment = {
    ...preparation,
    name: option.name,
    image,
    reason,
    method: 'agent',
  };
  next.demo = demoImage(image);
  next.context_digest = digest(settings.context);
  if (settings.versions === undefined) delete next.context_versions;
  else next.context_versions = settings.versions;
  next.stage = selection.then;
  next.retries = 0;
  // The choice was made in another image and without the source.
  if (next.workspace !== undefined) next.workspace.retire = true;
  delete next.manifest_digest;

  const pin = replacePin(next, settings);
  const detail = `作業環境 ${option.name} と規約 ${option.context} を選択しました。${sentence(reason)}${spent(task)}`;
  return finish(next, 'queued', { kind: 'selected', detail }, [pin, record]);
}

/**
 * Keeps the task at the choice. Nothing is used in place of a missing
 * environment, and the same question is only asked again by a person.
 */
function awaitPerson(
  task: Task,
  { reason, missing = [], places }: Choice,
  offered: readonly string[],
  advice: string,
  record: StoredObject,
): Transition {
  const place = explainPlaces('当たり得る場所', places, offered);
  const message = `依頼に使える作業環境を決められません。${place}${sentence(reason)}不足: ${sentence(missing.join('、'))}${advice}${nextSteps}`;
  return stayAtChoice(task, message, record);
}

/**
 * Keeps the task at the choice if the registration contradicts the answer. The
 * reason of the answer is only recorded, because it can claim the opposite.
 * Asking again without a person could end the same way.
 */
function refuseChoice(
  task: Task,
  { name, places }: Choice,
  offered: readonly string[],
  facts: string,
  record: StoredObject,
): Transition {
  const place = explainPlaces('対象の場所', places, offered);
  const message = `担当が選んだ作業環境 ${name} は、変更する場所に必要な道具や版と合わないため使いません。${place}${facts}これらの道具を使わない変更なら、作業環境 ${name} を指定して新しく依頼できます。${nextSteps}`;
  return stayAtChoice(task, message, record);
}

/**
 * Who can do what if one environment has to serve all of the places. Only the
 * survey and the registration count for this. To divide the request is offered
 * if every part has an environment and the checks of the project cannot get in
 * the way: they always run, so each part also needs what they use of the others.
 */
function remedy(
  { choices, profiles, checks }: Selection,
  places: readonly WorkPlace[],
  above: readonly ToolNeed[],
): string {
  const suitable = (needs: readonly ToolNeed[]): string[] => {
    const names = choices.map(({ name }) => name);
    return names.filter((name) => {
      const { lacking, unknown } = matchTools(lookup(profiles, name)?.tools, needs);
      return lacking.length + unknown.length === 0;
    });
  };
  const own = places.flatMap(({ needs = [] }) => needs);
  const fitting = suitable([...own, ...above]);
  if (fitting.length > 0) {
    return `定義が示す道具と版は、候補の ${shortList(fitting)} にそろっています。依頼に合えば、その作業環境を指定して新しく依頼してください。`;
  }
  if (places.length < 2) return registerAdvice;

  // The scripts of the project are not at hand here, so a check that runs one counts as unknown.
  const commands = checks.map((command) => commandTools(command, () => undefined));
  const used = new Set(commands.flatMap((command) => command.tools));
  const always = [...above, ...own.filter(({ tool }) => used.has(tool))];
  const divisible =
    commands.every(({ traced }) => traced) &&
    places.every(({ needs = [] }) => suitable([...needs, ...always]).length > 0);
  return `${registerAdvice}${divisible ? divideAdvice : tiedAdvice}`;
}

function stayAtChoice(task: Task, message: string, record: StoredObject): Transition {
  const next = structuredClone(task);
  next.problem = { code: 'environment', message };
  next.retries = 0;
  const event = { kind: 'selection_missing', detail: `${message}${spent(task)}` };
  return finish(next, 'blocked', event, [record]);
}

/**
 * Shows which part of the project the answer is about, so that a person notices
 * a wrong one. Empty if no places were offered, or if the answer leaves them out.
 */
function explainPlaces(
  label: string,
  chosen: readonly string[] | undefined,
  offered: readonly string[],
): string {
  if (chosen === undefined || offered.length === 0) return '';
  if (chosen.length > 0) return `${label}: ${listPlaces(chosen)}。`;
  return `対象の場所を依頼から決められません（候補: ${listPlaces(offered)}）。`;
}

function listPlaces(paths: readonly string[]): string {
  return shortList(paths.map((path) => (path === projectRoot ? 'ほかに当たらない部分' : path)));
}

/**
 * What the survey could not confirm about the chosen environment, without the
 * versions that only the other places need. A tool without a version stays in,
 * because the survey names it for one of its places only.
 */
function openNeeds(
  { unknown = {} }: Survey,
  name: string,
  offered: readonly WorkPlace[],
  chosen: readonly string[] | undefined,
): string[] {
  const others = offered.filter(({ path }) => chosen !== undefined && !chosen.includes(path));
  const elsewhere = others
    .flatMap(({ needs = [] }) => needs)
    .filter(({ version }) => version !== undefined)
    .map(({ tool, version, source }) => `${tool} ${version}（${source}）`);
  return (lookup(unknown, name) ?? []).filter((need) => !elsewhere.includes(need));
}

/**
 * Says what is unconfirmed or does not match, from the registration and the
 * survey. The answer is not relied on for this, because it can take a
 * description for a fact or misread a version.
 */
function explainOpen(
  environment: Environment | undefined,
  needs: readonly string[],
  conflicts: readonly string[],
): string {
  const remarks = [
    environment?.tools === undefined ? 'この環境には道具の登録がないため、入っている道具は未確認です。' : '',
    needs.length > 0 ? `確認できていない道具や版: ${shortList(needs)}。` : '',
    conflicts.length > 0
      ? `次の条件は登録と合いません。今回の変更に必要かは確認できていません: ${shortList(conflicts)}。`
      : '',
  ];
  return remarks.join('');
}

function shortList(items: readonly string[]): string {
  const rest = items.length - maxListed;
  return `${items.slice(0, maxListed).join('、')}${rest > 0 ? `、ほか ${rest} 件` : ''}`;
}

/** Nothing runs before the choice, so the total is what the choice has cost, with every repeated answer. */
function spent({ usage: { input_tokens: received, output_tokens: sent } }: Task): string {
  return `選択までの使用量は、入力 ${received} / 出力 ${sent} トークンです。`;
}

function sentence(text: string): string {
  return text.endsWith('。') ? text : `${text}。`;
}

function fixedChoice(pinned: Pinned, name: string): ReturnType<typeof chooseEnvironment> {
  try {
    return chooseEnvironment(pinned, name);
  } catch (error) {
    throw new ApplicationError('snapshot', undefined, { cause: error });
  }
}
