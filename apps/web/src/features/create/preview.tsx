'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { counted, joined, stageLabel } from '@/features/contexts/model';
import { GuidanceRecord } from '@/features/guidance';
import {
  describeGuidance,
  groupStages,
  guidanceOrigin,
  layerPlace,
  skillText,
} from '@/features/guidance/model';
import type { Api } from '@/lib/api';
import { say } from '@/lib/locale';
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

/** 失敗は原因のまま持ち、描画のたびに文にする。表示中に言語を切り替えても、読み直さずに追従する。 */
interface Failure {
  cause: unknown;
}

interface Loaded {
  path: string;
  material?: ContextMaterial;
  failure?: Failure;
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
      (cause: unknown) => {
        if (!request.signal.aborted) setLoaded({ path, failure: { cause } });
      },
    );
    return () => request.abort();
  }, [api, open, path]);

  // 選び直した直後に、前の規約を新しい選択の内容として見せない。
  const current = loaded?.path === path ? loaded : null;
  return (
    <Section
      title={say('選択した規約を確認', 'Review the selected rules')}
      note={context}
      onOpenChange={setOpen}
    >
      {!path ? (
        <p className="text-sm text-muted-foreground">
          {say(
            '作業環境に応じて規約を選びます。ここで規約を指定すると原文を確認できます。',
            'Rules are chosen to suit the environment. If you specify rules here, you can read their original text.',
          )}
        </p>
      ) : current?.failure ? (
        <p role="alert" className="text-sm wrap-anywhere text-destructive">
          {messageOf(current.failure.cause)}
        </p>
      ) : current?.material ? (
        <Material material={current.material} orchestrated={orchestrated} />
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {say('規約を読み込んでいます…', 'Loading rules…')}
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
  const counts = guidance
    ? say(
        `規約 ${guidance.rules} 件 · スキル ${guidance.skills} 件`,
        `${counted(guidance.rules, 'rule')} · ${counted(guidance.skills, 'skill')}`,
      )
    : definition.name;
  return (
    <Section
      title={say('使う規約を確認', 'Review the rules in use')}
      note={context ? counts : say('今は読めません', 'Cannot be read right now')}
    >
      <p className="text-xs wrap-anywhere text-muted-foreground">
        {guidanceOrigin(context)} · {url} · <code className="font-mono">{commit.slice(0, 12)}</code>
      </p>
      <p className="text-xs wrap-anywhere text-muted-foreground">
        {say('コードを変えない依頼の作業環境', 'Environment for tasks that do not change code')} ·{' '}
        {definition.base_environment}
      </p>
      {context ? (
        <Material material={context} orchestrated={orchestrated} />
      ) : (
        <p className="text-sm text-muted-foreground">
          {say('今は規約を読めません。', 'The rules cannot be read right now.')}
        </p>
      )}
    </Section>
  );
}

const directStages: Stage[] = ['plan', 'implement', 'review'];
const orchestratedStages: Stage[] = [...directStages, 'decide', 'respond'];

function Material({ material, orchestrated }: { material: ContextMaterial; orchestrated: boolean }) {
  const stages = orchestrated ? orchestratedStages : directStages;
  // 本文どうしを比べるので、入力のたびには計算し直さない。
  // 工程の名前は覚えず、記号でまとめる。言語を切り替えても、開いた欄を保ったまま名前だけが替わる。
  const groups = useMemo(() => {
    const codes = stages.map((stage): [Stage, string] => [stage, stage]);
    return groupStages(material, codes);
  }, [material, stages]);
  return (
    <div className="min-w-0 space-y-3 text-sm">
      <p className="text-muted-foreground">
        {say('現在の規約', 'Current rules')} · <code className="font-mono">{material.digest.slice(0, 8)}</code>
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
      {groups.map(({ content, labels: codes }) => {
        const used = stages.filter((stage) => codes.includes(stage));
        return (
          <StageContent
            key={codes[0]}
            labels={used.map((stage) => stageLabel(stage, orchestrated))}
            content={content}
          />
        );
      })}
    </div>
  );
}

function StageContent({ labels, content }: { labels: string[]; content: StageMaterial }) {
  const rules = content.rules ?? [];
  const skills = Object.entries(content.skills ?? {});
  const knowledge = Object.entries(content.knowledge ?? {});
  const { mcp = [], services = [], environments = [] } = content.references ?? {};
  const references = [...mcp, ...services, ...environments];
  const counts = [
    say(`規約 ${rules.length}`, counted(rules.length, 'rule')),
    say(`スキル ${skills.length}`, counted(skills.length, 'skill')),
  ];
  if (knowledge.length) counts.push(say(`資料 ${knowledge.length}`, counted(knowledge.length, 'document')));
  const shared = labels.length > 1;
  return (
    <Section
      title={
        shared ? say(`${labels.length} 工程に共通の本文`, `Text shared by ${labels.length} stages`) : labels[0]
      }
      note={counts.join(' · ')}
    >
      {shared ? (
        <p className="text-xs text-muted-foreground">
          {say('使う工程', 'Used in')} · {joined(labels)}
        </p>
      ) : null}
      {rules.map((rule, index) => (
        <div key={`${rule.source}-${index}`} className="min-w-0 space-y-1">
          <h3 className="text-sm wrap-anywhere">{rule.source}</h3>
          <Prose>{rule.text}</Prose>
        </div>
      ))}
      {references.length ? (
        <p className="text-xs wrap-anywhere text-muted-foreground">
          {say('登録された参照', 'Registered references')} · {joined(references)}
        </p>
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
    ? `${say('プロジェクトの決定', 'Project decision')} · ${parts[2]} · ${name}`
    : `${say('参考知識', 'Reference document')} · ${name}`;
}

function Item({ label, item }: { label: string; item: ContextItem }) {
  return (
    <details className="min-w-0">
      <summary className="text-sm wrap-anywhere">
        {label}
        {item.locked ? say(' · 保護', ' · Protected') : ''}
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
  const [failure, setFailure] = useState<Failure | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  const load = async () => {
    if (busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailure(null);
    try {
      const path = surveyPath(project, target, backend);
      const next = await api.get<Survey>(path, { signal: controller.signal });
      if (!controller.signal.aborted) setSurvey(next);
    } catch (cause) {
      if (!controller.signal.aborted) setFailure({ cause });
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button variant="outline" size="sm" aria-disabled={busy} onClick={() => void load()}>
          {busy
            ? say('調べています…', 'Checking…')
            : say('プロジェクトの構成を調べる', 'Check the project structure')}
        </Button>
        <span className="min-w-0 text-xs wrap-anywhere text-muted-foreground">
          {say(
            `${target ? `作業対象 ${target} の` : ''}基準ブランチを読み取るだけで、変更はしません。`,
            `This only reads the base branch${target ? ` of repository ${target}` : ''}. Nothing is changed.`,
          )}
          {environments && backend
            ? say(
                `実行先 ${backend} で使える作業環境も分かります。`,
                ` It also shows which environments can be used on backend ${backend}.`,
              )
            : ''}
        </span>
      </div>
      {failure ? (
        <p role="alert" className="text-sm wrap-anywhere text-destructive">
          {messageOf(failure.cause)}
        </p>
      ) : null}
      {survey ? <SurveyResult survey={survey} environments={environments} /> : null}
    </div>
  );
}

function needLabel({ source, tool, version }: ToolNeed): string {
  const name = [tool, version].filter(Boolean).join(' ');
  return say(`${name}（${source}）`, `${name} (${source})`);
}

/** 作業環境の適合には、サーバーが実際に調べた実行先を添える。適合しない理由は、サーバーの文のまま示す。 */
export function SurveyResult({ survey, environments }: { survey: Survey; environments: boolean }) {
  const definitions = survey.ci?.length ?? 0;
  const facts = [
    ...(survey.languages ?? []),
    say(`${survey.files} ファイル`, counted(survey.files, 'file')),
    say(`${survey.tests} テストファイル候補`, counted(survey.tests, 'possible test file')),
    say(`${definitions} 本の CI 定義`, counted(definitions, 'CI definition')),
  ];
  const suitable = survey.backend
    ? say(
        `実行先 ${survey.backend} に適合する作業環境`,
        `Environments that suit the code on backend ${survey.backend}`,
      )
    : say('適合する作業環境', 'Environments that suit the code');
  return (
    <div role="status" className="space-y-1 text-sm wrap-anywhere">
      <p>{joined(facts)}</p>
      {survey.manifests?.length ? (
        <p>
          {say('依存定義', 'Dependency files')} · {joined(survey.manifests)}
        </p>
      ) : null}
      {environments ? (
        <p>
          {suitable} · {survey.candidates?.length ? joined(survey.candidates) : say('なし', 'None')}
        </p>
      ) : null}
      {survey.needs?.length ? (
        <p>
          {say('必要な道具', 'Required tools')} · {joined(survey.needs.map(needLabel))}
        </p>
      ) : null}
      {Object.entries(survey.missing ?? {}).map(([name, reasons]) => (
        <p key={name} className="text-muted-foreground">
          {say(`${name} は対象外`, `${name} is not suitable`)} · {joined(reasons)}
        </p>
      ))}
      {Object.entries(survey.unknown ?? {}).map(([name, reasons]) => (
        <p key={name} className="text-muted-foreground">
          {say(`${name} は確認できない点あり`, `${name} could not be fully checked`)} · {joined(reasons)}
        </p>
      ))}
      <p className="text-xs text-muted-foreground">
        {say('基準版', 'Base version')} <code className="font-mono">{survey.commit.slice(0, 12)}</code>
      </p>
    </div>
  );
}
