'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { GuidanceRecord } from '@/features/guidance';
import {
  describeGuidance,
  groupStages,
  guidanceOrigin,
  layerPlace,
  skillText,
} from '@/features/guidance/model';
import type { Api } from '@/lib/api';
import type {
  ContextItem,
  ContextMaterial,
  ProjectPreview,
  Stage,
  StageMaterial,
  Survey,
  ToolNeed,
} from '@/lib/types';
import { messageOf, surveyPath } from './draft';
import { Section } from './fields';

interface ContextPreviewProps {
  api: Api;
  project: string;
  context: string;
  orchestrated: boolean;
}

interface Loaded {
  path: string;
  material?: ContextMaterial;
  error?: string;
}

/** 選んだ規約の現在の原文。開いたときだけ読み込む。 */
export function ContextPreview({ api, project, context, orchestrated }: ContextPreviewProps) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const path =
    project && context
      ? `/api/contexts/${encodeURIComponent(context)}?project=${encodeURIComponent(project)}`
      : '';

  useEffect(() => {
    if (!open || !path) return;
    const request = new AbortController();
    api.get<ContextMaterial>(path, { signal: request.signal }).then(
      (material) => {
        if (!request.signal.aborted) setLoaded({ path, material });
      },
      (error: unknown) => {
        if (!request.signal.aborted) setLoaded({ path, error: messageOf(error) });
      },
    );
    return () => request.abort();
  }, [api, open, path]);

  // 選び直した直後に、前の規約を新しい選択の内容として見せない。
  const current = loaded?.path === path ? loaded : null;
  return (
    <Section title="選択した規約を確認" note={context} onOpenChange={setOpen}>
      {!path ? (
        <p className="text-sm text-muted-foreground">
          作業環境に応じて規約を選びます。ここで規約を指定すると原文を確認できます。
        </p>
      ) : current?.error ? (
        <p role="alert" className="text-sm wrap-anywhere text-destructive">
          {current.error}
        </p>
      ) : current?.material ? (
        <Material material={current.material} orchestrated={orchestrated} />
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          規約を読み込んでいます…
        </p>
      )}
    </Section>
  );
}

/** 登録したプロジェクトの規約。確認で読んだ内容をそのまま使い、もう一度は読み込まない。 */
export function RegisteredContext({
  preview,
  orchestrated,
}: {
  preview: ProjectPreview;
  orchestrated: boolean;
}) {
  const { commit, context, definition, url } = preview;
  const guidance = context && describeGuidance(context);
  // 閉じたままでも、規約が効くかどうかの見当が付くようにする。
  const counts = guidance ? `規約 ${guidance.rules} 件 · スキル ${guidance.skills} 件` : definition.name;
  return (
    <Section title="使う規約を確認" note={context ? counts : '今は読めません'}>
      <p className="text-xs wrap-anywhere text-muted-foreground">
        {guidanceOrigin(context)} · {url} · <code className="font-mono">{commit.slice(0, 12)}</code>
      </p>
      <p className="text-xs wrap-anywhere text-muted-foreground">
        コードを変えない依頼の作業環境 · {definition.base_environment}
      </p>
      {context ? (
        <Material material={context} orchestrated={orchestrated} />
      ) : (
        <p className="text-sm text-muted-foreground">今は規約を読めません。</p>
      )}
    </Section>
  );
}

function stagesFor(orchestrated: boolean): [Stage, string][] {
  const common: [Stage, string][] = [
    ['plan', '要件・設計'],
    ['implement', '実装'],
    ['review', orchestrated ? '観測' : 'レビュー'],
  ];
  return orchestrated ? [...common, ['decide', '総合判断'], ['respond', '相談']] : common;
}

function Material({ material, orchestrated }: { material: ContextMaterial; orchestrated: boolean }) {
  // 本文どうしを比べるので、入力のたびには計算し直さない。
  const groups = useMemo(() => groupStages(material, stagesFor(orchestrated)), [material, orchestrated]);
  return (
    <div className="min-w-0 space-y-3 text-sm">
      <p className="text-muted-foreground">
        現在の規約 · <code className="font-mono">{material.digest.slice(0, 8)}</code>
      </p>
      {material.record ? (
        <GuidanceRecord material={material} />
      ) : (
        material.versions?.map((version) => (
          <p key={version.name} className="text-xs wrap-anywhere text-muted-foreground">
            {version.name} · {layerPlace(version)}
            <br />
            <code className="font-mono">{version.commit}</code>
          </p>
        ))
      )}
      {groups.map(({ content, labels }) => (
        <StageContent key={labels[0]} labels={labels} content={content} />
      ))}
    </div>
  );
}

function StageContent({ labels, content }: { labels: string[]; content: StageMaterial }) {
  const rules = content.rules ?? [];
  const skills = Object.entries(content.skills ?? {});
  const knowledge = Object.entries(content.knowledge ?? {});
  const { mcp = [], services = [], environments = [] } = content.references ?? {};
  const references = [...mcp, ...services, ...environments];
  const counts = [`規約 ${rules.length}`, `スキル ${skills.length}`];
  if (knowledge.length) counts.push(`資料 ${knowledge.length}`);
  const shared = labels.length > 1;
  return (
    <Section title={shared ? `${labels.length} 工程に共通の本文` : labels[0]} note={counts.join(' · ')}>
      {shared ? <p className="text-xs text-muted-foreground">使う工程 · {labels.join('、')}</p> : null}
      {rules.map((rule, index) => (
        <div key={`${rule.source}-${index}`} className="min-w-0 space-y-1">
          <h3 className="text-sm wrap-anywhere">{rule.source}</h3>
          <Prose>{rule.text}</Prose>
        </div>
      ))}
      {references.length ? (
        <p className="text-xs wrap-anywhere text-muted-foreground">登録された参照 · {references.join('、')}</p>
      ) : null}
      {knowledge.map(([name, item]) => (
        <Item key={`knowledge-${name}`} label={knowledgeLabel(name, item.source)} item={item} />
      ))}
      {skills.map(([name, item]) => (
        <Item key={`skill-${name}`} label={name} item={item} />
      ))}
    </Section>
  );
}

function knowledgeLabel(name: string, source: string): string {
  const parts = source.split('/');
  return parts.length === 4 && parts[1] === 'decisions'
    ? `プロジェクトの決定 · ${parts[2]} · ${name}`
    : `参考知識 · ${name}`;
}

function Item({ label, item }: { label: string; item: ContextItem }) {
  return (
    <details className="min-w-0">
      <summary className="text-sm wrap-anywhere">
        {label}
        {item.locked ? ' · 保護' : ''}
      </summary>
      <p className="py-1 text-xs wrap-anywhere text-muted-foreground">{item.source}</p>
      <Prose>{skillText(item)}</Prose>
    </details>
  );
}

function Prose({ children }: { children: string }) {
  return <p className="text-sm wrap-anywhere whitespace-pre-wrap">{children}</p>;
}

interface ProjectSurveyProps {
  api: Api;
  project: string;
  /** 調べる作業対象。空文字列なら、運用設定で決まる。 */
  target: string;
  /** 作業環境の適合を調べる実行先。空文字列なら、サーバーの既定に従う。 */
  backend: string;
  /** 作業環境を登録したプロジェクトでは、適合の結果も示す。 */
  environments: boolean;
}

/** 基準ブランチの構成を読み取る。プロジェクト、作業対象、実行先を替えるときは key で作り直す。 */
export function ProjectSurvey({ api, project, target, backend, environments }: ProjectSurveyProps) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [survey, setSurvey] = useState<Survey | null>(null);
  const [error, setError] = useState('');

  useEffect(() => () => request.current?.abort(), []);

  const load = async () => {
    if (busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const path = surveyPath(project, target, backend);
      const next = await api.get<Survey>(path, { signal: controller.signal });
      if (!controller.signal.aborted) setSurvey(next);
    } catch (failure) {
      if (!controller.signal.aborted) setError(messageOf(failure));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button variant="outline" size="sm" aria-disabled={busy} onClick={() => void load()}>
          {busy ? '調べています…' : 'プロジェクトの構成を調べる'}
        </Button>
        <span className="min-w-0 text-xs wrap-anywhere text-muted-foreground">
          {target ? `作業対象 ${target} の` : ''}基準ブランチを読み取るだけで、変更はしません。
          {environments && backend ? `実行先 ${backend} で使える作業環境も分かります。` : ''}
        </span>
      </div>
      {error ? (
        <p role="alert" className="text-sm wrap-anywhere text-destructive">
          {error}
        </p>
      ) : null}
      {survey ? <SurveyResult survey={survey} environments={environments} /> : null}
    </div>
  );
}

const needLabel = ({ source, tool, version }: ToolNeed) =>
  `${[tool, version].filter(Boolean).join(' ')}（${source}）`;

/** 作業環境の適合には、サーバーが実際に調べた実行先を添える。 */
export function SurveyResult({ survey, environments }: { survey: Survey; environments: boolean }) {
  const place = survey.backend ? `実行先 ${survey.backend} に` : '';
  const facts = [
    ...(survey.languages ?? []),
    `${survey.files} ファイル`,
    `${survey.tests} テストファイル候補`,
    `${survey.ci?.length ?? 0} 本の CI 定義`,
  ];
  return (
    <div role="status" className="space-y-1 text-sm wrap-anywhere">
      <p>{facts.join('、')}</p>
      {survey.manifests?.length ? <p>依存定義 · {survey.manifests.join('、')}</p> : null}
      {environments ? (
        <p>
          {place}適合する作業環境 · {survey.candidates?.length ? survey.candidates.join('、') : 'なし'}
        </p>
      ) : null}
      {survey.needs?.length ? <p>必要な道具 · {survey.needs.map(needLabel).join('、')}</p> : null}
      {Object.entries(survey.missing ?? {}).map(([name, reasons]) => (
        <p key={name} className="text-muted-foreground">
          {name} は対象外 · {reasons.join('、')}
        </p>
      ))}
      {Object.entries(survey.unknown ?? {}).map(([name, reasons]) => (
        <p key={name} className="text-muted-foreground">
          {name} は確認できない点あり · {reasons.join('、')}
        </p>
      ))}
      <p className="text-xs text-muted-foreground">
        基準版 <code className="font-mono">{survey.commit.slice(0, 12)}</code>
      </p>
    </div>
  );
}
