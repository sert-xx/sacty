import { digest } from '@sacty/contracts/digest';
import { definitionFiles } from '@sacty/contracts/project';
import { ImpactKind } from '@sacty/contracts/project-edit';
import type {
  DefinitionFile,
  DefinitionTexts,
  ProjectChange,
  ProjectEdit,
  ProjectSettings,
  SettingsImpact,
  SettingsProposal,
} from '@sacty/contracts/project-edit';
import type { Creator } from '@sacty/contracts/task';
import { validateProjectEdit } from '@sacty/domain/input';
import { compact } from '@sacty/domain/input/fields';
import { lookup } from '@sacty/domain/policy/shape';
import { registeredUrl, type GitRules } from '@sacty/domain/project';
import { holdsCredential } from '@sacty/domain/project/credential';

import { ApplicationError, callPort, checkInput } from './errors.js';
import { identified } from './person.js';
import type {
  Definitions,
  EarlierProposal,
  FoundProposal,
  PreparedChange,
  ProposalRecord,
  RegisteredSource,
} from './ports.js';
import { refusal } from './projects.js';
import type { Dependencies, ProjectEditing } from './service.js';

const messages = {
  unregistered:
    'Git の URL で登録したプロジェクトの名前を指定してください。運用設定に書いたプロジェクトは、運用者が運用設定で変更します',
  forbidden:
    '登録した Git の利用が許可されていません。運用者が運用設定の git_access.repositories に URL を追加し、再起動してください',
  unavailable:
    'このサービスでは、プロジェクトの設定を表示、変更できません。プロジェクトの編集者が、登録した Git で直接変更してください',
  unrecorded:
    '変更を依頼した人の記録を残せないため、このサービスから PR は作れません。差分を確認し、プロジェクトの編集者が Git で反映してください',
  changed:
    'プロジェクトの設定が、表示した後に更新されました。入力を残したまま最新の設定を読み直し、差分を確認し直してください',
  preview: '確認した後に、入力、Git、影響、運用設定のどれかが変わりました。差分を確認し直してください',
  other:
    'この確認値では、別の内容の PR を作成済みです。今の入力は送っていません。送るなら、差分を確認し直してください。別の PR になります',
  same: '現在の設定と同じ内容です。変更はありません',
  unknown:
    'この確認値と同じ名前のブランチに PR がありますが、送った変更とは内容が違い、このサービスから提案した記録もありません。何も書き込んでいません。GitHub で内容を確かめ、出し直すなら、理由を変えて差分を確認し直してください',
  withheld:
    'に認証情報と見られる値があるため、原文を表示しません。プロジェクトの編集者が、値を発行元で無効にし、全文を書き直してください',
} as const;

const fileNames = Object.keys(definitionFiles) as DefinitionFile[];

/** What the settings in force say about a project, before anything connects. */
interface Opened {
  source: RegisteredSource;
  git: GitRules;
  revision: number;
}

/**
 * Shows and changes the definition of a registered project. The name leads to
 * the only repository that is read and written, the settings decide whether that
 * is permitted, and Git keeps the definition. Here, only the people are recorded.
 */
export function createProjectEditing({
  definitions,
  now,
  proposalRecords: records,
  settings,
}: Pick<Dependencies, 'definitions' | 'now' | 'proposalRecords' | 'settings'>): ProjectEditing {
  async function open(name: string, signal?: AbortSignal): Promise<Opened> {
    const { config, git, revision } = await callPort(() => settings(signal), signal);
    const fault = lookup(config.registration_faults ?? {}, name);
    if (fault !== undefined) throw refusal(fault);
    const url = registeredUrl(config, name);
    if (url === undefined) throw new ApplicationError('scope', messages.unregistered);
    if (git?.permission(url, url) !== 'granted') throw new ApplicationError('scope', messages.forbidden);
    return { source: { config, name, url }, git, revision };
  }

  /** The repository and the reference together lead to the change that a person has confirmed. */
  async function recordsOf(
    { git, source }: Opened,
    found: readonly FoundProposal[],
  ): Promise<ProposalRecord[]> {
    if (records === undefined || found.length === 0) return [];
    const references = found.map(({ reference }) => reference);
    const kept = await callPort(() => records.find(references));
    return kept.filter(({ url }) => git.sameRepository(url, source.url));
  }

  /** Why nothing can be sent, although the change itself can be shown. */
  function obstacle({
    permission,
    refusal: reason,
  }: Pick<PreparedChange, 'permission' | 'refusal'>): string | undefined {
    return permission.fault?.message ?? reason ?? (records === undefined ? messages.unrecorded : undefined);
  }

  return {
    async projectSettings(name, signal) {
      const opened = await open(name, signal);
      const { source } = opened;
      const port = available(definitions);
      const reading = await callPort(() => port.read(source, signal), signal);
      if (reading.fault !== undefined) throw refusal(reading.fault);
      const { branch, commit, definition_fault, files, history, permission, proposals, url } = reading;
      return compact<ProjectSettings>({
        url,
        commit,
        digest: reading.digest,
        branch,
        ...withhold(files),
        definition_fault,
        unwritable: obstacle({ permission }),
        history,
        proposals: attribute(proposals, await recordsOf(opened, proposals)),
      });
    },

    async editProject(name, input, by, signal) {
      const edit = checkInput(() => validateProjectEdit(input));
      const opened = await open(name, signal);
      const { source, revision } = opened;
      const port = available(definitions);
      const { base, preview, reason } = edit;
      if (preview !== undefined) {
        // The reply can have been lost. Meanwhile, that very change may be in force, so
        // it has to be looked for before anything is compared with the latest version.
        const found = await callPort(() => port.find(source, edit, referenceOf(preview), signal), signal);
        if (found !== undefined) {
          const own = await recordsOf(opened, [found]);
          // An input that was edited since has not been sent, even if its old preview has a pull request.
          if (own.some((record) => !covers(record, edit, found))) {
            throw new ApplicationError('conflict', `${found.url}: ${messages.other}`);
          }
          if (own.length === 0 && found.altered !== undefined) {
            throw new ApplicationError('scope', `${found.url}: ${messages.unknown}`);
          }
          const [proposal] = attribute([found], own);
          return { proposal };
        }
      }

      const prepared = await callPort(() => port.prepare(source, edit, signal), signal);
      if (prepared.fault !== undefined) throw refusal(prepared.fault);
      if (prepared.base.digest !== base) throw new ApplicationError('conflict', messages.changed);
      if (prepared.digest === base) throw new ApplicationError('invalid', messages.same);
      checkTexts(prepared);
      const unwritable = obstacle(prepared);
      const expected = identify(prepared, reason, revision);
      if (preview === undefined) {
        const change = describeChange(prepared);
        if (unwritable !== undefined) return { change: { ...change, unwritable } };
        return { change: { ...change, preview: expected } };
      }

      if (unwritable !== undefined || records === undefined) throw new ApplicationError('scope', unwritable);
      if (preview !== expected) throw new ApplicationError('conflict', messages.preview);
      const person = identified(by);
      const reference = referenceOf(preview);
      const record = {
        reference,
        project: name,
        url: source.url,
        base,
        digest: prepared.digest,
        reason,
        by: person,
        at: now(),
      };
      // First, because nobody could find out later who has asked for a change that is in Git already.
      await callPort(() => records.keep(record), signal);
      const permit = async (): Promise<void> => {
        const latest = await open(name, signal);
        if (latest.revision !== revision || latest.source.url !== source.url) {
          throw new ApplicationError('conflict', messages.preview);
        }
      };
      const sent = await callPort(() => port.propose(source, prepared, reference, permit, signal), signal);
      // The pull request exists now, so nothing that could still fail follows.
      return { proposal: describe(sent, [person]) };
    },
  };
}

function available(definitions: Definitions | undefined): Definitions {
  if (definitions === undefined) throw new ApplicationError('settings', messages.unavailable);
  return definitions;
}

/** Names the branch. It derives from the content alone, so it tells nothing about the person. */
function referenceOf(preview: string): string {
  return preview.slice(0, 24);
}

/**
 * Changes with everything that a person confirms: the destination, both
 * definitions, all texts for Git, the effects and the settings that judged them.
 * It has the commit as well, because a proposal is made on top of exactly that one.
 */
function identify(change: PreparedChange, reason: string, revision: number): string {
  const { base, body, branch, digest: after, impacts, title } = change;
  return digest({
    kind: 'project-definition',
    revision,
    base,
    branch,
    after,
    reason,
    title,
    body,
    impacts,
  });
}

/** Whether this very input was confirmed. Its texts count as the same if nothing is left to compare them with. */
function covers(
  { base, digest: content, reason }: ProposalRecord,
  edit: ProjectEdit,
  { wanted = content }: EarlierProposal,
): boolean {
  return base === edit.base && reason === edit.reason && wanted === content;
}

/**
 * Adds the people. If there is other content now, they have only asked for the
 * original. Without a record, a mere name of a branch is left out.
 */
function attribute(found: readonly FoundProposal[], records: readonly ProposalRecord[]): SettingsProposal[] {
  return found.flatMap((proposal) => {
    const { altered, digest: content, reference } = proposal;
    const own = records.filter((record) => record.reference === reference);
    if (altered === 'replaced' && own.length === 0) return [];
    // Git cannot tell that a proposal has taken the place of another one, but the record can.
    const other = altered !== undefined || own.some((record) => record.digest !== content);
    const people = own.map(({ by }) => by);
    return [describe(proposal, people, other)];
  });
}

/** With `altered`, nobody is named as if they had confirmed what is there now. */
function describe(
  { digest: content, reference, state, url }: FoundProposal,
  people: Creator[],
  altered = false,
): SettingsProposal {
  const proposal = compact<SettingsProposal>({ url, state, digest: content, reference });
  const known = people.length === 0 ? {} : { requested_by: people };
  return altered ? { ...proposal, altered: known } : { ...proposal, ...known };
}

function changedFiles({ after, before }: PreparedChange): DefinitionFile[] {
  return fileNames.filter((file) => before[file] !== after[file]);
}

/** Texts of a person were checked before, but those of an earlier version come from Git. */
function checkTexts(prepared: PreparedChange): void {
  const unsafe = changedFiles(prepared).find((file) => holdsCredential(prepared.after[file] ?? ''));
  if (unsafe === undefined) return;
  throw new ApplicationError(
    'scope',
    `復元する版の ${definitionFiles[unsafe]} に認証情報と見られる値があるため、この版には戻せません。現在の設定を編集してください`,
  );
}

function describeChange(prepared: PreparedChange): ProjectChange {
  const { after, base, before, body, branch, diff, digest: content, impacts, title } = prepared;
  const change: ProjectChange = {
    url: base.url,
    branch,
    commit: base.commit,
    digest: content,
    title,
    body,
    impacts: sortImpacts(impacts),
  };
  const changed = changedFiles(prepared);
  const unsafe = changed.filter((file) => holdsCredential(before[file] ?? ''));
  if (unsafe.length === 0) return { ...change, diff };
  const names = unsafe.map((file) => definitionFiles[file]).join(' と ');
  const message = `今の ${names} に認証情報と見られる値があるため、差分の代わりに変更後の全文を表示します。値は Git の履歴に残るので、発行元で無効にしてください`;
  const files: DefinitionTexts = {};
  for (const file of changed) files[file] = after[file];
  return { ...change, concealed: { message, files: compact(files) } };
}

/** A text that is left out can still be replaced, because the version is known. */
function withhold(texts: DefinitionTexts): Pick<ProjectSettings, 'files' | 'withheld'> {
  const files: DefinitionTexts = {};
  const withheld: NonNullable<ProjectSettings['withheld']> = {};
  for (const file of fileNames) {
    const text = texts[file];
    if (text === undefined) continue;
    if (holdsCredential(text)) withheld[file] = `${definitionFiles[file]} ${messages.withheld}`;
    else files[file] = text;
  }
  return Object.keys(withheld).length === 0 ? { files } : { files, withheld };
}

/** What people should not overlook comes first. Otherwise, the order stays. */
function sortImpacts(impacts: readonly SettingsImpact[]): SettingsImpact[] {
  const order = Object.values(ImpactKind);
  return impacts.toSorted((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}
