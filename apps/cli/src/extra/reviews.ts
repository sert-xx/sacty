import type { Task } from '@sacty/contracts/task';
import { currentRisk, riskText } from '@sacty/domain/reviews/risk';
import { invalid, Options, splitTask } from './arguments.js';
import type { Command } from './command.js';
import { printJson, printLines, printTask } from './output.js';

export function reviewLines(task: Task): string[] {
  const lines: string[] = [];
  const thread = task.external_review,
    round = thread?.rounds.at(-1);
  if (round && thread) {
    lines.push(round.url, '比較 ' + round.base + ' → ' + round.head, 'CI ' + round.ci);
    if (round.fork) lines.push('fork のため差分の確認のみ。実行と追記はしません');
    if (round.stale) lines.push('旧版です。再レビューしてください');
    lines.push(round.summary ?? 'レビュー未確定。指摘なしとは判断できません', ...round.omissions);
    if (round.risk) lines.push(riskText(round.risk));
    for (const p of round.observations[0]?.perspectives ?? []) lines.push(p.name + '　' + p.reason);
    for (const f of round.findings)
      lines.push(
        f.id + ' ' + f.state + ' ' + f.path + ':' + f.line,
        '  ' + f.fact + '　' + f.impact,
        '  ' + (f.omitted ?? f.why) + (f.posted ? ' · 投稿 ' + f.posted : ''),
      );
    if (round.publication) lines.push('投稿 ' + round.publication.status);
  }
  const repair = task.repair_pull;
  if (repair) {
    lines.push(
      '元のレビュー ' + repair.review,
      repair.url + ' · ' + repair.ref,
      repair.rejected
        ? 'パッチへ切替済み。反映済みの変更は取り消しません'
        : repair.applied
          ? '追記 ' + repair.applied + ' ' + (repair.resolution ?? '指摘を照合中')
          : repair.confirmed
            ? '追記結果の照合待ち'
            : repair.writable
              ? '差分を確認してから追記してください'
              : 'パッチとして受け取れます',
    );
    if (task.candidate) lines.push('差分 ' + task.candidate.digest);
  }
  const risk = currentRisk(task);
  if (risk) lines.push(riskText(risk));
  return lines;
}

function projectCommand(diagnose: boolean): Command {
  return {
    usage: diagnose
      ? 'github-check -project NAME [-target NAME]'
      : 'review-pr -project NAME -url PR_URL [-target NAME] [-backend NAME]',
    async run(args, context) {
      const options = new Options();
      const project = options.text('project'),
        target = options.text('target');
      const url = diagnose ? undefined : options.text('url'),
        backend = diagnose ? undefined : options.text('backend');
      options.parse(args);
      if (!project.value) throw invalid('-project を指定してください');
      const { service, creator, signal } = context;
      if (diagnose) {
        const info = await service.diagnoseRepository(project.value, target.value || undefined, signal);
        if (context.json) return printJson(context, info);
        return printLines(context, [
          info.url + ' ' + (info.version ?? ''),
          '読取 ' +
            info.read +
            ' · 投稿の事前確認 ' +
            info.review +
            ' · push 権限 ' +
            info.push +
            ' · Issue ' +
            info.issues,
          ...info.advice,
        ]);
      }
      if (!url?.value) throw invalid('-url でPRを指定してください');
      const task = await service.reviewPull(
        {
          project: project.value,
          target: target.value || undefined,
          url: url.value,
          backend: backend?.value || undefined,
        },
        creator,
        signal,
      );
      return printTask(
        context,
        task,
        task.external_review ? reviewLines(task) : ['Sacty が作成した PR です。元の依頼を開きます'],
      );
    },
  };
}
function operation(
  name:
    | 'review-refresh'
    | 'review-reconcile'
    | 'review-stop'
    | 'review-post'
    | 'review-repair'
    | 'repair-append'
    | 'repair-patch',
): Command {
  const selecting = name === 'review-post' || name === 'review-repair';
  return {
    usage:
      name +
      ' ID -rev N' +
      (selecting ? ' -select ID,ID' : '') +
      (name === 'review-post' ? ' [-omit 見送り理由]' : '') +
      (name === 'repair-append' || name === 'repair-patch' ? ' -digest SHA256' : ''),
    async run(args, context) {
      const [id, rest] = splitTask(args),
        options = new Options();
      const rev = options.integer('rev'),
        select = selecting ? options.text('select') : undefined;
      const omitted = name === 'review-post' ? options.text('omit') : undefined;
      const digest = name === 'repair-append' || name === 'repair-patch' ? options.text('digest') : undefined;
      options.parse(rest);
      if (rev.value < 1) throw invalid('表示された -rev を指定してください');
      if (select && !select.value)
        throw invalid('対象を -select で指定してください。要約だけ投稿するときは none とします');
      if (digest && !/^[0-9a-f]{64}$/.test(digest.value))
        throw invalid('確認した差分の -digest を指定してください');
      const { service, creator, signal } = context;
      const selection = {
        revision: rev.value,
        selected: select?.value === 'none' ? [] : (select?.value.split(',') ?? []),
        omitted: omitted?.value || undefined,
      };
      let task: Task;
      switch (name) {
        case 'review-post':
          task = await service.postReview(id, selection, creator, signal);
          break;
        case 'review-repair':
          task = await service.repairPull(id, selection, creator, signal);
          break;
        case 'review-refresh':
          task = await service.refreshReview(id, rev.value, creator, signal);
          break;
        case 'review-stop':
          task = await service.stopReviewPost(id, rev.value, creator);
          break;
        case 'review-reconcile':
          task = await service.reconcileReview(id, rev.value, creator, signal);
          break;
        case 'repair-patch':
          task = await service.collectRepair(id, rev.value, digest?.value ?? '', creator);
          break;
        case 'repair-append':
          task = await service.appendRepair(id, rev.value, digest?.value ?? '', creator, signal);
          break;
      }
      return printTask(context, task, reviewLines(task));
    },
  };
}
export const reviewCommands = new Map<string, Command>([
  ['review-pr', projectCommand(false)],
  ['github-check', projectCommand(true)],
]);
for (const name of [
  'review-refresh',
  'review-post',
  'review-reconcile',
  'review-stop',
  'review-repair',
  'repair-append',
  'repair-patch',
] as const)
  reviewCommands.set(name, operation(name));
