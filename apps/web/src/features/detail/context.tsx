'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { GuidanceRecord } from '@/features/guidance';
import { layerPlace, skillText } from '@/features/guidance/model';
import type { Api } from '@/lib/api';
import type { Stage as StageName } from '@/lib/types';
import { nameOf, STAGES } from './labels';
import { useLoad } from './load';
import { list, managed, short } from './model';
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
  const rows = data
    ? [
        ...list(data.changed).map((file) => `変更　${file}`),
        ...list(data.removed).map((file) => `現在は対象外　${file}`),
        ...list(data.added).map((file) => `追加　${file}`),
      ]
    : [];
  return (
    <div ref={region} tabIndex={-1}>
      {!wanted && (
        <Button variant="outline" size="sm" onClick={() => start(() => setWanted(true))}>
          現在の決定と比べる
        </Button>
      )}
      <LoadStatus loading={loading} error={error} retry={() => start(retry)} label="現在の規約" />
      {data && (
        <div role="status" className="space-y-1">
          {rows.map((row) => (
            <Prose key={row}>{row}</Prose>
          ))}
          <Hint>
            {rows.length
              ? 'この依頼は受付時の版を維持します。必要に応じて条件を訂正するか、新しく依頼してください。'
              : '現在の設定で参照できるプロジェクトの決定に差はありません。'}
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
  return (
    <Fold
      open={open}
      summary={
        `${name}　規約 ${rules.length} · スキル ${skills.length}` +
        (knowledge.length ? ` · 資料 ${knowledge.length}` : '')
      }
    >
      {rules.map((rule, index) => (
        <div key={`${index}:${rule.source}`}>
          <Subheading>{rule.source}</Subheading>
          <Prose>{rule.text}</Prose>
        </div>
      ))}
      {references.length > 0 && <Hint>登録された参照 · {references.join('、')}</Hint>}
      {knowledge.map(([key, item]) => {
        const project = decisionProject(item.source);
        return (
          <Fold
            key={key}
            summary={
              (project ? `プロジェクトの決定 · ${project} · ` : '参考知識 · ') +
              key +
              (item.locked ? ' · 保護' : '')
            }
          >
            <Hint>{item.source}</Hint>
            <Prose>{item.text}</Prose>
          </Fold>
        );
      })}
      {skills.map(([key, skill]) => (
        <Fold key={key} summary={key + (skill.locked ? ' · 保護' : '')}>
          <Hint>{skill.source}</Hint>
          <Prose>{skillText(skill)}</Prose>
        </Fold>
      ))}
    </Fold>
  );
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
          <DialogTitle className="pr-8 leading-6 [overflow-wrap:anywhere]">
            受付時に固定した規約 · {t.input.context}
          </DialogTitle>
        </DialogHeader>
        <div className="min-w-0 space-y-3 overflow-y-auto pr-1">
          <LoadStatus loading={loading} error={error} retry={retry} label="規約" />
          {data && (
            <>
              <Hint>
                規約の版 <Code>{short(data.digest)}</Code>
                {t.settings_revision ? ` · 受付時の設定 第${t.settings_revision}版` : ''}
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
                <Hint>プロジェクトの決定は担当が参照できる資料です。個々の判断に使用したかは示しません。</Hint>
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
