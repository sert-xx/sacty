'use client';

import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { describeGuidance, guidanceOrigin } from '@/features/guidance/model';
import { Facts, Note } from '@/features/settings/parts';
import { read, say, text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import { registration } from '@/lib/projects';
import type { Catalog, CatalogProject, ProjectPreview, RegisteredProject } from '@/lib/types';
import { type ContextMaterial, counted, joined, shortId } from './model';
import {
  demoNote,
  draftNote,
  limitNote,
  localPlace,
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
const sentAlways = text(
  '依頼とその後のやり取り、規約、資料',
  'The task and its later messages, rules, and documents',
);

/** 複数の場所で使う見出しと案内。 */
const labels = {
  repository: text('作業対象', 'Repository'),
  sending: text('送信先と書き込み先', 'Where data is sent and written'),
  using: text('使う環境と規約', 'Environments and rules'),
  recipients: text('AI の送信先', 'AI recipients'),
  sent: text('AI に渡り得る内容', 'What the AI may receive'),
  pull: text('変更の PR', 'PR for changes'),
  readable: text('読み取る範囲', 'Readable paths'),
  editable: text('変更できる範囲', 'Editable paths'),
  allReadable: text('読み取る範囲の全体', 'All readable paths'),
  none: text('ありません', 'None'),
};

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
      <Section title={read(labels.repository)}>
        <Facts
          values={[
            [say('頼めること', 'What you can request'), projectUse(project, Boolean(catalog.orchestrator))],
            ...(notes
              ? []
              : ([
                  [say('コードを読む場所', 'Code source'), sourcePlace(project)],
                  [read(labels.readable), <Paths key="sources" values={source_paths} />],
                  [
                    read(labels.editable),
                    <Paths
                      key="allowed"
                      values={narrowed(allowed_paths, source_paths)}
                      whole={read(labels.allReadable)}
                    />,
                  ],
                ] as const)),
            ...(limits ? ([[say('変更の上限', 'Change limit'), limits]] as const) : []),
          ]}
        />
      </Section>
      <Section title={read(labels.sending)}>
        <Facts
          values={[
            [read(labels.recipients), receiverNote(catalog.recipients, demo)],
            ...(maySend(catalog.recipients, demo) ? ([[read(labels.sent), sentNote(notes)]] as const) : []),
            ...(notes ? [] : ([[read(labels.pull), pullNote(project)]] as const)),
            ...(pages.length ? ([[say('ページの反映先', 'Page destinations'), joined(pages)]] as const) : []),
          ]}
        />
        {demo === 'some' ? <Hint>{demoNote(Boolean(project.pr_first))}</Hint> : null}
      </Section>
      <Section title={say('利用できる機能', 'Available features')}>
        <Facts values={featureFacts(project.features)} />
        <Hint>{say('運用設定の projects で変更できます。', 'Edit projects in the operator settings.')}</Hint>
      </Section>
      <Section title={read(labels.using)}>
        <Facts
          values={[
            [say('実行先', 'Backend'), joined(backends) || read(labels.none)],
            [
              say('作業環境', 'Environment'),
              joined(environments) || say('実行先の標準の環境', 'The default environment of the backend'),
            ],
            [say('選べる規約', 'Available rules'), joined(contexts) || read(labels.none)],
          ]}
        />
      </Section>
      <Later />
    </div>
  );
}

/** notes は、コードを読まない、資料だけのプロジェクト。 */
function sentNote(notes: boolean): string {
  const always = read(sentAlways);
  return notes
    ? say(`${always}。`, `${always}.`)
    : say(`${always}と、読み取る範囲のコード。`, `${always}, plus code in the readable paths.`);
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
      <Note title={say('このプロジェクトは今は使えません', 'This project is currently unavailable')}>
        <p>{entry.fault.message}</p>
      </Note>
    );
  return (
    <div className="grid min-w-0 gap-6">
      {look.loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          {say(
            '登録した Git から、今の内容を読み込んでいます…',
            'Loading the current contents from the registered Git repository…',
          )}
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
              {say(
                '読み込んだ時点の Git の内容です。提案中の変更は、マージされるまで含みません。マージした後は「読み直す」で確かめられます。',
                'These are the Git contents at the time they were loaded. Proposed changes are not included until they are merged. After merging, use “Reload” to check them.',
              )}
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
          {say('読み直す', 'Reload')}
        </Button>
      </div>
    </div>
  );
}

function featureFacts(features: CatalogProject['features']) {
  const unavailable = say('未設定', 'Not configured');
  const enabled = say('有効', 'Enabled');
  return [
    [say('点検', 'Inspections'), joined(features?.inspections ?? []) || unavailable],
    [say('操作比較', 'Behavior comparison'), features?.comparison ? enabled : unavailable],
    [say('修正の引き継ぎ', 'Carry corrections forward'), features?.carry_corrections ? enabled : unavailable],
  ] as const;
}

function RegisteredFeatures({ preview, orchestrated }: { preview: ProjectPreview; orchestrated: boolean }) {
  const { definition, features = {}, pages = [], faults = {}, read_only = {} } = preview;
  const missing = (definition.pages ?? []).filter((name) => !pages.includes(name));
  return (
    <Section title={say('利用できる機能', 'Available features')}>
      <Facts
        values={[
          [say('ページの反映先', 'Page destinations'), joined(pages) || say('未設定', 'Not configured')],
        ]}
      />
      {missing.length ? (
        <Hint>
          {say(
            `運用設定にない反映先　${joined(missing)}`,
            `Destinations missing from operator settings — ${joined(missing)}`,
          )}
        </Hint>
      ) : null}
      {Object.entries(definition.targets).map(([name, target]) => {
        const granted = lookup(features, name);
        const blocked = lookup(faults, name) ?? lookup(read_only, name);
        return (
          <div key={name} className="grid min-w-0 gap-2 border-t pt-3">
            <div className="break-words text-sm font-medium">
              {name}
              {target.features ? ` · ${target.features}` : ''}
            </div>
            {blocked ? (
              <Hint>{blocked.message}</Hint>
            ) : (
              <Facts
                values={featureFacts(
                  granted ?? { inspections: [], comparison: false, carry_corrections: orchestrated },
                )}
              />
            )}
          </div>
        );
      })}
      <Hint>
        {say(
          'Git の repositories.yaml で対象ごとの features、sacty.project.yaml で pages を選びます。選べる名前と接続先は運用設定の git_access.features で管理します。',
          'Choose features per repository in repositories.yaml and pages in sacty.project.yaml. The operator manages names and destinations under git_access.features.',
        )}
      </Hint>
    </Section>
  );
}

function Checked({ catalog, preview }: { catalog: Catalog; preview: ProjectPreview }) {
  const { commit, context, context_fault, definition, recipients, stops = [], url, warnings = [] } = preview;
  const orchestrated = Boolean(catalog.orchestrator);
  const targets = targetViews(preview, orchestrated);
  const demo = previewDemo(catalog, preview);
  const reasons = [...new Set(stops.flatMap((stop) => stop.reasons ?? []))];
  return (
    <div className="grid min-w-0 gap-6">
      {context_fault ? (
        <Note
          title={say(
            '規約を読めないため、今は依頼できません',
            'Tasks cannot be submitted right now because the rules cannot be read',
          )}
        >
          <p>{context_fault.message}</p>
        </Note>
      ) : null}
      {stops.length ? (
        <Note title={say('今は受け付けない依頼があります', 'Some tasks are not accepted right now')}>
          <Lines values={stops.map(({ message }) => message)} />
          {reasons.length ? (
            <Fold summary={say('理由を読む', 'Read the reasons')}>
              <Lines values={reasons} />
            </Fold>
          ) : null}
        </Note>
      ) : null}
      <Section title={read(labels.repository)}>
        {targets.length ? (
          <ul className="divide-y divide-border border-y border-border">
            {targets.map((target) => (
              <Target key={target.name} target={target} open={targets.length === 1} />
            ))}
          </ul>
        ) : (
          <p className="text-sm leading-6">
            {orchestrated
              ? say(
                  'コードの作業対象の定義がありません。調査・企画・下書きは、対象がなくても選べます。',
                  'No code repositories are defined. You can still choose research, planning, or drafts without one.',
                )
              : say(
                  'コードの作業対象の定義がありません。対象が定義されるまで、開発は依頼できません。',
                  'No code repositories are defined. Development tasks cannot be submitted until one is defined.',
                )}
          </p>
        )}
      </Section>
      <RegisteredFeatures preview={preview} orchestrated={orchestrated} />
      <Section title={read(labels.sending)}>
        <Facts
          values={[
            [read(labels.recipients), receiverNote(recipients, demo)],
            ...(maySend(recipients, demo)
              ? ([
                  [
                    read(labels.sent),
                    say(
                      `${read(sentAlways)}。作業対象を使う依頼では、その対象の読み取る範囲のコードも渡ります。`,
                      `${read(sentAlways)}. For tasks that use a repository, code in its readable paths is also sent.`,
                    ),
                  ],
                ] as const)
              : []),
            ...(targets.some(({ place }) => place?.change)
              ? ([
                  [
                    read(labels.pull),
                    say(
                      '作業対象ごとに決まります。上の対象を開くと、宛先を確かめられます。',
                      'This depends on the repository. Open one above to check its destination.',
                    ),
                  ],
                ] as const)
              : []),
          ]}
        />
        {demo === 'some' ? (
          <Hint>{demoNote(targets.some(({ place }) => Boolean(place?.change?.pull)))}</Hint>
        ) : null}
      </Section>
      <Section title={read(labels.using)}>
        <Facts
          values={[
            [
              say('コードを変えない依頼の作業環境', 'Environment for tasks that do not change code'),
              definition.base_environment,
            ],
            [
              say('規約', 'Rules'),
              context ? guidanceNote(context) : say('今は読めません', 'Cannot be read right now'),
            ],
            [
              say('登録した Git', 'Registered Git'),
              <span key="origin">
                {url} · <code className="font-mono">{shortId(commit, 12)}</code>
              </span>,
            ],
          ]}
        />
        {warnings.length ? (
          <Fold
            summary={say(
              `知っておくこと ${warnings.length} 件`,
              counted(warnings.length, 'thing to know', 'things to know'),
            )}
          >
            <Lines values={warnings} />
          </Fold>
        ) : null}
      </Section>
    </div>
  );
}

/** 採用の記録がない形式では、件数を示さない。 */
function guidanceNote(context: ContextMaterial): string {
  const origin = guidanceOrigin(context);
  const guidance = describeGuidance(context);
  if (!guidance) return origin;
  const { rules, skills } = guidance;
  return say(
    `${origin}。規約 ${rules} 件、スキル ${skills} 件`,
    `${counted(rules, 'rule')}, ${counted(skills, 'skill')}. ${origin}`,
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
            {place.local ? localPlace() : place.repository} · {place.branch}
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
        ...(local
          ? ([
              [
                say('対象の URL', 'Repository URL'),
                say(
                  `${repository}（ここから直接は取得しません）`,
                  `${repository} (not fetched directly from here)`,
                ),
              ],
            ] as const)
          : []),
        [read(labels.readable), <Paths key="sources" values={sources} />],
        ...(change
          ? ([
              [
                read(labels.editable),
                <Paths key="allowed" values={change.allowed} whole={read(labels.allReadable)} />,
              ],
              [
                say('選べる作業環境', 'Available environments'),
                joined(change.environments) || say('画面からは確認できません', 'Cannot be confirmed here'),
              ],
              [
                read(labels.pull),
                change.pull
                  ? draftNote(change.pull)
                  : say(
                      '今の設定では自動で作りません。',
                      'Not created automatically with the current settings.',
                    ),
              ],
            ] as const)
          : ([[read(labels.editable), say('コードは変更できません', 'Code cannot be changed')]] as const)),
      ]}
    />
  );
}

function Paths({
  values,
  whole = say('リポジトリ全体', 'The entire repository'),
}: {
  values: string[];
  whole?: string;
}) {
  const rest = values.slice(shownPaths);
  return (
    <>
      {joined(values.slice(0, shownPaths)) || whole}
      {rest.length ? (
        <Fold summary={say(`ほか ${rest.length} 件`, `${rest.length} more`)}>{joined(rest)}</Fold>
      ) : null}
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
  return (
    <Hint>
      {say(
        '許可と接続は、依頼の受付と書き込みの前に改めて確かめます。',
        'Permissions and connections are checked again before a task is accepted and before anything is written.',
      )}
    </Hint>
  );
}
