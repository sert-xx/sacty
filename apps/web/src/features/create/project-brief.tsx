import { CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import type { ProjectPreview, RegisteredProject } from '@/lib/types';
import type { LostChoice } from './draft';
import { Section } from './fields';
import { type Targets, targetsOf } from './registered';
import type { ProjectLook } from './use-project';

interface ProjectBriefProps {
  entry: RegisteredProject;
  look: ProjectLook;
}

interface ProjectUpdateProps {
  look: ProjectLook;
  lost: LostChoice | null;
}

/** 選択欄より前に出すので、画面の外にあれば見える所まで動かす。関数を作り直さず、出した時だけ呼ばせる。 */
function bringIntoView(element: HTMLElement | null) {
  element?.scrollIntoView({ block: 'nearest' });
}

/** 確認した後の更新の知らせ。断られた理由、変更点、次の操作を、ここだけで伝える。 */
export function ProjectUpdate({ look: { changes, preview }, lost }: ProjectUpdateProps) {
  if (!preview || !changes.length) return null;
  const { commit, context } = preview;
  // 作業対象のほかは、閉じた欄の中にある。
  const place = lost?.field === 'target' ? '' : '「実行の設定・変更範囲」の';
  return (
    <div ref={bringIntoView} className="min-w-0 scroll-my-4">
      <Notice
        urgent
        title="確認した後に、プロジェクトの内容が更新されました"
        after={
          <p className="text-muted-foreground">
            今の版は、定義 <code className="font-mono">{commit.slice(0, 8)}</code>
            {context ? (
              <>
                、規約 <code className="font-mono">{context.digest.slice(0, 8)}</code>
              </>
            ) : null}{' '}
            です。更新後の規約は、「実行の設定・変更範囲」の「使う規約を確認」で読めます。
          </p>
        }
      >
        <Lines values={changes} />
        <p>
          {lost
            ? `入力は残しています。${lost.label} ${lost.name} の代わりに使うものを${place}「${lost.label}」で選び直してから、もう一度「依頼する」を押してください。`
            : '入力は残しています。変更点を確かめてから、もう一度「依頼する」を押してください。'}
        </p>
      </Notice>
    </div>
  );
}

/** Git で登録したプロジェクトの今の状態。依頼に影響することと、次にすることだけを示す。 */
export function ProjectBrief({ entry, look }: ProjectBriefProps) {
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
  return <Checked look={look} preview={look.preview} />;
}

function Checked({ look, preview }: { look: ProjectLook; preview: ProjectPreview }) {
  const { broken, readable, usable } = targetsOf(preview, true);
  const { warnings = [] } = preview;
  return (
    <div className="min-w-0 space-y-3">
      {preview.context_fault ? (
        <Notice alert title="規約を読めないため、まだ依頼できません" after={<Again look={look} />}>
          <p>{preview.context_fault.message}</p>
        </Notice>
      ) : null}
      {warnings.length ? (
        <Notice title="依頼の前に知っておくこと">
          <Lines values={warnings} />
        </Notice>
      ) : null}
      {usable.length || readable.length || broken.length ? null : (
        <p className="text-sm text-muted-foreground">
          このプロジェクトには作業対象の定義がないため、調査・企画・下書きを依頼できます。コードの変更には、プロジェクトの編集者による対象の定義が必要です。
        </p>
      )}
      {readable.length ? (
        <TargetReasons title="相談や調査だけに使える作業対象" targets={readable}>
          <p className="text-sm">
            作業対象に選ぶと、コードを読んで答えます。コードを変える依頼や点検には、次の対応が必要です。
          </p>
        </TargetReasons>
      ) : null}
      {broken.length ? <TargetReasons title="使えない作業対象" targets={broken} /> : null}
    </div>
  );
}

interface TargetReasonsProps {
  title: string;
  targets: Targets['broken'];
  children?: ReactNode;
}

function TargetReasons({ title, targets, children }: TargetReasonsProps) {
  return (
    <div className="border-b border-border">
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
    </div>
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
    <section className="min-w-0 space-y-3 text-sm leading-6">
      <h2 className="text-sm">依頼できるプロジェクトがありません</h2>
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

function Again({ look }: { look: ProjectLook }) {
  return (
    <Button variant="outline" size="sm" onClick={look.reload}>
      もう一度確認する
    </Button>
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
      className={`flex min-w-0 gap-2.5 border-l-2 bg-muted/40 px-3 py-2.5 text-sm leading-6 ${alert ? 'border-destructive' : 'border-amber-500'}`}
    >
      <CircleAlert
        aria-hidden="true"
        className={`mt-1 size-4 shrink-0 ${alert ? 'text-destructive' : 'text-amber-700'}`}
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
