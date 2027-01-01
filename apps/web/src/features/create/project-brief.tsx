import { CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { guidanceNotice, joined } from '@/features/contexts/model';
import { say } from '@/lib/locale';
import type { ProjectPreview, RegisteredProject, TaskRow } from '@/lib/types';
import { describeRef, type LostChoice } from './draft';
import { Section } from './fields';
import { RegisteredContext } from './preview';
import { headline, type Targets, targetsOf } from './registered';
import type { ProjectLook } from './use-project';
import type { ShownLook } from './use-shown';

/** 畳まずに見せる変更点と注意の件数。残りは開くと読める。 */
const shownChanges = 3;
const shownWarnings = 2;

interface ProjectBriefProps {
  entry: RegisteredProject;
  look: ProjectLook;
  /** 使うスキルの補助ファイルを渡せない、今の実行先。空なら、そのまま使える。 */
  unfit: string;
  onChooseBackend: () => void;
  orchestrated: boolean;
}

interface ProjectUpdateProps {
  /** 設定に直接書いたプロジェクトでは、preview がない。 */
  look: Pick<ProjectLook, 'changes' | 'preview'>;
  lost: LostChoice | null;
}

/** 選択欄より前に出すので、画面の外にあれば見える所まで動かす。関数を作り直さず、出した時だけ呼ばせる。 */
function bringIntoView(element: HTMLElement | null) {
  element?.scrollIntoView({ block: 'nearest' });
}

/** 確認した後の更新の知らせ。断られた理由、変更点、次の操作を、ここだけで伝える。 */
export function ProjectUpdate({ look: { changes, preview }, lost }: ProjectUpdateProps) {
  if (!changes.length) return null;
  const rest = changes.slice(shownChanges);
  return (
    <div ref={bringIntoView} className="min-w-0 scroll-my-4">
      <Notice
        urgent
        title={say(
          '確認した後に、プロジェクトの内容、規約、実行先やイメージ、AI の送信先のどれかが更新されました',
          'The project, its rules, its backend or images, or the AI recipients changed after you checked them',
        )}
        after={preview ? <Editions preview={preview} /> : null}
      >
        <Lines values={changes.slice(0, shownChanges)} />
        {rest.length ? (
          <Fold summary={say(`ほかの変更点 ${rest.length} 件`, `Other changes: ${rest.length}`)}>
            <Lines values={rest} />
          </Fold>
        ) : null}
        <p>{lost ? replaceNote(lost) : confirmNote()}</p>
      </Notice>
    </div>
  );
}

const confirmNote = (): string =>
  say(
    '入力は残しています。変更点を確かめてから、もう一度「依頼する」を押してください。',
    'What you entered is kept. Check the changes, then select “Submit task” again.',
  );

/** 使えなくなったものを、どの欄で選び直すか。規約だけは閉じた欄の中にあるので、その欄の名前も添える。 */
function replaceNote({ field, label, name }: LostChoice): string {
  const inside = field === 'context';
  return say(
    `入力は残しています。${label} ${name} の代わりに使うものを${inside ? '「実行の設定・変更範囲」の' : ''}「${label}」で選び直してから、もう一度「依頼する」を押してください。`,
    `What you entered is kept. Choose a replacement for ${label.toLowerCase()} ${name} in “${label}”${inside ? ' under “Run settings and editable paths”' : ''}, then select “Submit task” again.`,
  );
}

function Editions({ preview: { commit, context } }: { preview: ProjectPreview }) {
  const definition = <code className="font-mono">{commit.slice(0, 8)}</code>;
  const rules = context && <code className="font-mono">{context.digest.slice(0, 8)}</code>;
  return (
    <p className="text-muted-foreground">
      {say(
        <>
          今の版は、定義 {definition}
          {rules ? <>、規約 {rules}</> : null} です。更新後の規約は、下の「使う規約を確認」で読めます。
        </>,
        <>
          Current versions: definition {definition}
          {rules ? <>, rules {rules}</> : null}. You can read the updated rules in “Review the rules in use”
          below.
        </>,
      )}
    </p>
  );
}

/** 設定に直接書いたプロジェクトで、断られた後に今の内容を読み直している間と、読めなかったときの案内。 */
export function ProjectReread({ look }: { look: Pick<ShownLook, 'failed' | 'loading' | 'reload'> }) {
  if (look.loading)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {say(
          'プロジェクトの今の設定を確認しています。終わるまで依頼できません。入力した内容は残っています。',
          'Checking the current project settings. You cannot submit until this is done. What you entered is kept.',
        )}
      </p>
    );
  if (!look.failed) return null;
  return (
    <Notice
      alert
      title={say(
        'プロジェクトの今の設定を確認できませんでした',
        'The current project settings could not be checked',
      )}
      after={<Again look={look} />}
    >
      <p className="text-muted-foreground">{keptNote()}</p>
    </Notice>
  );
}

const keptNote = (): string =>
  say(
    '書いた内容は残っています。確認できると依頼できます。',
    'What you wrote is kept. You can submit once the check succeeds.',
  );

/** Git で登録したプロジェクトの今の状態。依頼に影響することと、次にすることだけを示す。 */
export function ProjectBrief({ entry, look, ...rest }: ProjectBriefProps) {
  if (entry.fault)
    return (
      <Notice alert title={say('このプロジェクトは今は使えません', 'This project cannot be used right now')}>
        <p>{entry.fault.message}</p>
        <p className="text-muted-foreground">
          {say(
            '書いた内容は残っています。ほかのプロジェクトは、そのまま選べます。',
            'What you wrote is kept. You can still choose another project.',
          )}
        </p>
      </Notice>
    );
  if (look.loading)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {say(
          '登録した Git から、今の定義と規約を確認しています。確認中も入力を続けられます。',
          'Checking the current definition and rules in the registered Git repository. You can keep typing in the meantime.',
        )}
      </p>
    );
  if (!look.preview)
    return (
      <Notice
        alert
        title={say('プロジェクトを確認できませんでした', 'The project could not be checked')}
        after={<Again look={look} />}
      >
        <p>{look.error}</p>
        <p className="text-muted-foreground">{keptNote()}</p>
      </Notice>
    );
  return <Checked look={look} preview={look.preview} {...rest} />;
}

interface CheckedProps extends Omit<ProjectBriefProps, 'entry'> {
  preview: ProjectPreview;
}

/** 依頼を止めること、知っておくこと、読みたい人が開く内容の順に並べる。 */
function Checked({ look, preview, unfit, onChooseBackend, orchestrated }: CheckedProps) {
  const { broken, readable, usable } = targetsOf(preview, true);
  const { pack_backends: able = [], stops = [], warnings = [] } = preview;
  return (
    <div className="min-w-0 space-y-3">
      {preview.context_fault ? (
        <Notice
          alert
          title={say(
            '規約を読めないため、まだ依頼できません',
            'You cannot submit yet because the rules cannot be read',
          )}
          after={<Again look={look} />}
        >
          <p>{preview.context_fault.message}</p>
        </Notice>
      ) : null}
      {unfit ? (
        <Notice
          alert
          title={say(
            `実行先 ${unfit} では、相談も含めて依頼できません`,
            `Backend ${unfit} cannot accept any task, including consultation`,
          )}
          after={
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={onChooseBackend}>
                {say('実行先を選び直す', 'Choose another backend')}
              </Button>
              <Again look={look} />
            </div>
          }
        >
          <p>
            {say(
              `使うスキルに補助ファイルがあるためです。渡せる実行先は ${joined(able)} です。`,
              `This is because the skills in use have supporting files. Backends that can receive them: ${joined(able)}.`,
            )}
          </p>
        </Notice>
      ) : null}
      {stops.length ? <Stops look={look} stops={stops} /> : null}
      {warnings.length ? <Cautions warnings={warnings.map(guidanceNotice)} /> : null}
      {usable.length || readable.length || broken.length ? null : (
        <p className="text-sm text-muted-foreground">
          {say(
            'このプロジェクトには作業対象の定義がないため、調査・企画・下書きを依頼できます。コードの変更には、プロジェクトの編集者による対象の定義が必要です。',
            'This project defines no repository, so you can request research, planning, and drafts. To change code, a project editor needs to define a repository.',
          )}
        </p>
      )}
      <div className="border-b border-border">
        {readable.length ? (
          <TargetReasons
            title={say(
              `相談や調査だけに使える作業対象 ${readable.length} 件`,
              `Repositories for consultation and research only: ${readable.length}`,
            )}
            targets={readable}
          >
            <p className="text-sm">
              {say(
                '作業対象に選ぶと、コードを読んで答えます。コードを変える依頼や点検には、次の対応が必要です。',
                'If you choose one as the repository, its code is read to answer your request. Tasks that change code and checks need the following action first.',
              )}
            </p>
          </TargetReasons>
        ) : null}
        {broken.length ? (
          <TargetReasons
            title={say(
              `使えない作業対象 ${broken.length} 件`,
              `Repositories that cannot be used: ${broken.length}`,
            )}
            targets={broken}
          />
        ) : null}
        <RegisteredContext preview={preview} orchestrated={orchestrated} />
      </div>
    </div>
  );
}

/** 受け付けない依頼と、誰が何を直すか。直す人だけが要る理由は畳む。 */
function Stops({ look, stops }: { look: ProjectLook; stops: NonNullable<ProjectPreview['stops']> }) {
  const reasons = [...new Set(stops.flatMap((stop) => stop.reasons ?? []))];
  // 送信ボタンの近くの案内から、ここへフォーカスを移して読み直せるようにする。
  return (
    <div data-stops="" tabIndex={-1} className="min-w-0 scroll-my-4">
      <Notice
        title={say('今は受け付けない依頼があります', 'Some tasks are not accepted right now')}
        after={
          <>
            {reasons.length ? (
              <Fold summary={say('理由を読む', 'Read the reasons')}>
                <Lines values={reasons} />
              </Fold>
            ) : null}
            <Again look={look} />
          </>
        }
      >
        <Lines values={stops.map(({ message }) => message)} />
      </Notice>
    </div>
  );
}

/** 要点だけを見せる。全文を並べると、狭い画面で送信ボタンが押し流される。 */
function Cautions({ warnings }: { warnings: string[] }) {
  const points = warnings.slice(0, shownWarnings).map(headline);
  const whole = points.length === warnings.length && points.every((point, index) => point === warnings[index]);
  return (
    <Notice
      title={say(
        `依頼の前に知っておくこと ${warnings.length} 件`,
        `Things to know before you submit: ${warnings.length}`,
      )}
      after={
        whole ? null : (
          <Fold summary={say(`全文を読む（${warnings.length} 件）`, `Read the full text (${warnings.length})`)}>
            <Lines values={warnings} />
          </Fold>
        )
      }
    >
      <Lines values={points} />
    </Notice>
  );
}

interface TargetReasonsProps {
  /** 件数まで含む見出し。 */
  title: string;
  targets: Targets['broken'];
  children?: ReactNode;
}

function TargetReasons({ title, targets, children }: TargetReasonsProps) {
  return (
    <Section title={title} note={joined(targets.map(([name]) => name))}>
      {children}
      <dl className="space-y-3 text-sm wrap-anywhere">
        {targets.map(([name, fault]) => (
          <div key={name}>
            <dt className="font-medium">{name}</dt>
            <dd className="text-muted-foreground">{fault.message}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

/** 引き継ぐ成果のプロジェクトが、今の設定にないときの理由と、続ける方法。別の名前へ自動では替えない。 */
export function MissingOrigin({ project, onRelease }: { project: string; onRelease: () => void }) {
  return (
    <Notice
      alert
      title={say('この成果は、今は引き継げません', 'You cannot start a task from this result right now')}
      after={
        <Button variant="outline" size="sm" onClick={onRelease}>
          {say('成果を外してプロジェクトを選ぶ', 'Remove the result and choose a project')}
        </Button>
      }
    >
      <p>
        {say(
          `元のプロジェクト ${project} が、今の設定にありません。登録名が変わった場合も、前の名前の成果は引き継げません。`,
          `Its project, ${project}, is not in the current settings. Even if the project was only renamed, results under the old name cannot be carried over.`,
        )}
      </p>
      <p className="text-muted-foreground">
        {say('成果を外しても、書いた内容は残ります。', 'What you wrote is kept even if you remove the result.')}
      </p>
    </Notice>
  );
}

interface LostSourcesProps {
  refs: string[];
  /** 参照する成果の題名を引くための一覧。まだなければ空。 */
  rows: TaskRow[];
  onRelease: () => void;
}

/** 書いている間か離れている間に、参照を渡せない設定に替わったときの理由と、続ける方法。自動では外さない。 */
export function LostSources({ refs, rows, onRelease }: LostSourcesProps) {
  return (
    <Notice
      alert
      title={say(
        '参照する成果は、今の設定では使えません',
        'The referenced results cannot be used with the current settings',
      )}
      after={
        // 送信で止めたときに、ここへフォーカスを移す。
        <Button variant="outline" size="sm" name="refs" onClick={onRelease}>
          {say('参照を外して続ける', 'Remove references and continue')}
        </Button>
      }
    >
      <Lines values={refs.map((ref) => describeRef(rows, ref))} />
      <p>
        {say(
          '参照を残したままでは依頼できません。続けるには参照を外し、必要な内容を本文に書いてください。',
          'You cannot submit while these references remain. To continue, remove them and write what is needed in the request.',
        )}
      </p>
      <p className="text-muted-foreground">
        {say(
          '参照を外しても、書いた内容とほかの選択は残ります。',
          'What you wrote and your other choices are kept even if you remove the references.',
        )}
      </p>
    </Notice>
  );
}

/** どのプロジェクトも登録されていないときの案内。空のフォームを見せて、送信で初めて気付かせない。 */
export function NoProjects({ onCancel }: { onCancel?: () => void }) {
  return (
    <section className="mx-auto w-full max-w-3xl min-w-0 space-y-3 text-sm leading-6">
      <h1 className="text-xl">
        {say('依頼できるプロジェクトがありません', 'No projects are available for tasks')}
      </h1>
      <p>
        {say(
          '最初に、運用者がプロジェクトの名前と Git の URL を登録します。登録すると、ここから依頼できます。',
          'First, an operator registers a project name and its Git URL. After that, you can submit tasks here.',
        )}
      </p>
      <p className="text-muted-foreground">
        {say(
          '運用者でない場合は、使うリポジトリの URL を運用者に伝えてください。過去の依頼は一覧で確認できます。',
          'If you are not an operator, give your operator the URL of the repository you want to use. Past tasks are in the task list.',
        )}
      </p>
      {onCancel ? (
        <Button variant="outline" onClick={onCancel}>
          {say('戻る', 'Back')}
        </Button>
      ) : null}
    </section>
  );
}

function Again({ look }: { look: Pick<ProjectLook, 'reload'> }) {
  return (
    <Button variant="outline" size="sm" onClick={look.reload}>
      {say('もう一度確認する', 'Check again')}
    </Button>
  );
}

/** 案内の中で、続きを読みたい人だけが開く部分。 */
function Fold({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="min-w-0">
      <summary className="w-fit cursor-pointer rounded-sm py-1.5 text-muted-foreground">{summary}</summary>
      <div className="min-w-0 pt-1">{children}</div>
    </details>
  );
}

function Lines({ values }: { values: string[] }) {
  return (
    <ul className="list-disc space-y-1 pl-5 marker:text-muted-foreground">
      {/* 並べ替えも追加もしない。言語を切り替えたときは、同じ行の文だけが替わる。 */}
      {values.map((value, index) => (
        <li key={index}>{value}</li>
      ))}
    </ul>
  );
}

interface NoticeProps {
  title: string;
  /** 依頼を止める内容。赤で示し、すぐに読み上げる。 */
  alert?: boolean;
  /** 止める内容ではないが、送信への返事なので、すぐに読み上げる。 */
  urgent?: boolean;
  /** 自動では読み上げない、操作や補足。 */
  after?: ReactNode;
  children: ReactNode;
}

function Notice({ title, alert = false, urgent = alert, after, children }: NoticeProps) {
  return (
    <div
      className={`flex min-w-0 gap-2.5 border-l-2 bg-muted/40 px-3 py-2.5 text-sm leading-6 ${alert ? 'border-destructive' : 'border-warning'}`}
    >
      <CircleAlert
        aria-hidden="true"
        className={`mt-1 size-4 shrink-0 ${alert ? 'text-destructive' : 'text-warning'}`}
      />
      <div className="min-w-0 flex-1 space-y-1.5 wrap-anywhere">
        <div role={urgent ? 'alert' : 'status'} className="space-y-1.5">
          <p className="font-medium">{title}</p>
          {children}
        </div>
        {after}
      </div>
    </div>
  );
}
