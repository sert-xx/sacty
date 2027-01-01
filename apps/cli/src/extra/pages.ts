import type { PagePreview, Task } from '@sacty/contracts/task';

import { pageTargets } from '@sacty/domain/project/features';

import { pendingLines } from '../show/page.js';
import { invalid, Options, splitTask } from './arguments.js';
import type { Command, ExtraContext } from './command.js';
import { printJson, printLines, printTask, row } from './output.js';

export const pagePreview: Command = {
  usage: 'page-preview ID -target 名前',
  async run(args, context) {
    const [id, rest] = splitTask(args);
    const options = new Options();
    const target = options.text('target');
    options.parse(rest);
    if (target.value === '') throw invalid('page-preview には -target を指定してください');
    const preview = await context.service.previewPage(id, target.value, context.signal);
    if (context.json) printJson(context, preview);
    else printLines(context, previewLines(id, preview));
  },
};

export const pagePublish: Command = {
  usage: 'page-publish ID -rev N -target 名前 -preview 照合値',
  async run(args, context) {
    const [id, rest] = splitTask(args);
    const options = new Options();
    const revision = options.integer('rev');
    const target = options.text('target');
    const preview = options.text('preview');
    options.parse(rest);
    if (revision.value < 1 || target.value === '' || preview.value === '') {
      throw invalid(
        'page-publish には -rev、-target、-preview を指定してください。値は page-preview で確認できます',
      );
    }
    const task = await context.service.publishPage(
      id,
      revision.value,
      target.value,
      preview.value,
      context.creator,
      context.signal,
    );
    await printPageTask(context, task);
  },
};

export const pageReconcile: Command = {
  usage: 'page-reconcile ID -rev N [-page-id ID]',
  async run(args, context) {
    const [id, rest] = splitTask(args);
    const options = new Options();
    const revision = options.integer('rev');
    const pageId = options.text('page-id');
    options.parse(rest);
    if (revision.value < 1) throw invalid('page-reconcile には -rev を指定してください');
    const { creator, service, signal } = context;
    const task = await service.reconcilePage(id, revision.value, pageId.value, creator, signal);
    await printPageTask(context, task);
  },
};

export const pageRelease: Command = {
  usage: 'page-release ID -rev N -edition 資料版 -stopped -absent',
  async run(args, context) {
    const [id, rest] = splitTask(args);
    const options = new Options();
    const revision = options.integer('rev');
    const edition = options.text('edition');
    const stopped = options.flag('stopped');
    const absent = options.flag('absent');
    options.parse(rest);
    if (revision.value < 1 || edition.value === '') {
      throw invalid('page-release には -rev と -edition を指定してください。値は show で確認できます');
    }
    if (!stopped.value || !absent.value) {
      throw invalid(
        '反映の処理が止まっていることを確かめて -stopped を、改名・移動先、変更履歴、ゴミ箱、閲覧を制限されたページも含めて資料版がどこにもないことを確かめて -absent を付けてください。分からなければ解除しないでください',
      );
    }
    const release = { revision: revision.value, edition: edition.value, stopped: true, absent: true };
    const task = await context.service.releasePage(id, release, context.creator, context.signal);
    await printPageTask(context, task, ['', '保留を解除しました。再送はしていません。']);
  },
};

function previewLines(id: string, preview: PagePreview): string[] {
  const { action, target, document, previous } = preview;
  const lines = [row(preview.ref, action, preview.provider, target, preview.origin)];
  if (preview.mock === true) lines.push('模擬 API への反映です。');
  if (preview.internal === true) {
    lines.push(
      '点検資料は伏せています。依頼文やリポジトリの内部情報が本文に含まれていないか確認してください。',
    );
  }
  lines.push(
    preview.space
      ? row('親ページ', preview.parent, 'スペース', preview.space)
      : row('親ページ', preview.parent),
  );
  if (previous !== undefined) lines.push(row('前回', previous.url, `版 ${previous.version}`));
  if (action === 'update') lines.push('前回のページの本文を、次の内容で上書きします。');
  lines.push('', `  ${document.title}`, `  ${document.intro}`);
  for (const { heading, paragraphs } of document.sections) {
    lines.push('', `  ${heading}`, ...paragraphs.map((paragraph) => `  ${paragraph}`));
  }
  lines.push('', `  資料版 ${preview.edition}`);
  if (action === 'verify') lines.push('前回と同じ本文です。外部のページを読み取って照合します。');
  lines.push(
    '',
    row(
      '確認後の操作',
      `page-publish ${id} -rev ${preview.revision} -target ${target} -preview ${preview.preview}`,
    ),
  );
  return lines;
}

async function printPageTask(context: ExtraContext, task: Task, notes: readonly string[] = []): Promise<void> {
  await printTask(context, task, context.json ? [] : [...notes, ...(await statusLines(context, task))]);
}

async function statusLines(context: ExtraContext, task: Task): Promise<string[]> {
  const { id, page_pending: pending } = task;
  if (pending !== undefined) return pendingLines(task, pending);
  const lines = (task.page_results ?? []).flatMap(({ ref, target, edition, url }) => [
    '',
    row('照合済み', ref, target, `資料版 ${edition}`, url),
  ]);
  const targets = await targetNames(context, task);
  const first = targets.at(0);
  if (first !== undefined) {
    lines.push('', row('公開先', targets.join('、')), row('事前確認', `page-preview ${id} -target ${first}`));
  }
  return lines;
}

/** The page has already been written. Settings that cannot be read must not hide that. */
async function targetNames({ service, signal }: ExtraContext, task: Task): Promise<string[]> {
  try {
    const { config } = await service.current(signal);
    return Object.keys(pageTargets(config, task)).sort();
  } catch {
    return [];
  }
}
