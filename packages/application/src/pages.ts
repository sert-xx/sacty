import type { PageTarget } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import { sameRepository } from '@sacty/contracts/git-url';
import type { PageSlot, Store } from '@sacty/contracts/store';
import type {
  Creator,
  Output,
  PageLedger,
  PagePreview,
  PageReceipt,
  PendingPage,
  Task,
} from '@sacty/contracts/task';
import { lookup } from '@sacty/domain/policy/shape';
import { pageTargets } from '@sacty/domain/project/features';
import { latest } from '@sacty/domain/task';

import { ApplicationError, callPort } from './errors.js';
import { checkSources, readArtifact } from './outputs.js';
import { confirmWithoutAgents } from './permission.js';
import { unconfirmedWrite, type Settings } from './ports.js';
import type { Dependencies, PagePublishing } from './service.js';
import type { StoredTask } from './tasks.js';

const messages = {
  target: '登録済みの公開先を選んでください',
  occupied:
    'この公開先は別のプロジェクトが使用しています。プロジェクトごとに異なる親ページか題名を登録してください',
  busy: 'この公開先では未確認の反映があります。元の依頼で照合してください',
  altered: '反映を始めた時と公開先の設定が異なります。設定を元に戻してから照合してください',
  unconfirmed: '反映結果を確認できません。再送せず、公開先を確認して照合してください',
  page: '反映先のページ ID を確認してください',
  unchecked:
    '反映の処理が止まっていることと、改名・移動先、変更履歴、ゴミ箱、閲覧を制限されたページも含めて資料版がどこにもないことの両方を確認してください。分からなければ解除せず、保留を続けてください',
  recent: '反映の処理が続いている可能性があります。開始から3分後に解除できます',
  held: '公開先に反映がないことを確認できないため、保留を続けます。同じ題名のページ、資料版、親ページを含む閲覧権限、ページの改名・移動・削除を確認してください。反映済みなら照合してください',
} as const;

/** Longer than one write and the reads around it can take. */
const releaseAfter = 180_000;

/** A preview and the state of the destination that it relies on. */
interface Plan {
  target: PageTarget;
  slot: PageSlot;
  preview: PagePreview;
}

/**
 * Publishes the text of a delivered task to a registered page. The slot of the
 * destination is claimed before the write, so that no task writes to a page
 * whose last result is unknown.
 */
export function createPagePublishing(
  deps: Pick<Dependencies, 'tasks' | 'settings' | 'pages' | 'now'> & { store: Pick<Store, 'page'> },
): PagePublishing {
  const { tasks, store, settings, pages, now } = deps;

  async function displayed(id: string, revision: number): Promise<StoredTask> {
    const stored = await tasks.get(id);
    if (stored.task.revision !== revision) throw new ApplicationError('conflict');
    return stored;
  }

  /**
   * Confirms that the text and everything it derives from may leave the project
   * now. Returns the settings that permit it. The destination has to come from
   * the same ones.
   */
  async function permit(task: Task, output: Output, signal: AbortSignal | undefined): Promise<Settings> {
    if (output.withdrawn === true) throw new ApplicationError('sharing');
    const current = await confirmWithoutAgents(deps, task, await tasks.pinned(task), signal);
    await checkSources({ tasks, settings: async () => current }, task, signal);
    return current;
  }

  /**
   * Plans the next write. With a pending one, repeats the plan of that write
   * instead. Reading a page back discloses nothing, so it needs no permission.
   */
  async function plan(
    task: Task,
    name: string,
    pending: PendingPage | undefined,
    signal: AbortSignal | undefined,
  ): Promise<Plan> {
    const output = latest(task);
    if (
      task.state !== 'delivered' ||
      task.stage !== 'respond' ||
      output?.kind !== 'page' ||
      task.page_pending !== pending
    ) {
      throw new ApplicationError('action');
    }
    const { config } =
      pending === undefined
        ? await permit(task, output, signal)
        : await callPort(() => settings(signal), signal);

    const { project } = task.input;
    const targets = pageTargets(config, task);
    const target = lookup(targets, name);
    if (target === undefined) {
      if (pending !== undefined) throw new ApplicationError('conflict', messages.altered);
      throw new ApplicationError('scope', messages.target);
    }
    const { ref, internal, content } = await readArtifact(deps, task, output);
    const { page } = content;
    if (page === undefined) throw new ApplicationError('snapshot');

    const key = pages.destination(target);
    const origin = task.definition?.url;
    const slot: PageSlot = (await store.page(key)) ?? {
      key,
      revision: 0,
      body: { project, ...(origin && { origin }) },
    };
    const ledger = slot.body;
    if (ledger.project !== project) throw new ApplicationError('scope', messages.occupied);
    if (ledger.origin !== origin) {
      // A direct registration can migrate once. Persist its Git origin only with the confirmed claim.
      if (!origin || (ledger.origin ? !sameRepository(ledger.origin, origin) : ledger.pending !== undefined))
        throw new ApplicationError('scope', messages.occupied);
      slot.body = { ...ledger, origin };
    }

    let { revision } = task;
    let slotRevision = slot.revision;
    if (pending !== undefined) {
      if (pending.preview !== ledger.pending || pending.ref !== ref) {
        throw new ApplicationError('conflict', messages.altered);
      }
      // The claim advanced both revisions after the preview.
      revision = pending.revision;
      slotRevision -= 1;
    } else if (ledger.pending !== undefined) {
      throw new ApplicationError('conflict', messages.busy);
    }

    const seed = `${ref}/${revision}/${slotRevision}`;
    const prepared = await callPort(async () => pages.prepare(target, page, ledger.last, seed), signal);
    const shown = { ...prepared, ...(internal === true && { internal }), target: name, ref, revision };
    // Also binds the account and the reference to its secret, which the preview does not show.
    const token = digest([shown, slotRevision, project, key, target.email, target.secret]);
    if (pending !== undefined && pending.preview !== token) {
      throw new ApplicationError('conflict', messages.altered);
    }
    return { target, slot, preview: { ...shown, preview: token } };
  }

  /** Stores a confirmed result and releases the destination. */
  async function complete(
    stored: StoredTask,
    { slot, preview }: Plan,
    receipt: PageReceipt,
    by: Creator,
  ): Promise<Task> {
    const { target, ref } = preview;
    const next = structuredClone(stored.task);
    delete next.page_pending;
    next.page_results = [...(next.page_results ?? []), { ...receipt, target, ref }];
    const { origin } = slot.body;
    const body: PageLedger = { project: next.input.project, ...(origin && { origin }), last: receipt };
    const event = {
      kind: 'page_verified',
      detail: `${target} の資料版 ${receipt.edition} を照合しました`,
    };
    const saved = await tasks.save(stored, next, { event, by, page: { ...slot, body } });
    return saved.task;
  }

  /** Stores what is known after a failed write. Returns the failure to report. */
  async function settle(
    stored: StoredTask,
    { slot }: Plan,
    error: unknown,
    by: Creator,
  ): Promise<ApplicationError> {
    const next = structuredClone(stored.task);
    const unconfirmed = unconfirmedWrite(error);
    if (unconfirmed === undefined) {
      // The adapter vouches for these failures, including their message.
      const reason = error instanceof Error ? error.message : undefined;
      const failure = new ApplicationError('external', reason, { cause: error });
      delete next.page_pending;
      const event = { kind: 'page_not_applied', detail: failure.message };
      await tasks.save(stored, next, { event, by, page: slot });
      return failure;
    }
    const { page_pending: pending } = next;
    if (pending !== undefined && pending.id === undefined && unconfirmed.id !== undefined) {
      pending.id = unconfirmed.id;
      const event = { kind: 'page_unconfirmed', detail: messages.unconfirmed };
      await tasks.save(stored, next, { event, by });
    }
    return new ApplicationError('external', messages.unconfirmed, { cause: error });
  }

  /** Claims the destination, writes at most once and stores the result. */
  async function write(
    stored: StoredTask,
    planned: Plan,
    by: Creator,
    signal: AbortSignal | undefined,
  ): Promise<Task> {
    const { target, slot, preview } = planned;
    const { target: name, ref, revision, edition, previous, preview: token } = preview;
    const next = structuredClone(stored.task);
    next.page_pending = { target: name, ref, revision, preview: token, edition };
    if (previous !== undefined) next.page_pending.id = previous.id;

    signal?.throwIfAborted();
    const claimed = await tasks.save(stored, next, {
      event: { kind: 'page_pending', detail: `${name} に資料版 ${edition} の反映を開始しました` },
      by,
      page: { ...slot, body: { ...slot.body, pending: token } },
    });
    // The slot as it was before the claim, with the revision that can replace the claim.
    const release: Plan = { ...planned, slot: { ...slot, revision: slot.revision + 1 } };

    // From here on, the outcome is stored even if the caller has gone.
    let receipt: PageReceipt;
    try {
      receipt = await pages.apply(target, preview, signal);
    } catch (error) {
      throw await settle(claimed, release, error, by);
    }
    return complete(claimed, release, receipt, by);
  }

  return {
    async previewPage(id, target, signal) {
      const { task } = await tasks.get(id);
      const { preview } = await plan(task, target, undefined, signal);
      return preview;
    },

    async publishPage(id, revision, name, token, by, signal) {
      const stored = await displayed(id, revision);
      const planned = await plan(stored.task, name, undefined, signal);
      const { target, preview } = planned;
      if (token !== preview.preview) throw new ApplicationError('conflict');
      if (preview.action !== 'verify') return write(stored, planned, by, signal);
      const receipt = await callPort(() => pages.apply(target, preview, signal), signal);
      return complete(stored, planned, receipt, by);
    },

    async reconcilePage(id, revision, pageId, by, signal) {
      const stored = await displayed(id, revision);
      const { page_pending: pending } = stored.task;
      if (pending === undefined) throw new ApplicationError('action');
      const planned = await plan(stored.task, pending.target, pending, signal);
      const { target, preview } = planned;

      const known = pages.pageId(target, pageId === '' ? (pending.id ?? '') : pageId);
      if (known === '' || (pending.id !== undefined && pending.id !== known)) {
        throw new ApplicationError('invalid', messages.page);
      }
      let receipt: PageReceipt;
      try {
        receipt = await pages.reconcile(target, preview, known, signal);
      } catch (error) {
        // Whatever the reason, the earlier write stays unconfirmed.
        throw new ApplicationError('external', messages.unconfirmed, { cause: error });
      }
      return complete(stored, planned, receipt, by);
    },

    async releasePage(id, { revision, edition, stopped, absent }, by, signal) {
      const stored = await displayed(id, revision);
      const { page_pending: pending, updated } = stored.task;
      if (pending === undefined) throw new ApplicationError('action');
      if (edition !== pending.edition) throw new ApplicationError('conflict');
      if (!stopped || !absent) throw new ApplicationError('invalid', messages.unchecked);
      // Nothing else can change the task meanwhile, so this is when the write was last heard of.
      if (now() - updated < releaseAfter) throw new ApplicationError('action', messages.recent);

      // Also proves that the hold on the destination belongs to this write.
      const { target, slot, preview } = await plan(stored.task, pending.target, pending, signal);
      let changed: boolean;
      try {
        ({ changed } = await pages.confirmUnwritten(target, preview, pending.id ?? '', signal));
      } catch (error) {
        throw new ApplicationError('external', messages.held, { cause: error });
      }

      const next = structuredClone(stored.task);
      delete next.page_pending;
      const body = structuredClone(slot.body);
      delete body.pending;
      const detail = [
        `${pending.target} の資料版 ${edition} の保留を解除しました。再送はしていません`,
        '担当者が、反映の処理の停止と、公開先に反映がないことを確認しました',
        ...(changed ? ['公開先のページは前回の照合後に変更されています。このページは上書きしません'] : []),
      ].join('。');
      const event = { kind: 'page_released', detail };
      return (await tasks.save(stored, next, { event, by, page: { ...slot, body } })).task;
    },
  };
}
