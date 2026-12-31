'use client';

import { CircleAlert } from 'lucide-react';
import type { Dispatch, ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { shortId } from '@/features/contexts/model';
import { Diff, Field, Prose, selectClass } from '@/features/contexts/parts';
import { personName } from '@/features/detail/model';
import { say } from '@/lib/locale';
import type { DefinitionFile, ProjectChange, ProjectSettings, SettingsProposal } from '@/lib/types';
import {
  dateOf,
  definitionFiles,
  fieldText,
  fileHints,
  fileNames,
  impactLabel,
  needLabel,
  proposalLabel,
  pullLink,
  sentences,
} from './model';
import type { SettingsAction, SettingsState } from './state';

/** 畳まずに見せる提案の件数。 */
const shownProposals = 2;

const summaryClass = 'w-fit cursor-pointer rounded-sm text-sm font-medium';

export function Note({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-2.5 border-l-2 border-warning bg-muted/40 px-3 py-2.5 text-sm leading-6">
      <CircleAlert aria-hidden="true" className="mt-1 size-4 shrink-0 text-warning" />
      <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
        <p className="font-medium">{title}</p>
        {children}
      </div>
    </div>
  );
}

export function Facts({ values }: { values: readonly (readonly [name: string, value: ReactNode])[] }) {
  return (
    <dl className="grid min-w-0 gap-x-4 gap-y-1 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]">
      {values.map(([name, value], index) => (
        // 名前は言語で変わる。並び順で対応させ、切り替えても値の側の開閉を保つ。
        <div key={index} className="contents">
          <dt className="text-xs leading-6 text-muted-foreground">{name}</dt>
          <dd className="leading-6 wrap-anywhere max-sm:mb-1">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 登録は画面から行えないので、誰が、どこに、何を書くかを示す。 */
export function HowToRegister({ open = false }: { open?: boolean }) {
  return (
    <details open={open} className="min-w-0 border-y border-border py-3">
      <summary className={summaryClass}>
        {say('プロジェクトを登録するには', 'How to register a project')}
      </summary>
      <div className="grid min-w-0 gap-3 pt-3 text-sm leading-6">
        <p>
          {say(
            <>
              登録は、このサービスの運用者が行います。通常は{' '}
              <code className="font-mono wrap-anywhere">~/.sacty/config.yaml</code> に、名前と Git の URL
              を書きます。
            </>,
            <>
              The operator of this service registers projects, usually by adding a name and a Git URL to{' '}
              <code className="font-mono wrap-anywhere">~/.sacty/config.yaml</code>.
            </>,
          )}
        </p>
        <pre className="rounded-lg border border-border p-3 font-mono text-xs leading-6 wrap-anywhere whitespace-pre-wrap">
          {say(
            'projects:\n  名前: https://github.com/所有者/リポジトリ.git',
            'projects:\n  name: https://github.com/owner/repository.git',
          )}
        </pre>
        <p>
          {say(
            <>
              <code className="font-mono">sacty-v2 check</code>{' '}
              で確かめ、サービスを再起動すると、この画面と新しい依頼で選べます。
            </>,
            <>
              Verify it with <code className="font-mono">sacty-v2 check</code> and restart the service. The
              project can then be selected here and in new tasks.
            </>,
          )}
        </p>
        <p className="text-muted-foreground">
          {say(
            '運用者でない場合は、使う Git の URL を運用者に伝えてください。運用設定に projects を書いている構成では、環境変数 SACTY_CONFIG で登録ファイルを指定します。運用設定に直接書いたプロジェクトは、ここでは変更できません。',
            'If you are not the operator, send them the Git URL you want to use. If projects are written in the service configuration, set the registration file with the SACTY_CONFIG environment variable. Projects written directly in the service configuration cannot be changed here.',
          )}
        </p>
      </div>
    </details>
  );
}

const noPullTitle = (): string => say('ここから PR は作れません', 'PRs cannot be created from here');

/** 今の設定の場所と、依頼や提案ができない理由。編集の前に見せる。 */
export function Current({ settings }: { settings: ProjectSettings }) {
  const { branch, commit, definition_fault: fault, proposals, unwritable, url } = settings;
  return (
    <>
      <Facts
        values={[
          [say('設定の Git', 'Settings repository'), url],
          [say('ブランチ', 'Branch'), branch],
          [say('今の版', 'Current version'), shortId(commit, 12)],
        ]}
      />
      {fault ? (
        <Note
          title={say(
            '今の設定では、新しい依頼を受け付けられません',
            'New tasks cannot be accepted with the current settings',
          )}
        >
          <p>{fault.message}</p>
          <p className="text-muted-foreground">
            {say(
              '下の原文を直すか、以前の版に戻す変更を提案できます。',
              'You can propose a fix to the files below, or restore an earlier version.',
            )}
          </p>
        </Note>
      ) : null}
      {unwritable ? (
        <Note title={noPullTitle()}>
          <p>{unwritable}</p>
          {proposals.length ? null : (
            <p>
              {say(
                '提案済みの PR があるかどうかも、確認できていません。',
                'Sacty also could not check whether a PR has already been proposed.',
              )}
            </p>
          )}
          <p className="text-muted-foreground">
            {say(
              '差分と影響は確認でき、差分をファイルで受け取れます。',
              'You can still review the diff and its impact, and download the diff as a file.',
            )}
          </p>
        </Note>
      ) : null}
      <Proposals settings={settings} />
    </>
  );
}

function Proposals({ settings: { proposals, url } }: { settings: ProjectSettings }) {
  if (!proposals.length) return null;
  const rest = proposals.slice(shownProposals);
  return (
    <section className="grid min-w-0 gap-2">
      <h4 className="text-sm font-medium">{say('設定変更の提案', 'Proposed settings changes')}</h4>
      <ProposalList proposals={proposals.slice(0, shownProposals)} destination={url} />
      {rest.length ? (
        <details className="min-w-0">
          <summary className={summaryClass}>
            {say(
              `以前の提案 ${rest.length} 件`,
              `${rest.length} earlier ${rest.length === 1 ? 'proposal' : 'proposals'}`,
            )}
          </summary>
          <div className="pt-2">
            <ProposalList proposals={rest} destination={url} />
          </div>
        </details>
      ) : null}
    </section>
  );
}

function ProposalList({ proposals, destination }: { proposals: SettingsProposal[]; destination: string }) {
  return (
    <ul className="divide-y divide-border border-y border-border">
      {proposals.map((proposal) => (
        <li key={proposal.url} className="py-3">
          <ProposalFacts proposal={proposal} destination={destination} />
        </li>
      ))}
    </ul>
  );
}

export function ProposalFacts({
  proposal: { altered, requested_by, state, url },
  destination,
}: {
  proposal: SettingsProposal;
  destination: string;
}) {
  const link = pullLink(url, destination);
  const { label, meaning } = proposalLabel(state);
  const people = (altered ? altered.requested_by : requested_by) ?? [];
  const names = people.map(personName).join(say('、', ', '));
  const requester = !names
    ? say('依頼した人は、このサービスの記録にありません', 'This service has no record of who requested this')
    : altered
      ? say(
          `最初に依頼した人 · ${names}（${people.length > 1 ? 'いずれも' : ''}今の内容は確認していません）`,
          `First requested by · ${names} (${people.length > 1 ? 'none of them has' : 'has not'} reviewed the current content)`,
        )
      : say(`依頼した人 · ${names}`, `Requested by · ${names}`);
  return (
    <div className="grid min-w-0 gap-1 text-sm leading-6 wrap-anywhere">
      <p className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{label}</Badge>
        {altered ? <Badge variant="outline">{say('内容が確認時と違う', 'Changed since review')}</Badge> : null}
        {link ? (
          <a
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-sm text-primary underline underline-offset-4"
          >
            {say(`${link.label} を GitHub で開く`, `Open ${link.label} on GitHub`)}
          </a>
        ) : (
          <span>
            {say(
              '設定の Git の PR と確認できません',
              'Could not confirm that this PR belongs to the settings repository',
            )}{' '}
            · {url}
          </span>
        )}
      </p>
      <p>{meaning}</p>
      {altered ? (
        <p>
          {say(
            'PR の内容が、確認した時と違います。GitHub で今の差分を確かめてください。',
            'The PR has changed since it was reviewed. Check the current diff on GitHub.',
          )}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">{requester}</p>
    </div>
  );
}

interface DraftProps {
  id: string;
  settings: ProjectSettings;
  state: SettingsState;
  dispatch: Dispatch<SettingsAction>;
}

export function Draft({ id, settings, state, dispatch }: DraftProps) {
  const { mode, reason } = state;
  return (
    <>
      <fieldset className="flex min-w-0 flex-wrap gap-1">
        <legend className="mb-2 text-sm font-medium">{say('変更の方法', 'How to make the change')}</legend>
        <Button
          variant={mode === 'files' ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={mode === 'files'}
          onClick={() => dispatch({ type: 'mode', mode: 'files' })}
        >
          {say('原文を編集', 'Edit files')}
        </Button>
        <Button
          variant={mode === 'restore' ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={mode === 'restore'}
          onClick={() => dispatch({ type: 'mode', mode: 'restore' })}
        >
          {say('以前の版に戻す', 'Restore an earlier version')}
        </Button>
      </fieldset>
      {mode === 'files' ? (
        <>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {say(
              '作業環境と検証は、運用者が許可したものから選びます。AI、認証、料金、許可の設定は、ここでは変更できません。',
              'Choose environments and checks from those the operator allows. AI, authentication, pricing, and permission settings cannot be changed here.',
            )}
          </p>
          {definitionFiles.map((file) => (
            <FileField key={file} id={id} file={file} settings={settings} state={state} dispatch={dispatch} />
          ))}
        </>
      ) : (
        <Restore id={id} settings={settings} state={state} dispatch={dispatch} />
      )}
      <Field
        id={`${id}-reason`}
        label={say('変更の理由', 'Reason for the change')}
        hint={say(
          'Git のコミットと PR に載ります。個人情報や認証情報は書かないでください。',
          'This appears in the Git commit and the PR. Do not include personal information or credentials.',
        )}
      >
        <Input
          id={`${id}-reason`}
          maxLength={240}
          autoComplete="off"
          value={reason}
          aria-describedby={`${id}-reason-hint`}
          onChange={(event) => dispatch({ type: 'reason', reason: event.target.value })}
        />
      </Field>
    </>
  );
}

function FileField({ id, file, settings, state, dispatch }: DraftProps & { file: DefinitionFile }) {
  const field = `${id}-${file}`;
  const withheld = settings.withheld?.[file];
  const missing = settings.files[file] === undefined && !withheld;
  const absent = say(
    '今はこのファイルがありません。書くと、新しく作る提案になります。',
    'This file does not exist yet. If you write something here, the proposal will create it.',
  );
  const latest = say(`最新の ${fileNames[file]}`, `Latest ${fileNames[file]}`);
  return (
    <div className="grid min-w-0 gap-3">
      {withheld ? (
        <Note
          title={say(
            `${fileNames[file]} は、原文を表示していません`,
            `The content of ${fileNames[file]} is not shown`,
          )}
        >
          <p>{withheld}</p>
          <p className="text-muted-foreground">
            {say(
              '下の欄が空のままなら、このファイルは変わりません。',
              'If you leave the field below empty, this file will not change.',
            )}
          </p>
        </Note>
      ) : null}
      <Field
        id={field}
        label={fileNames[file]}
        hint={missing ? sentences(fileHints[file], absent) : fileHints[file]}
      >
        <Textarea
          id={field}
          className="max-h-[45dvh] min-h-40 font-mono leading-6"
          spellCheck={false}
          autoCapitalize="off"
          value={fieldText(state.texts[file])}
          aria-describedby={`${field}-hint`}
          onChange={(event) => dispatch({ type: 'text', file, text: event.target.value })}
        />
      </Field>
      {state.conflicts.includes(file) ? (
        <details open className="min-w-0 border-y border-border py-3">
          <summary className={summaryClass}>{latest}</summary>
          <Scroll label={latest}>
            {withheld ??
              settings.files[file] ??
              say('最新の版には、このファイルがありません。', 'The latest version does not have this file.')}
          </Scroll>
        </details>
      ) : null}
    </div>
  );
}

function Restore({ id, settings: { history }, state, dispatch }: DraftProps) {
  if (!history.length)
    return (
      <p className="text-sm text-muted-foreground">
        {say(
          '戻せる版がありません。原文を編集してください。',
          'There are no versions to restore. Edit the files instead.',
        )}
      </p>
    );
  return (
    <Field
      id={`${id}-restore`}
      label={say('戻す版', 'Version to restore')}
      hint={say(
        '2 つのファイルを、選んだ版の内容にそろえます。その版になかったファイルは削除する提案になります。',
        'Both files will match the selected version. Files that did not exist in that version will be proposed for deletion.',
      )}
    >
      <select
        id={`${id}-restore`}
        className={selectClass}
        value={state.restore}
        aria-describedby={`${id}-restore-hint`}
        onChange={(event) => dispatch({ type: 'restore', commit: event.target.value })}
      >
        <option value="">{say('選んでください', 'Select a version')}</option>
        {history.map(({ at, commit, title }) => (
          <option key={commit} value={commit}>
            {`${dateOf(at)} · ${shortId(commit)} · ${title}`}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** 送る前に、送り先、影響、差分、Git に載る文の順に確かめてもらう。 */
export function Confirmation({ change, restoring }: { change: ProjectChange; restoring: boolean }) {
  const { body, branch, commit, concealed, diff, impacts, preview, title, url } = change;
  // 確認値がなければ送れないので、理由がなくても、送れるようには見せない。
  const unwritable =
    change.unwritable ??
    (preview
      ? ''
      : say(
          'このサービスから、この変更は提案できません。',
          'This change cannot be proposed from this service.',
        ));
  return (
    <>
      <section className="grid min-w-0 gap-2">
        <h4 className="text-sm font-medium">{say('提案先', 'Destination')}</h4>
        <Facts
          values={[
            [say('設定の Git', 'Settings repository'), url],
            [say('マージ先のブランチ', 'Target branch'), branch],
            [say('元にした版', 'Based on version'), shortId(commit, 12)],
          ]}
        />
        <p className="text-sm leading-relaxed text-muted-foreground">
          {say(
            '変えるのは、この Git にあるプロジェクトの設定だけです。作業対象のコードや、規約と知識の提案には影響しません。',
            'This changes only the project settings in this Git repository. It does not affect the code Sacty works on, or proposals for rules and knowledge.',
          )}
        </p>
      </section>
      <section className="grid min-w-0 gap-2">
        <h4 className="text-sm font-medium">{say('反映されると変わること', 'What changes once applied')}</h4>
        {impacts.length ? (
          <ul className="divide-y divide-border border-y border-border">
            {impacts.map((impact) => (
              <li
                key={`${impact.kind}-${impact.target ?? ''}-${impact.message}`}
                className="grid min-w-0 gap-1 py-3 text-sm leading-6 wrap-anywhere"
              >
                <span className="flex flex-wrap gap-2">
                  <Badge variant="outline">{impactLabel(impact)}</Badge>
                  {impact.needs ? <Badge variant="outline">{needLabel(impact)}</Badge> : null}
                </span>
                {impact.target ? (
                  <span className="font-medium">
                    {say('作業対象', 'Repository')} {impact.target}
                  </span>
                ) : null}
                <span>{impact.message}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm leading-6">
            {say(
              '使える対象や検証への影響は見つかりませんでした。内容は差分で確かめてください。',
              'No impact on available repositories or checks was found. Review the diff for details.',
            )}
          </p>
        )}
      </section>
      <section className="grid min-w-0 gap-2">
        <h4 className="text-sm font-medium">
          {diff === undefined ? say('変更後の全文', 'Full text after the change') : say('差分', 'Diff')}
        </h4>
        {diff === undefined ? <Concealed concealed={concealed} restoring={restoring} /> : <Diff>{diff}</Diff>}
      </section>
      <section className="grid min-w-0 gap-2">
        <h4 className="text-sm font-medium">
          {say('Git に載る題と本文', 'Title and description shown in Git')}
        </h4>
        <p className="text-sm font-medium wrap-anywhere">{title}</p>
        <Scroll label={say('PR の本文', 'PR description')}>{body}</Scroll>
      </section>
      {unwritable ? (
        <Note title={noPullTitle()}>
          <p>{unwritable}</p>
          <p className="text-muted-foreground">
            {say(
              '下のボタンで変更の内容を受け取り、プロジェクトの編集者が上の Git に反映してください。',
              'Download the change with the button below, and ask a project editor to apply it to the Git repository above.',
            )}
          </p>
        </Note>
      ) : (
        <p className="text-sm leading-relaxed text-muted-foreground">
          {say(
            'まだ書き込んでいません。確定すると、この内容でドラフト PR を作ります。マージされるまで、新しい依頼は今の設定を使います。受付済みの依頼は変わりません。依頼した人はこのサービスに記録し、Git には載せません。',
            'Nothing has been written yet. Confirming creates a draft PR with this content. New tasks use the current settings until it is merged, and tasks already accepted do not change. Who requested this is recorded in this service, not in Git.',
          )}
        </p>
      )}
    </>
  );
}

function Concealed({ concealed, restoring }: { concealed: ProjectChange['concealed']; restoring: boolean }) {
  if (!concealed)
    return (
      <p className="text-sm">
        {say(
          '差分を受け取れませんでした。編集に戻り、確認し直してください。',
          'The diff was not received. Go back to editing and review the change again.',
        )}
      </p>
    );
  return (
    <>
      <p className="text-sm leading-6 wrap-anywhere">{concealed.message}</p>
      {definitionFiles.map((file) => {
        const text = concealed.files[file];
        return text === undefined ? null : (
          <div key={file} className="grid min-w-0 gap-1">
            <p className="font-mono text-xs">{fileNames[file]}</p>
            <Scroll label={say(`変更後の ${fileNames[file]}`, `${fileNames[file]} after the change`)}>
              {text}
            </Scroll>
          </div>
        );
      })}
      {restoring ? (
        <p className="text-sm text-muted-foreground">
          {say(
            'ここにないファイルは、変わらないか、この変更で削除されます。',
            'Files not listed here either stay the same or are deleted by this change.',
          )}
        </p>
      ) : null}
    </>
  );
}

/** 長い文をキーボードでもスクロールできるようにする。 */
function Scroll({ label, children }: { label: string; children: string }) {
  return (
    <section
      aria-label={label}
      tabIndex={0}
      className="mt-2 max-h-[40dvh] min-w-0 overflow-y-auto rounded-lg border border-border px-3 py-2"
    >
      <Prose>{children}</Prose>
    </section>
  );
}
