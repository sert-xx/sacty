import { ApplicationError, checkInput } from '@sacty/application/errors';
import type { Service } from '@sacty/application/service';
import { parseJson } from '@sacty/contracts/json';
import type { Brief } from '@sacty/contracts/policy';
import { type Action, ActionKind, TaskMode } from '@sacty/contracts/task';
import { validateBrief } from '@sacty/domain/policy';
import { mergedMeanwhile, overtaken } from '@sacty/domain/task';

import type { Command, CommandContext } from './command.js';
import { selectMode } from './create.js';
import { invalid, splitTask } from './extra/arguments.js';
import { printTask, stoppedTrial } from './extra/output.js';
import { CommandOptions } from './options.js';
import { keptLines, updatesPull } from './show/pull.js';

/** Reads what only one kind of action accepts, once its options have been parsed. */
type Details = (context: CommandContext, revision: number) => Partial<Action> | Promise<Partial<Action>>;

interface Operation {
  usage: string;
  /** What the action changes, if it depends on the revision that the person has seen. */
  observed?: string;
  /** Whether a person can name the image that receives the login of this host. */
  publishes?: boolean;
  define?: (options: CommandOptions) => Details;
}

/** The limit of an edited proposal, in bytes. */
const maxBrief = 16 * 1024;

const operations: Readonly<Record<ActionKind, Operation>> = {
  approve: { usage: 'approve ID [-rev N] [-note 回答]\napprove ID -rev N -brief -', define: editedBrief },
  revise: {
    usage:
      'revise ID [-rev N] -note 指示 [-path FILE ...]\nPR 方式で発行した後は、同じドラフト PR を更新します。終わるまで前の版をマージしないでください。\n下書きを解除した PR は更新できません。',
    define: revisionPaths,
  },
  replan: { usage: 'replan ID -rev N -note 理由', observed: '分担の見直し' },
  amend: {
    usage: 'amend ID -rev N -criterion 条件 [-replace 番号] [-implement-if-needed|-implement-now]',
    observed: '条件の変更',
    define: amendment,
  },
  recheck: { usage: 'recheck ID -rev N', observed: '再検証' },
  redirect: {
    usage:
      'redirect ID -rev N [-mode ask|research|epic|research-epic|page|inspect|plan] [-note 補足]\n-mode を省略すると ask です。',
    observed: '相談の訂正',
    define: selectedMode,
  },
  answer: { usage: 'answer ID [-rev N] -note 回答' },
  pause: { usage: 'pause ID [-rev N]' },
  resume: { usage: 'resume ID [-rev N]' },
  retry: { usage: 'retry ID [-rev N]' },
  cleanup: { usage: 'cleanup ID [-rev N]' },
  cancel: { usage: 'cancel ID [-rev N]' },
  accept: { usage: 'accept ID [-rev N]\nPR 方式の依頼には使えません。差分は GitHub の PR で承認します。' },
  publish: { usage: 'publish ID [-rev N] [-docker-gh IMAGE]', publishes: true },
  reconcile: {
    usage:
      'reconcile ID [-rev N] [-docker-gh IMAGE]\nPR 方式の依頼では、作成済みの PR がマージされたかも確かめます。',
    publishes: true,
  },
};

export const actions: ReadonlyMap<string, Command> = new Map(
  Object.values(ActionKind).map((kind) => namedCommand(kind)),
);

function namedCommand(kind: ActionKind): [string, Command] {
  return [kind, { usage: operations[kind].usage, run: (args, context) => act(kind, args, context) }];
}

async function act(kind: ActionKind, args: readonly string[], context: CommandContext): Promise<void> {
  const { observed, publishes, define } = operations[kind];
  const [id, rest] = splitTask(args);
  const options = new CommandOptions();
  const revision = options.integer('rev');
  const note = options.text('note');
  const images = publishes ? options.list('docker-gh') : undefined;
  const read = define?.(options);
  options.parse(rest);
  if (revision.value < 0) throw invalid('-rev には show で確認した版を指定してください');
  if (revision.value === 0 && observed !== undefined) {
    throw invalid(`${observed}には show で確認した対象版を -rev N で指定してください`);
  }
  if (revision.value === 0 && context.remote) {
    throw invalid('遠隔操作には -rev N が必要です。show で確認した版を指定してください');
  }
  const details = await read?.(context, revision.value);
  const { creator, signal } = context;
  if (kind === ActionKind.accept) await confirmApproval(id, context);
  const service = await selectService(context, images?.value ?? []);
  const action: Action = {
    kind,
    revision: revision.value || (await service.get(id, signal)).revision,
    note: note.value || undefined,
    ...details,
  };
  const task = await service.act(id, action, creator, signal);
  // The address alone would lead to the version that is being replaced.
  await printTask(context, task, keptLines(task));
}

/**
 * Names the only place where a person can approve the change, which the refusal of
 * the service does not. The method is fixed at intake, so any revision tells it.
 */
async function confirmApproval(id: string, { remote, service, signal }: CommandContext): Promise<void> {
  const task = remote ? (await service.detail(id, signal)).task : await service.get(id, signal);
  if (task.pr_first !== true) return;
  let place = `検証と内部の判断を通過した後に ${task.github ?? 'GitHub'} に作られる PR で確認してください`;
  if (task.published_url) {
    // Until the update, the pull request only shows the version that is being replaced.
    let advice = 'GitHub の PR で確認してください。';
    if (overtaken(task) || mergedMeanwhile(task)) {
      advice = 'PR は前の版でマージ済みで、今回の修正版は含まれません。続きは新しい依頼にしてください。';
    } else if (updatesPull(task)) {
      advice = 'GitHub の PR には前の版が残っています。修正した版で更新された後に確認してください。';
    } else if (task.pr_status !== 'merged' && stoppedTrial(task) !== undefined) {
      advice = `この版の引き継ぎは停止中のため、PR をマージしないでください。続ける条件は show ${id} で確かめられます。`;
    }
    place = `${advice}${task.published_url}`;
  }
  throw new ApplicationError('action', `PR 方式の依頼のため、差分は画面と CLI では承認できません。${place}`);
}

/**
 * The image is no part of the action, so that nobody can name one over HTTP.
 * It is never ignored either, because the login would go elsewhere than requested.
 */
async function selectService(
  { service, publishFrom, signal }: CommandContext,
  images: readonly string[],
): Promise<Service> {
  const [image, ...others] = images;
  if (image === undefined) return service;
  if (image === '' || others.length > 0) {
    throw invalid('-docker-gh には、認証を渡してよいイメージの名前を1回だけ指定してください');
  }
  if (publishFrom === undefined) {
    throw invalid('遠隔操作では -docker-gh を指定できません。サービス側の CLI で指定するか、省略してください');
  }
  return publishFrom(image, signal);
}

function editedBrief(options: CommandOptions): Details {
  const source = options.list('brief');
  return async (context, revision) => {
    if (source.value.length === 0) return {};
    if (source.value.join(' ') !== '-' || revision === 0) {
      throw invalid('編集した提案の承認には -rev N と、1回だけの -brief - を指定してください');
    }
    const text = await context.read();
    if (text === '' || Buffer.byteLength(text) > maxBrief) {
      throw invalid('提案の JSON は標準入力から 16 KiB 以内で指定してください');
    }
    return { brief: checkInput(() => parseBrief(text)) };
  };
}

function parseBrief(text: string): Brief {
  const brief = parseJson(text);
  validateBrief(brief);
  return brief;
}

function revisionPaths(options: CommandOptions): Details {
  const paths = options.list('path');
  return () => (paths.value.length === 0 ? {} : { revision_paths: paths.value });
}

function selectedMode(options: CommandOptions): Details {
  const mode = options.text('mode', TaskMode.ask);
  return () => ({ mode: selectMode(mode.value) });
}

function amendment(options: CommandOptions): Details {
  const criterion = options.text('criterion');
  // As a text, because an explicit zero must not append instead.
  const replaced = options.text('replace');
  const ifNeeded = options.flag('implement-if-needed');
  const now = options.flag('implement-now');
  return () => {
    if (criterion.value === '') throw invalid('-criterion に新しい条件を指定してください');
    if (replaced.value !== '' && !/^[1-9][0-9]{0,8}$/.test(replaced.value)) {
      throw invalid('差し替える条件の番号は1以上で指定してください');
    }
    return {
      criterion: criterion.value,
      replace: replaced.value === '' ? undefined : Number(replaced.value),
      implement_if_needed: ifNeeded.value || undefined,
      implement_now: now.value || undefined,
    };
  };
}
