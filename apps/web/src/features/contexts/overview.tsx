'use client';

import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { describeGuidance, guidanceOrigin } from '@/features/guidance/model';
import { Facts, Note } from '@/features/settings/parts';
import { lookup } from '@/lib/lookup';
import { registration } from '@/lib/projects';
import type { Catalog, CatalogProject, ProjectPreview, RegisteredProject } from '@/lib/types';
import { shortId } from './model';
import {
  demoNote,
  draftNote,
  limitNote,
  maySend,
  narrowed,
  previewDemo,
  projectDemo,
  projectUse,
  pullNote,
  receiverNote,
  sourcePlace,
  type TargetPlace,
  type TargetView,
  targetViews,
} from './overview-model';
import { ErrorText } from './parts';
import type { PreviewLook } from './use-preview';

/** 畳まずに並べるパスの件数。 */
const shownPaths = 5;

/** どの依頼でも AI に渡り得る内容。回答や修正の指示も含む。 */
const sentAlways = '依頼とその後のやり取り、規約、資料';

const summaryClass = 'cursor-pointer rounded-sm text-sm wrap-anywhere';

export interface ProjectOverviewProps {
  catalog: Catalog;
  project: string;
  /** Git で登録したプロジェクトだけが使う、今の内容の読み取り。 */
  look: PreviewLook;
}

/** 依頼の前に確かめたいこと。どこを読み、何をどこへ送り、どこに書き込むかの順に示す。 */
export function ProjectOverview({ catalog, project, look }: ProjectOverviewProps) {
  const entry = registration(catalog, project);
  if (entry) return <Registered catalog={catalog} entry={entry} look={look} />;
  const direct = lookup(catalog.projects, project);
  return direct ? <Direct catalog={catalog} project={direct} /> : null;
}

function Direct({ catalog, project }: { catalog: Catalog; project: CatalogProject }) {
  const { allowed_paths, backends, contexts, environments, pages, source, source_paths } = project;
  const notes = source === 'notes';
  const limits = limitNote(project);
  const demo = projectDemo(catalog, project);
  return (
    <div className="grid min-w-0 gap-6">
      <Section title="作業対象">
        <Facts
          values={[
            ['頼めること', projectUse(project, Boolean(catalog.orchestrator))],
            ...(notes
              ? []
              : ([
                  ['コードを読む場所', sourcePlace(project)],
                  ['読み取る範囲', <Paths key="sources" values={source_paths} />],
                  [
                    '変更できる範囲',
                    <Paths
                      key="allowed"
                      values={narrowed(allowed_paths, source_paths)}
                      whole="読み取る範囲の全体"
                    />,
                  ],
                ] as const)),
            ...(limits ? ([['変更の上限', limits]] as const) : []),
          ]}
        />
      </Section>
      <Section title="送信先と書き込み先">
        <Facts
          values={[
            ['AI の送信先', receiverNote(catalog.recipients, demo)],
            ...(maySend(catalog.recipients, demo)
              ? ([
                  ['AI に渡り得る内容', notes ? `${sentAlways}。` : `${sentAlways}と、読み取る範囲のコード。`],
                ] as const)
              : []),
            ...(notes ? [] : ([['変更の PR', pullNote(project)]] as const)),
            ...(pages.length ? ([['ページの反映先', pages.join('、')]] as const) : []),
          ]}
        />
        {demo === 'some' ? <Hint>{demoNote}</Hint> : null}
      </Section>
      <Section title="使う環境と規約">
        <Facts
          values={[
            ['実行先', backends.join('、') || 'ありません'],
            ['作業環境', environments.join('、') || '実行先の標準の環境'],
            ['選べる規約', contexts.join('、') || 'ありません'],
          ]}
        />
      </Section>
      <Later />
    </div>
  );
}

interface RegisteredProps {
  catalog: Catalog;
  entry: RegisteredProject;
  look: PreviewLook;
}

function Registered({ catalog, entry, look }: RegisteredProps) {
  // 許可されていない登録では、Git の場所も作業先のように見せない。
  if (entry.fault)
    return (
      <Note title="このプロジェクトは今は使えません">
        <p>{entry.fault.message}</p>
      </Note>
    );
  return (
    <div className="grid min-w-0 gap-6">
      {look.loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          登録した Git から、今の内容を読み込んでいます…
        </p>
      ) : look.preview ? (
        <Checked catalog={catalog} preview={look.preview} />
      ) : (
        <ErrorText>{look.error ?? ''}</ErrorText>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {look.preview ? (
          <div className="grid min-w-0 gap-1">
            <Hint>
              読み込んだ時点の Git
              の内容です。提案中の変更は、マージされるまで含みません。マージした後は「読み直す」で確かめられます。
            </Hint>
            <Later />
          </div>
        ) : null}
        {/* 読み直す間も残し、押した人のフォーカスを失わせない。 */}
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          aria-disabled={look.loading}
          onClick={() => {
            if (!look.loading) look.reload();
          }}
        >
          読み直す
        </Button>
      </div>
    </div>
  );
}

function Checked({ catalog, preview }: { catalog: Catalog; preview: ProjectPreview }) {
  const { commit, context, context_fault, definition, recipients, stops = [], url, warnings = [] } = preview;
  const orchestrated = Boolean(catalog.orchestrator);
  const targets = targetViews(preview, orchestrated);
  const demo = previewDemo(catalog, preview);
  const guidance = context && describeGuidance(context);
  const counts = guidance ? `。規約 ${guidance.rules} 件、スキル ${guidance.skills} 件` : '';
  const reasons = [...new Set(stops.flatMap((stop) => stop.reasons ?? []))];
  return (
    <div className="grid min-w-0 gap-6">
      {context_fault ? (
        <Note title="規約を読めないため、今は依頼できません">
          <p>{context_fault.message}</p>
        </Note>
      ) : null}
      {stops.length ? (
        <Note title="今は受け付けない依頼があります">
          <Lines values={stops.map(({ message }) => message)} />
          {reasons.length ? (
            <Fold summary="理由を読む">
              <Lines values={reasons} />
            </Fold>
          ) : null}
        </Note>
      ) : null}
      <Section title="作業対象">
        {targets.length ? (
          <ul className="divide-y divide-border border-y border-border">
            {targets.map((target) => (
              <Target key={target.name} target={target} open={targets.length === 1} />
            ))}
          </ul>
        ) : (
          <p className="text-sm leading-6">
            コードの作業対象の定義がありません。
            {orchestrated
              ? '調査・企画・下書きは、対象がなくても選べます。'
              : '対象が定義されるまで、開発は依頼できません。'}
          </p>
        )}
      </Section>
      <Section title="送信先と書き込み先">
        <Facts
          values={[
            ['AI の送信先', receiverNote(recipients, demo)],
            ...(maySend(recipients, demo)
              ? ([
                  [
                    'AI に渡り得る内容',
                    `${sentAlways}。作業対象を使う依頼では、その対象の読み取る範囲のコードも渡ります。`,
                  ],
                ] as const)
              : []),
            ...(targets.some(({ place }) => place?.change)
              ? ([['変更の PR', '作業対象ごとに決まります。上の対象を開くと、宛先を確かめられます。']] as const)
              : []),
          ]}
        />
        {demo === 'some' ? <Hint>{demoNote}</Hint> : null}
      </Section>
      <Section title="使う環境と規約">
        <Facts
          values={[
            ['コードを変えない依頼の作業環境', definition.base_environment],
            ['規約', context ? `${guidanceOrigin(context)}${counts}` : '今は読めません'],
            [
              '登録した Git',
              <span key="origin">
                {url} · <code className="font-mono">{shortId(commit, 12)}</code>
              </span>,
            ],
          ]}
        />
        {warnings.length ? (
          <Fold summary={`知っておくこと ${warnings.length} 件`}>
            <Lines values={warnings} />
          </Fold>
        ) : null}
      </Section>
    </div>
  );
}

function Target({ target: { name, place, reason, use }, open }: { target: TargetView; open: boolean }) {
  return (
    <li className="grid min-w-0 gap-1 py-3 text-sm leading-6 wrap-anywhere">
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{name}</span>
        {use ? <Badge variant="outline">{use}</Badge> : null}
      </p>
      {reason ? <p className="text-muted-foreground">{reason}</p> : null}
      {place ? (
        <details open={open} className="min-w-0">
          <summary className={summaryClass}>
            {place.local ? 'サービス側のローカル Git' : place.repository} · {place.branch}
          </summary>
          <div className="pt-2">
            <Place place={place} />
          </div>
        </details>
      ) : null}
    </li>
  );
}

function Place({ place: { change, local, repository, sources } }: { place: TargetPlace }) {
  return (
    <Facts
      values={[
        // 取得元は見出しに出る。対象の URL を取得元と取り違えないよう、役割を分けて示す。
        ...(local ? ([['対象の URL', `${repository}（ここから直接は取得しません）`]] as const) : []),
        ['読み取る範囲', <Paths key="sources" values={sources} />],
        ...(change
          ? ([
              ['変更できる範囲', <Paths key="allowed" values={change.allowed} whole="読み取る範囲の全体" />],
              ['選べる作業環境', change.environments.join('、') || '画面からは確認できません'],
              ['変更の PR', change.pull ? draftNote(change.pull) : '今の設定では自動で作りません。'],
            ] as const)
          : ([['変更できる範囲', 'コードは変更できません']] as const)),
      ]}
    />
  );
}

function Paths({ values, whole = 'リポジトリ全体' }: { values: string[]; whole?: string }) {
  const rest = values.slice(shownPaths);
  return (
    <>
      {values.slice(0, shownPaths).join('、') || whole}
      {rest.length ? <Fold summary={`ほか ${rest.length} 件`}>{rest.join('、')}</Fold> : null}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid min-w-0 gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

function Fold({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="min-w-0 text-sm leading-6 wrap-anywhere">
      <summary className={`${summaryClass} w-fit text-muted-foreground`}>{summary}</summary>
      <div className="pt-1">{children}</div>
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

function Hint({ children }: { children: string }) {
  return <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>;
}

/** 設定の表示を、許可や接続の確認が済んだものと取り違えさせない。 */
function Later() {
  return <Hint>許可と接続は、依頼の受付と書き込みの前に改めて確かめます。</Hint>;
}
