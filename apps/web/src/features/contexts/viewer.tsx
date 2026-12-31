'use client';

import { useEffect, useId, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { GuidanceRecord } from '@/features/guidance';
import { layerPlace, skillText } from '@/features/guidance/model';
import { initialProject, projectLabel, projectNames, registration } from '@/lib/projects';
import {
  type ContextCatalog,
  type ContextItem,
  type ContextMaterial,
  type ContextVersion,
  contextNames,
  decisionProject,
  initialContext,
  type ProjectEntry,
  type Rule,
  type StageView,
  shortId,
  stageLabel,
  stageViews,
} from './model';
import { ErrorText, Field, Prose, selectClass } from './parts';
import { type ContextApi, describeFailure, readContext } from './requests';

interface Loaded {
  key: string;
  view?: ContextMaterial;
  error?: string;
}

interface ContextViewerProps {
  api: ContextApi;
  catalog: ContextCatalog;
  /** 設定の表示と共通の選択。空なら、まだ選んでいない。 */
  project: string;
  onProject: (name: string) => void;
}

export function ContextViewer({ api, catalog, project: pickedProject, onProject }: ContextViewerProps) {
  const id = useId();
  const projects = projectNames(catalog);
  const [pickedContext, setPickedContext] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const project = projects.includes(pickedProject) ? pickedProject : initialProject(catalog);
  const registered = registration(catalog, project);
  const context = initialContext(catalog, project, pickedContext);
  const key = JSON.stringify([project, context, attempt]);

  useEffect(() => {
    if (!context) return;
    const request = new AbortController();
    readContext(api, project, context, request.signal).then(
      (view) => {
        if (!request.signal.aborted) setLoaded({ key, view });
      },
      (error: unknown) => {
        if (!request.signal.aborted) setLoaded({ key, error: describeFailure(error, 'read').message });
      },
    );
    return () => request.abort();
  }, [api, project, context, key]);

  if (!projects.length)
    return (
      <p className="text-sm text-muted-foreground">
        登録されたプロジェクトがありません。登録の方法は「プロジェクトの設定」で確かめられます。
      </p>
    );

  // 選び直した直後に、前の規約を新しい選択の内容として見せない。
  const current = loaded?.key === key ? loaded : null;
  return (
    <div className="grid min-w-0 gap-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={`${id}-project`} label="プロジェクト">
          <select
            id={`${id}-project`}
            className={selectClass}
            value={project}
            onChange={(event) => onProject(event.target.value)}
          >
            {project ? null : <option value="">選んでください</option>}
            {projects.map((name) => (
              <option key={name} value={name}>
                {projectLabel(catalog, name)}
              </option>
            ))}
          </select>
          <p className="text-xs leading-relaxed wrap-anywhere text-muted-foreground">
            {registered ? registered.url : projectPlace(catalog.projects[project])}
          </p>
        </Field>
        {registered || !project ? null : (
          <Field id={`${id}-context`} label="規約">
            <select
              id={`${id}-context`}
              className={selectClass}
              value={context}
              disabled={!context}
              onChange={(event) => setPickedContext(event.target.value)}
            >
              {contextNames(catalog, project).map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </Field>
        )}
      </div>
      {!project ? (
        <p className="text-sm text-muted-foreground">
          プロジェクトを選ぶと、登録した Git から今の規約を読み込みます。
        </p>
      ) : registered?.fault ? (
        <ErrorText>{registered.fault.message}</ErrorText>
      ) : !context ? (
        <p className="text-sm text-muted-foreground">このプロジェクトで選べる規約がありません。</p>
      ) : !current ? (
        <p role="status" className="text-sm text-muted-foreground">
          規約を読み込んでいます…
        </p>
      ) : current.view ? (
        <ContextContent key={key} view={current.view} orchestrated={Boolean(catalog.orchestrator)} />
      ) : (
        <div className="grid justify-items-start gap-3">
          <ErrorText>{current.error ?? ''}</ErrorText>
          <Button variant="outline" onClick={() => setAttempt((count) => count + 1)}>
            読み直す
          </Button>
        </div>
      )}
    </div>
  );
}

function projectPlace(project: ProjectEntry | undefined): string {
  if (!project) return '';
  if (project.source === 'notes') return 'Git リポジトリを使わず、依頼文と資料だけを扱います。';
  return [project.github || 'ローカル Git', project.branch].filter(Boolean).join(' · ');
}

function ContextContent({ view, orchestrated }: { view: ContextMaterial; orchestrated: boolean }) {
  return (
    <div className="grid min-w-0 gap-6">
      <p className="text-xs text-muted-foreground">
        現在の規約 · <code className="font-mono">{shortId(view.digest)}</code>
      </p>
      {view.record ? (
        <GuidanceRecord material={view} />
      ) : (
        <Layers versions={view.versions ?? []} orchestrated={orchestrated} />
      )}
      <section className="grid min-w-0 gap-2">
        <h3 className="text-sm font-medium">工程ごとの内容</h3>
        <div className="divide-y divide-border border-y border-border">
          {stageViews(view, orchestrated).map((stage) => (
            <StageContent key={stage.stage} stage={stage} />
          ))}
        </div>
      </section>
    </div>
  );
}

function Layers({ versions, orchestrated }: { versions: ContextVersion[]; orchestrated: boolean }) {
  return (
    <section className="grid min-w-0 gap-2">
      <h3 className="text-sm font-medium">Git から継承する層</h3>
      {versions.length ? (
        <>
          <p className="text-xs leading-relaxed text-muted-foreground">
            上から順に読み込みます。後の層は、保護されていない同名のスキルや資料、rules/ の規約を置き換えます。
          </p>
          <ol className="divide-y divide-border border-y border-border">
            {versions.map((version, index) => (
              <li key={version.name} className="grid gap-1 py-3 text-sm wrap-anywhere">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">{index + 1}</span>
                  <span className="font-medium">{version.name}</span>
                  {version.stage ? (
                    <Badge variant="outline">{stageLabel(version.stage, orchestrated)}だけ</Badge>
                  ) : null}
                </span>
                <span className="text-xs text-muted-foreground">{layerPlace(version)}</span>
                <code className="font-mono text-xs text-muted-foreground">{version.commit}</code>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">この規約に Git の層はありません。</p>
      )}
    </section>
  );
}

function StageContent({ stage }: { stage: StageView }) {
  const counts = [`規約 ${stage.rules.length}`, `スキル ${stage.skills.length}`];
  if (stage.knowledge.length) counts.push(`資料 ${stage.knowledge.length}`);
  return (
    <details open={stage.stage === 'implement'} className="min-w-0 py-3">
      <summary className="cursor-pointer rounded-sm text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        {stage.label}
        <span className="ml-3 text-xs font-normal text-muted-foreground">{counts.join(' · ')}</span>
      </summary>
      <div className="grid min-w-0 gap-5 pt-4 pl-4">
        {stage.rules.map((rule, index) => (
          // 名前のない規約は同じ出典が重なることがあるため、読み込み順も使う。
          <RuleContent key={`${rule.source}-${index}`} rule={rule} />
        ))}
        {stage.references.length ? (
          <p className="text-xs wrap-anywhere text-muted-foreground">
            登録された参照 · {stage.references.join('、')}
          </p>
        ) : null}
        {stage.knowledge.map(([name, item]) => (
          <SkillContent key={name} label={knowledgeLabel(name, item)} item={item} />
        ))}
        {stage.skills.map(([name, item]) => (
          <SkillContent key={name} label={`スキル · ${name}`} item={item} />
        ))}
        {!stage.rules.length && !stage.skills.length && !stage.knowledge.length ? (
          <p className="text-sm text-muted-foreground">この工程に適用する規約はありません。</p>
        ) : null}
      </div>
    </details>
  );
}

function RuleContent({ rule }: { rule: Rule }) {
  return (
    <article className="grid min-w-0 gap-2">
      <h4 className="flex flex-wrap items-center gap-2 text-xs font-medium wrap-anywhere text-muted-foreground">
        {rule.source}
        {rule.locked ? <Badge variant="outline">保護</Badge> : null}
      </h4>
      <Prose>{rule.text}</Prose>
    </article>
  );
}

function knowledgeLabel(name: string, item: ContextItem): string {
  const project = decisionProject(item.source);
  return project ? `プロジェクトの決定 · ${project} · ${name}` : `参考知識 · ${name}`;
}

function SkillContent({ label, item }: { label: string; item: ContextItem }) {
  return (
    <details className="min-w-0">
      <summary className="cursor-pointer rounded-sm text-sm wrap-anywhere outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        {label}
        {item.locked ? (
          <Badge variant="outline" className="ml-2">
            保護
          </Badge>
        ) : null}
      </summary>
      <div className="grid min-w-0 gap-2 pt-3 pl-4">
        <p className="text-xs wrap-anywhere text-muted-foreground">{item.source}</p>
        <Prose>{skillText(item)}</Prose>
      </div>
    </details>
  );
}
