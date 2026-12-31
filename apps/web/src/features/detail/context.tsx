'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { amount } from '@/features/actions/labels';
import { GuidanceRecord } from '@/features/guidance';
import { layerPlace, skillText } from '@/features/guidance/model';
import type { Api } from '@/lib/api';
import { say } from '@/lib/locale';
import type { Stage as StageName } from '@/lib/types';
import { nameOf, STAGES } from './labels';
import { useLoad } from './load';
import { joined, list, managed, provisionalRules, provisionalRulesNote, short } from './model';
import { Code, Fold, Hint, LoadStatus, Prose, Subheading } from './parts';
import type { ContextChangesView, MaterialView, PinnedContextView, TaskView } from './types';

// decisions を挟む 4 階層の出典だけが、プロジェクトの決定。
function decisionProject(source: string): string | null {
  const parts = source.split('/');
  return parts.length === 4 && parts[1] === 'decisions' ? (parts[2] ?? null) : null;
}

function DecisionChanges({ api, path }: { api: Api; path: string }) {
  const [wanted, setWanted] = useState(false);
  const region = useRef<HTMLDivElement>(null);
  const { data, error, loading, retry } = useLoad(wanted ? path : null, (signal) =>
    api.get<ContextChangesView>(`${path}/changes`, { signal }),
  );
  // 押したボタンが消えるため、結果が出る位置へ先にフォーカスを移す。
  const start = (load: () => void) => {
    region.current?.focus();
    load();
  };
  const groups = [
    { kind: 'changed', name: say('変更', 'Changed'), files: list(data?.changed) },
    { kind: 'removed', name: say('現在は対象外', 'No longer included'), files: list(data?.removed) },
    { kind: 'added', name: say('追加', 'Added'), files: list(data?.added) },
  ];
  return (
    <div ref={region} tabIndex={-1}>
      {!wanted && (
        <Button variant="outline" size="sm" onClick={() => start(() => setWanted(true))}>
          {say('現在の決定と比べる', 'Compare with current decisions')}
        </Button>
      )}
      <LoadStatus
        loading={loading}
        error={error}
        retry={() => start(retry)}
        label={say('現在の規約', 'current rules')}
      />
      {data && (
        <div role="status" className="space-y-1">
          {groups.flatMap(({ kind, name, files }) =>
            files.map((file) => (
              <Prose key={`${kind}:${file}`}>{say(`${name}　${file}`, `${name}: ${file}`)}</Prose>
            )),
          )}
          <Hint>
            {groups.some(({ files }) => files.length)
              ? say(
                  'この依頼は受付時の版を維持します。必要に応じて条件を訂正するか、新しく依頼してください。',
                  'This task keeps the version from when it was accepted. If necessary, correct the criteria or submit a new task.',
                )
              : say(
                  '現在の設定で参照できるプロジェクトの決定に差はありません。',
                  'There are no differences in the project decisions available with the current settings.',
                )}
          </Hint>
        </div>
      )}
    </div>
  );
}

function Stage({ name, material, open }: { name: string; material: MaterialView; open: boolean }) {
  const rules = list(material.rules);
  const skills = Object.entries(material.skills ?? {});
  const knowledge = Object.entries(material.knowledge ?? {});
  const references = material.references
    ? [
        ...list(material.references.mcp),
        ...list(material.references.services),
        ...list(material.references.environments),
      ]
    : [];
  const kept = say(' · 保護', ' · Protected');
  return (
    <Fold
      open={open}
      summary={
        say(
          `${name}　規約 ${rules.length} · スキル ${skills.length}`,
          `${name}: ${amount(rules.length, 'rule')} · ${amount(skills.length, 'skill')}`,
        ) +
        (knowledge.length
          ? say(` · 資料 ${knowledge.length}`, ` · ${amount(knowledge.length, 'reference')}`)
          : '')
      }
    >
      {rules.map((rule, index) => (
        <div key={`${index}:${rule.source}`}>
          <Subheading>{rule.source}</Subheading>
          <Prose>{rule.text}</Prose>
        </div>
      ))}
      {references.length > 0 && (
        <Hint>
          {say('登録された参照', 'Registered integrations')} · {joined(references)}
        </Hint>
      )}
      {knowledge.map(([key, item]) => {
        const project = decisionProject(item.source);
        return (
          <Fold
            key={key}
            summary={
              (project
                ? `${say('プロジェクトの決定', 'Project decision')} · ${project} · `
                : `${say('参考知識', 'Reference knowledge')} · `) +
              key +
              (item.locked ? kept : '')
            }
          >
            <Hint>{item.source}</Hint>
            <Prose>{item.text}</Prose>
          </Fold>
        );
      })}
      {skills.map(([key, skill]) => (
        <Fold key={key} summary={key + (skill.locked ? kept : '')}>
          <Hint>{skill.source}</Hint>
          <Prose>{skillText(skill)}</Prose>
        </Fold>
      ))}
    </Fold>
  );
}

/** 規約の名前は登録した値なので、どちらの言語でも変えない。 */
export function rulesTitle(t: TaskView): string {
  const title = provisionalRules(t)
    ? say('仮の規約（未決定）', 'Provisional rules (not decided yet)')
    : say('受付時に固定した規約', 'Rules pinned when the task was accepted');
  return `${title} · ${t.input.context}`;
}

export function ContextDialog({
  api,
  task: t,
  open,
  onClose,
}: {
  api: Api;
  task: TaskView;
  open: boolean;
  onClose: () => void;
}) {
  const path = `/api/tasks/${encodeURIComponent(t.id)}/context`;
  const { data, error, loading, retry } = useLoad(open ? `${path}:${t.context_digest}` : null, (signal) =>
    api.get<PinnedContextView>(path, { signal }),
  );
  const orchestrated = managed(t);
  const stages: readonly StageName[] = orchestrated
    ? ['plan', 'implement', 'review', 'decide', 'respond']
    : ['plan', 'implement', 'review'];
  const decided = stages.some((stage) =>
    Object.values(data?.stages?.[stage]?.knowledge ?? {}).some((item) => decisionProject(item.source) !== null),
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="pr-8 leading-6 [overflow-wrap:anywhere]">{rulesTitle(t)}</DialogTitle>
        </DialogHeader>
        <div className="min-w-0 space-y-3 overflow-y-auto pr-1">
          {provisionalRules(t) && <Hint>{provisionalRulesNote()}</Hint>}
          <LoadStatus loading={loading} error={error} retry={retry} label={say('規約', 'rules')} />
          {data && (
            <>
              <Hint>
                {say('規約の版', 'Rules version')} <Code>{short(data.digest)}</Code>
                {t.settings_revision
                  ? say(
                      ` · 受付時の設定 第${t.settings_revision}版`,
                      ` · Settings when accepted: version ${t.settings_revision}`,
                    )
                  : ''}
              </Hint>
              {list(data.versions).some((version) => version.decisions) && (
                <DecisionChanges api={api} path={path} />
              )}
              {data.record ? (
                <GuidanceRecord material={data} />
              ) : (
                list(data.versions).map((version) => (
                  <Hint key={`${version.name}:${version.commit}:${version.directory ?? ''}`}>
                    {version.name} · {layerPlace(version)} · <Code>{version.commit}</Code>
                  </Hint>
                ))
              )}
              {decided && (
                <Hint>
                  {say(
                    'プロジェクトの決定は担当が参照できる資料です。個々の判断に使用したかは示しません。',
                    'Project decisions are material that agents can refer to. Whether they were used in a particular decision is not shown.',
                  )}
                </Hint>
              )}
              {stages.map((stage) => {
                const material = data.stages?.[stage];
                return material ? (
                  <Stage
                    key={stage}
                    // 観測担当には、レビュー用の規約が渡る。
                    name={nameOf(STAGES, stage === 'review' && orchestrated ? 'observe' : stage)}
                    material={material}
                    open={stage === t.stage || (stage === 'review' && t.stage === 'observe')}
                  />
                ) : null;
              })}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
