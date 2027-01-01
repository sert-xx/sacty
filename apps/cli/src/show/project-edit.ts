import { definitionFiles } from '@sacty/contracts/project';
import type {
  DefinitionCommit,
  DefinitionFile,
  ImpactKind,
  ProjectChange,
  ProjectSettings,
  ProposalState,
  SettingsImpact,
  SettingsProposal,
} from '@sacty/contracts/project-edit';

import { creatorLabel, row, shortDigest } from '../extra/output.js';
import { localTime } from './labels.js';

const fileNames = Object.keys(definitionFiles) as DefinitionFile[];

const states: Readonly<Record<ProposalState, string>> = {
  open: 'マージ待ち。マージされるまで、新しい依頼は今の設定を使います',
  outdated: 'マージ待ちですが、PR を作った後に設定が変わりました。今の設定から作り直してください',
  closed: 'マージされずに閉じられました。出し直すときは、理由を変えて確認し直してください',
  applied: 'マージ済み。新しい依頼はこの設定を使います',
  differs: 'マージ済みですが、今の設定はこの PR の内容と違います',
};

const kinds: Readonly<Record<ImpactKind, string>> = {
  loosened: '制限が緩む',
  lost: '使えなくなる',
  gained: '使えるようになる',
  changed: '変わる',
};

const helpers: Readonly<Record<NonNullable<SettingsImpact['needs']>, string>> = {
  operator: '有効にする前に、運用者の対応が必要',
  editor: '有効にする前に、編集者の修正が必要',
};

/** The end of a long output is seen first, so what needs attention is there with the next steps. */
export function settingsLines(name: string, settings: ProjectSettings): string[] {
  const { branch, commit, definition_fault: fault, files, history, proposals, unwritable, url } = settings;
  const { withheld = {} } = settings;
  return [
    row('設定の Git の版', `${url}@${shortDigest(commit)}`, branch),
    ...fileNames.flatMap((file) => ['', ...fileLines(file, files[file], withheld[file])]),
    '',
    row('変更の履歴', history.length === 0 ? 'なし' : `${history.length} 件（新しい順）`),
    ...history.map(historyLine),
    '',
    row('設定変更の PR', countProposals(settings)),
    ...proposals.flatMap(proposalLines),
    '',
    ...(fault === undefined ? [] : [row('要対応', fault.message)]),
    ...(unwritable === undefined ? [] : [row('PR は作れません', unwritable)]),
    row('変更する', `project-edit ${name} -draft > 控え.yaml`),
    ...(history.length === 0
      ? []
      : [row('前の版に戻す', `project-edit ${name} -draft -restore コミット > 控え.yaml`)]),
    row('差分と影響の確認', `project-edit ${name} -check < 控え.yaml`),
  ];
}

/** In the order in which a person decides: where it goes, what it does, what exactly is sent. */
export function changeLines(name: string, change: ProjectChange): string[] {
  const { body, branch, commit, impacts, preview, title, unwritable, url } = change;
  return [
    row('送り先', url, `${branch}@${shortDigest(commit)}`),
    '',
    '影響（マージ後の新しい依頼から。受付済みの依頼は変わりません）',
    ...(impacts.length === 0 ? ['  見つかりませんでした。差分で確かめてください'] : impacts.map(impactLine)),
    '',
    ...contentLines(change),
    '',
    'PR に載る文（Git を閲覧できる人は全員読めます）',
    title,
    body,
    '',
    ...(preview === undefined
      ? [
          row('PR は作れません', unwritable ?? ''),
          '差分をプロジェクトの編集者に渡し、Git で反映してもらってください。まだ何も書いていません。',
        ]
      : [
          '送り先、影響、内容を確かめてから、同じ控えで次を実行すると、ドラフト PR を作ります。まだ何も書いていません。',
          `project-edit ${name} -preview ${preview} < 控え.yaml`,
        ]),
  ];
}

/** Says how far the change has come, and never that it has been saved. */
export function proposalLines(proposal: SettingsProposal): string[] {
  const { altered, reference, state, url } = proposal;
  return [
    row('PR', url),
    row('  状態', states[state]),
    ...(altered === undefined
      ? []
      : [row('  内容', '確認した時と違います。GitHub で今の差分を確かめてください')]),
    requesterLine(proposal),
    row('  参照番号', reference),
  ];
}

/** Nobody has confirmed what an altered one has now, not even those who have asked for it. */
function requesterLine({ altered, requested_by }: SettingsProposal): string {
  const people = altered === undefined ? requested_by : altered.requested_by;
  if (people === undefined) return row('  依頼した人', '記録なし');
  const names = people.map(creatorLabel).join('、');
  if (altered === undefined) return row('  依頼した人', names);
  return row('  最初に依頼した人', names, '今の内容は確認していません');
}

/** Only the latest ones are looked at, if any. It must never look as if there were none at all. */
function countProposals({ proposals, unwritable }: ProjectSettings): string {
  if (proposals.length > 0) return `${proposals.length} 件`;
  return unwritable === undefined
    ? '直近の PR にはありません。それより古い PR は、GitHub で確かめてください'
    : '確認できません。理由は、下の「PR は作れません」にあります';
}

function fileLines(file: DefinitionFile, text: string | undefined, reason: string | undefined): string[] {
  const name = definitionFiles[file];
  if (text !== undefined) return [`# ${name}`, text.trimEnd()];
  return [reason === undefined ? row(name, 'Git にありません') : row('原文を隠しています', reason)];
}

/** With the year, because an earlier version can be old. */
function historyLine({ at, commit, title }: DefinitionCommit): string {
  return row(`  ${shortDigest(commit)}`, `${new Date(at).getFullYear()}/${localTime(at)}`, title);
}

function impactLine({ kind, message, needs, target }: SettingsImpact): string {
  return row(
    `  ${kinds[kind]}`,
    ...(target === undefined ? [] : [target]),
    message,
    ...(needs === undefined ? [] : [helpers[needs]]),
  );
}

/** Without a difference, the complete texts take its place. */
function contentLines({ concealed, diff }: ProjectChange): string[] {
  if (concealed === undefined) return ['差分', (diff ?? '').trimEnd()];
  const { files, message } = concealed;
  const texts = fileNames.flatMap((file) => {
    const text = files[file];
    return text === undefined ? [] : [`# ${definitionFiles[file]}`, text.trimEnd()];
  });
  return [row('差分を隠しています', message), ...(texts.length === 0 ? ['変更後の全文はありません'] : texts)];
}
