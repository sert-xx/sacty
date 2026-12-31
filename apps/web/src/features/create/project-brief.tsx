import { CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import type { ProjectPreview, RegisteredProject } from '@/lib/types';
import type { LostChoice } from './draft';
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
  // 作業対象のほかは、閉じた欄の中にある。
  const place = lost?.field === 'target' ? '' : '「実行の設定・変更範囲」の';
  const rest = changes.slice(shownChanges);
  return (
    <div ref={bringIntoView} className="min-w-0 scroll-my-4">
      <Notice
        urgent
        title="確認した後に、プロジェクトの内容か AI の送信先が更新されました"
        after={preview ? <Editions preview={preview} /> : null}
      >
        <Lines values={changes.slice(0, shownChanges)} />
        {rest.length ? (
          <Fold summary={`ほかの変更点 ${rest.length} 件`}>
            <Lines values={rest} />
          </Fold>
        ) : null}
        <p>
          {lost
            ? `入力は残しています。${lost.label} ${lost.name} の代わりに使うものを${place}「${lost.label}」で選び直してから、もう一度「依頼する」を押してください。`
            : '入力は残しています。変更点を確かめてから、もう一度「依頼する」を押してください。'}
        </p>
      </Notice>
    </div>
  );
}

function Editions({ preview: { commit, context } }: { preview: ProjectPreview }) {
  return (
    <p className="text-muted-foreground">
      今の版は、定義 <code className="font-mono">{commit.slice(0, 8)}</code>
      {context ? (
        <>
          、規約 <code className="font-mono">{context.digest.slice(0, 8)}</code>
        </>
      ) : null}{' '}
      です。更新後の規約は、下の「使う規約を確認」で読めます。
    </p>
  );
}

/** 設定に直接書いたプロジェクトで、断られた後に今の内容を読み直している間と、読めなかったときの案内。 */
export function ProjectReread({ look }: { look: Pick<ShownLook, 'failed' | 'loading' | 'reload'> }) {
  if (look.loading)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        プロジェクトの今の設定を確認しています。終わるまで依頼できません。入力した内容は残っています。
      </p>
    );
  if (!look.failed) return null;
  return (
    <Notice alert title="プロジェクトの今の設定を確認できませんでした" after={<Again look={look} />}>
      <p className="text-muted-foreground">書いた内容は残っています。確認できると依頼できます。</p>
    </Notice>
  );
}

/** Git で登録したプロジェクトの今の状態。依頼に影響することと、次にすることだけを示す。 */
export function ProjectBrief({ entry, look, ...rest }: ProjectBriefProps) {
  if (entry.fault)
    return (
      <Notice alert title="このプロジェクトは今は使えません">
        <p>{entry.fault.message}</p>
        <p className="text-muted-foreground">
          書いた内容は残っています。ほかのプロジェクトは、そのまま選べます。
        </p>
      </Notice>
    );
  if (look.loading)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        登録した Git から、今の定義と規約を確認しています。確認中も入力を続けられます。
      </p>
    );
  if (!look.preview)
    return (
      <Notice alert title="プロジェクトを確認できませんでした" after={<Again look={look} />}>
        <p>{look.error}</p>
        <p className="text-muted-foreground">書いた内容は残っています。確認できると依頼できます。</p>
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
        <Notice alert title="規約を読めないため、まだ依頼できません" after={<Again look={look} />}>
          <p>{preview.context_fault.message}</p>
        </Notice>
      ) : null}
      {unfit ? (
        <Notice
          alert
          title={`実行先 ${unfit} では、相談も含めて依頼できません`}
          after={
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={onChooseBackend}>
                実行先を選び直す
              </Button>
              <Again look={look} />
            </div>
          }
        >
          <p>使うスキルに補助ファイルがあるためです。渡せる実行先は {able.join('、')} です。</p>
        </Notice>
      ) : null}
      {stops.length ? <Stops look={look} stops={stops} /> : null}
      {warnings.length ? <Cautions warnings={warnings} /> : null}
      {usable.length || readable.length || broken.length ? null : (
        <p className="text-sm text-muted-foreground">
          このプロジェクトには作業対象の定義がないため、調査・企画・下書きを依頼できます。コードの変更には、プロジェクトの編集者による対象の定義が必要です。
        </p>
      )}
      <div className="border-b border-border">
        {readable.length ? (
          <TargetReasons title="相談や調査だけに使える作業対象" targets={readable}>
            <p className="text-sm">
              作業対象に選ぶと、コードを読んで答えます。コードを変える依頼や点検には、次の対応が必要です。
            </p>
          </TargetReasons>
        ) : null}
        {broken.length ? <TargetReasons title="使えない作業対象" targets={broken} /> : null}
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
        title="今は受け付けない依頼があります"
        after={
          <>
            {reasons.length ? (
              <Fold summary="理由を読む">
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
      title={`依頼の前に知っておくこと ${warnings.length} 件`}
      after={
        whole ? null : (
          <Fold summary={`全文を読む（${warnings.length} 件）`}>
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
  title: string;
  targets: Targets['broken'];
  children?: ReactNode;
}

function TargetReasons({ title, targets, children }: TargetReasonsProps) {
  return (
    <Section title={`${title} ${targets.length} 件`} note={targets.map(([name]) => name).join('、')}>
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
      title="この成果は、今は引き継げません"
      after={
        <Button variant="outline" size="sm" onClick={onRelease}>
          成果を外してプロジェクトを選ぶ
        </Button>
      }
    >
      <p>
        元のプロジェクト {project}{' '}
        が、今の設定にありません。登録名が変わった場合も、前の名前の成果は引き継げません。
      </p>
      <p className="text-muted-foreground">成果を外しても、書いた内容は残ります。</p>
    </Notice>
  );
}

/** どのプロジェクトも登録されていないときの案内。空のフォームを見せて、送信で初めて気付かせない。 */
export function NoProjects({ onCancel }: { onCancel?: () => void }) {
  return (
    <section className="mx-auto w-full max-w-3xl min-w-0 space-y-3 text-sm leading-6">
      <h1 className="text-xl">依頼できるプロジェクトがありません</h1>
      <p>最初に、運用者がプロジェクトの名前と Git の URL を登録します。登録すると、ここから依頼できます。</p>
      <p className="text-muted-foreground">
        運用者でない場合は、使うリポジトリの URL を運用者に伝えてください。過去の依頼は一覧で確認できます。
      </p>
      {onCancel ? (
        <Button variant="outline" onClick={onCancel}>
          戻る
        </Button>
      ) : null}
    </section>
  );
}

function Again({ look }: { look: Pick<ProjectLook, 'reload'> }) {
  return (
    <Button variant="outline" size="sm" onClick={look.reload}>
      もう一度確認する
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
      {values.map((value) => (
        <li key={value}>{value}</li>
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
