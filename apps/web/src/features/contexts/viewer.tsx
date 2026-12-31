'use client';

import { useEffect, useId, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { GuidanceRecord } from '@/features/guidance';
import { layerPlace, skillText } from '@/features/guidance/model';
import { say } from '@/lib/locale';
import { registration } from '@/lib/projects';
import {
  type ContextCatalog,
  type ContextItem,
  type ContextMaterial,
  type ContextVersion,
  contextNames,
  counted,
  decisionProject,
  initialContext,
  joined,
  type Rule,
  type StageView,
  shortId,
  stageLabel,
  stageViews,
} from './model';
import { ErrorText, Field, Prose, selectClass } from './parts';
import { type ContextApi, describeFailure, type Failure, readContext } from './requests';

interface Loaded {
  key: string;
  view?: ContextMaterial;
  failure?: Failure;
}

interface ContextViewerProps {
  api: ContextApi;
  catalog: ContextCatalog;
  /** 概要と共通の選択。今の設定にある名前だけを受け取る。 */
  project: string;
  /** 進むと読み直す。保存を待つ間にこの表示へ移っても、保存前の規約を残さない。 */
  version: number;
}

export function ContextViewer({ api, catalog, project, version }: ContextViewerProps) {
  const id = useId();
  const [pickedContext, setPickedContext] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const registered = registration(catalog, project);
  const context = initialContext(catalog, project, pickedContext);
  const key = JSON.stringify([project, context, version, attempt]);

  useEffect(() => {
    if (!context) return;
    const request = new AbortController();
    readContext(api, project, context, request.signal).then(
      (view) => {
        if (!request.signal.aborted) setLoaded({ key, view });
      },
      (error: unknown) => {
        if (!request.signal.aborted) setLoaded({ key, failure: describeFailure(error, 'read') });
      },
    );
    return () => request.abort();
  }, [api, project, context, key]);

  // 選び直した直後に、前の規約を新しい選択の内容として見せない。
  const current = loaded?.key === key ? loaded : null;
  return (
    <div className="grid min-w-0 gap-6">
      {registered || !context ? null : (
        <Field id={`${id}-context`} label={say('規約', 'Rules')}>
          <select
            id={`${id}-context`}
            className={selectClass}
            value={context}
            onChange={(event) => setPickedContext(event.target.value)}
          >
            {contextNames(catalog, project).map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </Field>
      )}
      {registered?.fault ? (
        <ErrorText>{registered.fault.message}</ErrorText>
      ) : !context ? (
        <p className="text-sm text-muted-foreground">
          {say(
            'このプロジェクトで選べる規約がありません。',
            'No rules are available to select for this project.',
          )}
        </p>
      ) : !current ? (
        <p role="status" className="text-sm text-muted-foreground">
          {say('規約を読み込んでいます…', 'Loading rules…')}
        </p>
      ) : current.view ? (
        <ContextContent key={key} view={current.view} orchestrated={Boolean(catalog.orchestrator)} />
      ) : (
        <div className="grid justify-items-start gap-3">
          <ErrorText>{current.failure?.message ?? ''}</ErrorText>
          <Button variant="outline" onClick={() => setAttempt((count) => count + 1)}>
            {say('読み直す', 'Reload')}
          </Button>
        </div>
      )}
    </div>
  );
}

function ContextContent({ view, orchestrated }: { view: ContextMaterial; orchestrated: boolean }) {
  return (
    <div className="grid min-w-0 gap-6">
      <p className="text-xs text-muted-foreground">
        {say('現在の規約', 'Current rules')} · <code className="font-mono">{shortId(view.digest)}</code>
      </p>
      {view.record ? (
        <GuidanceRecord material={view} />
      ) : (
        <Layers versions={view.versions ?? []} orchestrated={orchestrated} />
      )}
      <section className="grid min-w-0 gap-2">
        <h3 className="text-sm font-medium">{say('工程ごとの内容', 'Contents by stage')}</h3>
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
      <h3 className="text-sm font-medium">{say('Git から継承する層', 'Layers inherited from Git')}</h3>
      {versions.length ? (
        <>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {say(
              '上から順に読み込みます。後の層は、保護されていない同名のスキルや資料、rules/ の規約を置き換えます。',
              'Layers load from top to bottom. A later layer replaces skills, documents, and rules in rules/ that have the same name and are not protected.',
            )}
          </p>
          <ol className="divide-y divide-border border-y border-border">
            {versions.map((version, index) => (
              <li key={version.name} className="grid gap-1 py-3 text-sm wrap-anywhere">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">{index + 1}</span>
                  <span className="font-medium">{version.name}</span>
                  {version.stage ? (
                    <Badge variant="outline">{onlyFor(stageLabel(version.stage, orchestrated))}</Badge>
                  ) : null}
                </span>
                <span className="text-xs text-muted-foreground">{layerPlace(version)}</span>
                <code className="font-mono text-xs text-muted-foreground">{version.commit}</code>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {say('この規約に Git の層はありません。', 'These rules have no Git layers.')}
        </p>
      )}
    </section>
  );
}

const onlyFor = (stage: string): string => say(`${stage}だけ`, `${stage} only`);

function StageContent({ stage }: { stage: StageView }) {
  const [rules, skills, documents] = [stage.rules.length, stage.skills.length, stage.knowledge.length];
  const counts = [
    say(`規約 ${rules}`, counted(rules, 'rule')),
    say(`スキル ${skills}`, counted(skills, 'skill')),
  ];
  if (documents) counts.push(say(`資料 ${documents}`, counted(documents, 'document')));
  return (
    <details open={stage.stage === 'implement'} className="min-w-0 py-3">
      <summary className="cursor-pointer rounded-sm text-sm font-medium">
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
            {say('登録された参照', 'Registered references')} · {joined(stage.references)}
          </p>
        ) : null}
        {stage.knowledge.map(([name, item]) => (
          <SkillContent key={name} label={knowledgeLabel(name, item)} item={item} />
        ))}
        {stage.skills.map(([name, item]) => (
          <SkillContent key={name} label={`${say('スキル', 'Skill')} · ${name}`} item={item} />
        ))}
        {!rules && !skills && !documents ? (
          <p className="text-sm text-muted-foreground">
            {say('この工程に適用する規約はありません。', 'No rules apply to this stage.')}
          </p>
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
        {rule.locked ? <Badge variant="outline">{say('保護', 'Protected')}</Badge> : null}
      </h4>
      <Prose>{rule.text}</Prose>
    </article>
  );
}

function knowledgeLabel(name: string, item: ContextItem): string {
  const project = decisionProject(item.source);
  return project
    ? `${say('プロジェクトの決定', 'Project decision')} · ${project} · ${name}`
    : `${say('参考知識', 'Reference document')} · ${name}`;
}

function SkillContent({ label, item }: { label: string; item: ContextItem }) {
  return (
    <details className="min-w-0">
      <summary className="cursor-pointer rounded-sm text-sm wrap-anywhere">
        {label}
        {item.locked ? (
          <Badge variant="outline" className="ml-2">
            {say('保護', 'Protected')}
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
