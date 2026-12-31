// 送る前に見せる説明。どれも呼んだ時の言語の文で、判定と API に送る値には使わない。
import { joined } from '@/features/contexts/model';
import { limitNote } from '@/features/contexts/overview-model';
import { say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import { recipientNote } from '@/lib/recipients';
import type { Catalog, CatalogBackend, CatalogProject } from '@/lib/types';
import type { Plan } from './draft';
import { callsAgent, changesCode, delegates, modeLabels, modeNotes } from './modes';
import { limitOf } from './registered';

const backendKinds: Record<CatalogBackend['kind'], string> = {
  docker: 'Docker',
  kubernetes: 'Kubernetes',
  manager: 'Agent Manager',
  http: 'HTTP API',
};

export function backendLabel(catalog: Catalog, name: string): string {
  const raw = catalog.backends[name]?.kind ?? '';
  const kind = lookup(backendKinds, raw) ?? raw;
  return !kind || name.toLowerCase() === kind.toLowerCase() ? kind || name : `${name} · ${kind}`;
}

/**
 * 登録したプロジェクトの相談は作業環境を決めずに受け付けるので、出た提案を承認できない。
 * 開発と決めている人が依頼をやり直さずに済むよう、送る前に選ぶ種類を示す。
 */
export function modeNote(plan: Plan): string {
  if (plan.registered && plan.mode === 'ask') {
    const reading = plan.notes
      ? say(
          '依頼文・規約・資料だけを使い、コードは取得しません。',
          'Only your request, rules, and documents are used, and no code is fetched. ',
        )
      : '';
    // 使える作業対象がなければ開発の種類は候補にないので、選ぶようには案内しない。
    if (!plan.modes.includes('plan'))
      return say(
        `${reading}調査や企画などの成果を返します。今は開発に使える作業対象がありません。`,
        `${reading}You receive results such as research and planning. No repository can be used for development right now.`,
      );
    const { target } = plan.registered;
    if (limitOf(plan.registered, target))
      return say(
        `調査や企画などの成果を返します。作業対象 ${target} は今は読むだけで、コードを変える依頼には使えません。`,
        `You receive results such as research and planning. Repository ${target} is read-only right now and cannot be used for tasks that change code.`,
      );
    return say(
      `${reading}開発すると決まっているなら、種類で「${modeLabels.plan}」を選んでください。自動で選ぶと提案までで終わり、開発には新しい依頼が必要です。`,
      `${reading}If you already know you want development, choose “${modeLabels.plan}” as the kind of task. If the kind is chosen automatically, the task ends with a plan, and development requires a new task.`,
    );
  }
  if (plan.notes && plan.registered)
    return say(
      '依頼文・規約・資料だけを使い、コードは取得しません。開発に進むときは、できた成果から作業対象を選んで依頼します。',
      'Only your request, rules, and documents are used, and no code is fetched. To move on to development, start a task from the result and choose a repository.',
    );
  if (plan.notes)
    return say(
      '依頼文と資料だけを使います。コードは変更できません。',
      'Only your request and documents are used. Code cannot be changed.',
    );
  return modeNotes[plan.mode];
}

/**
 * 登録したプロジェクトの基本の作業環境も動き得るか。使うのは、作業環境を使わない相談と、候補が複数あり、
 * その中から AI が選ぶ依頼だけ。候補が分からない間は、動き得るものとして扱う。
 */
function mayUseBase(catalog: Pick<Catalog, 'orchestrator'>, plan: Plan): boolean {
  const { length } = plan.environments;
  if (!plan.registered || plan.environment) return false;
  return length === 0 || (length > 1 && delegates(catalog, plan));
}

/** この依頼を受け取り得る AI。AI を呼び出さない種類と、デモ応答だけで動く依頼では空文字列。 */
export function sendNote(catalog: Pick<Catalog, 'orchestrator' | 'recipients'>, plan: Plan): string {
  if (!plan.project || !callsAgent(plan)) return '';
  const note = recipientNote(plan.registered ? plan.registered.recipients : catalog.recipients);
  if (!note || plan.demo === 'none') return note;
  // 登録したプロジェクトの基本の作業環境は、実際の AI を使うことがある。
  if (plan.demo === 'all' && !mayUseBase(catalog, plan)) return '';
  return say(`デモ応答で動く場合を除き、${note}`, `Except when demo responses are used: ${note}`);
}

/** デモ応答だけで動く依頼の説明。GitHub につながる開発でも、PR が自動でできるとは思わせない。 */
export function demoNote(plan: Plan): string {
  if (plan.demo !== 'all') return '';
  const publishing =
    plan.github && changesCode(plan)
      ? say('ドラフト PR は自動では作成しません。', ' No draft PR is created automatically.')
      : '';
  return say(
    `実行先か作業環境がデモ応答を使います。在庫表示のサンプルだけを対象にします。${publishing}`,
    `The backend or environment uses demo responses. They cover only the inventory sample.${publishing}`,
  );
}

/**
 * 差分を承認する前に GitHub へ書き込む依頼なら、送る前に作成先と承認の場所を示す。
 * 作業対象が決まらない間も、書き込む対象が候補にあれば、その名前を挙げて知らせる。
 */
export function draftNote(catalog: Pick<Catalog, 'projects'>, plan: Plan): string {
  if (!changesCode(plan) || plan.demo === 'all') return '';
  // AI が候補から選ぶ依頼では、選ぶ担当か候補の 1 つでもデモ用なら、サーバーは自動で作らない。
  // 選ぶ工程のない依頼では、受付時に決まった作業環境だけで決まる。どちらにも当てはまる文にする。
  const except =
    plan.demo === 'some'
      ? say(
          'ただし、この依頼で使い得るイメージにデモ応答を返すものがあり、自動では作成しないことがあります。作業環境を指定すると、ここで確かめられます。',
          ' However, some images that this task may use return demo responses, so the PR may not be created automatically. Choose an environment to check this here.',
        )
      : '';
  /** condition は、作成する条件の前置き。repository は、決まっているときの作成先。 */
  const steps = (condition: string, repository: string) =>
    say(
      `${condition}検証と内部の判断に合格すると、差分の承認を待たずに${repository && ` ${repository} に`}ドラフト PR を自動で作成します。差分の承認は、GitHub でその PR をマージして行います。${except}`,
      `${condition}${condition ? 'a' : 'A'} draft PR is created automatically${repository && ` in ${repository}`} once the changes pass the checks and internal decision, without waiting for you to approve them. You approve the changes by merging that PR on GitHub.${except}`,
    );
  if (!plan.registered) {
    const p: CatalogProject | undefined = catalog.projects[plan.project];
    return p?.pr_first ? steps(say('コードを変更した場合は、', 'If the code changes, '), p.github) : '';
  }
  const { drafts, target, usable } = plan.registered;
  if (target) {
    const repository = lookup(drafts, target);
    return repository ? steps('', repository) : '';
  }
  const names = joined(usable.filter((name) => lookup(drafts, name)));
  if (!names) return '';
  return steps(
    say(
      `作業対象が決まっていません。GitHub の作業対象（${names}）に決まると、`,
      `The repository is not decided yet. If it is one on GitHub (${names}), `,
    ),
    '',
  );
}

/** 変更できる範囲と、実行先へ渡す範囲の説明。 */
export function scopeNote(catalog: Catalog, plan: Plan): string {
  if (plan.notes)
    return say(
      'Git リポジトリの読み込みと検証コマンドの実行はありません。',
      'No Git repository is read and no verification commands are run.',
    );
  if (plan.registered) {
    const { scope, sources, target } = plan.registered;
    if (!target)
      return say(
        '作業対象が決まると、取得する範囲と変更できる範囲を確認できます。',
        'Once the repository is decided, you can check the readable and editable paths.',
      );
    // 変更範囲だけを示すと、AI に渡る範囲もそこまでだと誤解される。
    const place = (paths: string[]) =>
      paths.length ? say(` ${joined(paths)} `, joined(paths)) : say('リポジトリ全体', 'the entire repository');
    return say(
      `作業対象 ${target} の取得範囲は${place(sources)}です。変更範囲は${place(scope)}です。`,
      `Readable paths of repository ${target}: ${place(sources)}. Editable paths: ${place(scope)}.`,
    );
  }
  const p: CatalogProject | undefined = catalog.projects[plan.project];
  if (!p) return '';
  const remote = p.source === 'github';
  const limit = limitNote(p);
  const notes = [
    limit
      ? say(`変更の上限は ${limit}です。`, `Changes are limited to ${limit}.`)
      : say(
          'ファイル数や行数だけで変更を止めません。',
          'Changes are not stopped just because of the number of files or lines.',
        ),
  ];
  if (remote)
    notes.push(say('実行環境が GitHub から取得します。', 'The backend fetches the code from GitHub.'));
  if (p.source_paths?.length) {
    const paths = joined(p.source_paths);
    notes.push(
      remote
        ? say(`取得対象は ${paths} です。`, `Paths fetched: ${paths}.`)
        : say(`送信対象は ${paths} です。`, `Paths sent: ${paths}.`),
    );
  }
  if (p.allowed_paths?.length) {
    const paths = joined(p.allowed_paths);
    notes.push(say(`変更範囲は ${paths} です。`, `Editable paths: ${paths}.`));
  }
  return notes.join(say('', ' '));
}
