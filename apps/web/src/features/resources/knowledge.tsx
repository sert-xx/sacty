'use client';

import { Eye } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Api } from '@/lib/api';
import { read, say, type Text, text } from '@/lib/locale';
import type { Catalog, ContextLayer, Detail, KnowledgePreview } from '@/lib/types';
import { canProposeStudy, githubLink, isForbidden, sources, splitRef, studySource, visibleDiff } from './model';
import {
  Code,
  Facts,
  Field,
  Fold,
  FormDialog,
  Hint,
  Notice,
  OuterLink,
  Prose,
  Section,
  selectClass,
  TextButton,
  useOperation,
} from './parts';
import { createProposal, loadLayers, previewProposal } from './requests';
import type { ProposalDraft, ProposalSource } from './types';

export function KnowledgeSection({
  detail,
  catalog,
  onRecord,
  onPropose,
}: {
  detail: Detail;
  catalog: Catalog;
  onRecord: (task: string, ref: string) => void;
  onPropose: (source: ProposalSource) => void;
}) {
  const { task } = detail;
  const { study } = task;
  const proposals = task.knowledge_prs ?? [];
  if (!study && !proposals.length) return null;
  const origin = sources(task).at(0);
  return (
    <Section title={say('知識の提案', 'Knowledge proposals')}>
      {detail.decision_notice && (
        <Notice title={say('提案後に条件が変わりました', 'Conditions changed after the proposal')}>
          {detail.decision_notice}
        </Notice>
      )}
      {study && (
        <Hint>
          {say(
            'この依頼の成果は知識の候補です。Git に採用されるまで、ほかの依頼には使われません。',
            'The result of this task is a knowledge candidate. Other tasks do not use it until it is adopted in Git.',
          )}
        </Hint>
      )}
      {study && origin && (
        <TextButton onClick={() => onRecord(splitRef(origin).task, study.ref)}>
          {say('出典の原文', 'Original source')} · {study.ref}
        </TextButton>
      )}
      {proposals.length > 0 && (
        <ul className="space-y-2">
          {proposals.map(({ url, edition, name, ref }) => {
            const link = githubLink(url);
            const label = `${say('提案した PR', 'Proposed PR')} · ${name} · r${splitRef(edition).revision}`;
            return (
              <li key={`${url} ${edition}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                {link ? <OuterLink href={link}>{label}</OuterLink> : <span>{label}</span>}
                {ref && (
                  <TextButton onClick={() => onRecord(task.id, ref)}>
                    {say('決定の原文', 'Original decision')} · {ref}
                  </TextButton>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canProposeStudy(detail, catalog) && (
        <Button variant="outline" onClick={() => onPropose(studySource(task))}>
          <Eye aria-hidden="true" />
          {say('Git への提案を確認', 'Review proposal to Git')}
        </Button>
      )}
      {study && task.state === 'delivered' && !catalog.manage && (
        <Hint>
          {say(
            'Git への提案には、管理用の認証を設定した画面が必要です。',
            'Proposing to Git requires a console with admin authentication configured.',
          )}
        </Hint>
      )}
    </Section>
  );
}

type Step =
  | { name: 'auth' }
  | { name: 'target'; layers: ContextLayer[] }
  | { name: 'review'; layers: ContextLayer[]; input: ProposalDraft; preview: KnowledgePreview }
  | { name: 'done'; url: string | undefined };

function Target({
  source,
  layers,
  draft,
  onChange,
}: {
  source: ProposalSource;
  layers: ContextLayer[];
  draft: ProposalDraft;
  onChange: (draft: ProposalDraft) => void;
}) {
  const { decision, project } = source;
  const folder = decision ? `decisions/${project}/` : 'knowledge/';
  return (
    <>
      {decision && (
        <>
          <Prose>
            {say(
              `対象は ${project} です。Git を閲覧できる人は全員、提案内容を読めます。機密情報は含めないでください。`,
              `This applies to ${project}. Everyone who can view the Git repository can read the proposal. Do not include confidential information.`,
            )}
          </Prose>
          <Fold
            open
            summary={say('決定の原文（自動転記しません）', 'Original decision (not copied automatically)')}
          >
            <Code label={say('決定の原文', 'Original decision')}>{decision.original}</Code>
          </Fold>
          <Field label={say('どの場面で使うか', 'When it applies')}>
            {(props) => (
              <Input
                {...props}
                required
                maxLength={90}
                placeholder={say('一覧で在庫の残数を表示するとき', 'When showing remaining stock in a list')}
                value={draft.when}
                onChange={(event) => onChange({ ...draft, when: event.target.value })}
              />
            )}
          </Field>
          <Field
            label={say('決めたこと', 'What was decided')}
            hint={say('例外があればここに含めます。', 'Include any exceptions here.')}
          >
            {(props) => (
              <Input
                {...props}
                required
                maxLength={240}
                placeholder={say(
                  '負の数は0と表示する。帳票の値は変えない。',
                  'Show negative numbers as 0. Do not change values in reports.',
                )}
                value={draft.rule}
                onChange={(event) => onChange({ ...draft, rule: event.target.value })}
              />
            )}
          </Field>
        </>
      )}
      <Field label={say('Git の層', 'Git layer')}>
        {(props) => (
          <select
            {...props}
            className={selectClass}
            value={draft.layer}
            onChange={(event) => onChange({ ...draft, layer: event.target.value })}
          >
            {layers.map((layer) => (
              <option key={layer.name} value={layer.name}>
                {`${layer.name} · ${layer.github} · ${layer.ref}`}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field
        label={say('知識の名前', 'Knowledge name')}
        hint={say(
          `${folder} の下に Markdown で提案します。同じ名前の知識があれば変更案を表示します。`,
          `Proposed as Markdown under ${folder}. If knowledge with the same name exists, you will see the proposed change.`,
        )}
      >
        {(props) => (
          <Input
            {...props}
            required
            maxLength={63}
            placeholder="ui-regression"
            value={draft.name}
            onChange={(event) => onChange({ ...draft, name: event.target.value })}
          />
        )}
      </Field>
    </>
  );
}

function Review({ preview, decision }: { preview: KnowledgePreview; decision: boolean }) {
  const evidence = preview.evidence ?? [];
  const sentDiff = say('Git に送る差分', 'Diff to send to Git');
  const limits = [
    ...(preview.assumptions ?? []).map((value) => say(`前提：${value}`, `Assumption: ${value}`)),
    ...(preview.unknowns ?? []).map((value) => say(`未確認：${value}`, `Unverified: ${value}`)),
  ];
  const applies: [string, string][] = [
    [
      say('マージ後に参照する規約と担当', 'Rules and agents that use it after merging'),
      preview.applies?.join(say('、', ', ')) || say('該当なし', 'None'),
    ],
  ];
  return (
    <>
      <Facts
        rows={[
          [say('提案先', 'Proposed to'), `${preview.repository} / ${preview.path}`],
          [say('ブランチと基準', 'Branch and base'), `${preview.branch} · ${preview.base.slice(0, 12)}`],
        ]}
      />
      {decision && (
        <Prose>
          {say(
            `この Git を読める人は全員、差分を閲覧できます。マージ後、${preview.project} の新しい依頼で参照できます。`,
            `Everyone who can read this Git repository can view the diff. After merging, new tasks in ${preview.project} can refer to it.`,
          )}
        </Prose>
      )}
      {preview.project && preview.origin_commit !== preview.base && (
        <Notice
          title={say('受付時から Git が更新されています', 'Git has been updated since the task was accepted')}
        >
          {say(
            `受付時の版は ${preview.origin_commit?.slice(0, 12) ?? '不明'} です。現在の差分を確認してください。`,
            `The version at that time was ${preview.origin_commit?.slice(0, 12) ?? 'unknown'}. Check the current diff.`,
          )}
        </Notice>
      )}
      <h3 className="text-sm">{sentDiff}</h3>
      <Code label={sentDiff}>{visibleDiff(preview, decision)}</Code>
      {decision ? (
        <Fold summary={say('差分の全文と適用先', 'Full diff and where it applies')}>
          <Code label={say('差分の全文', 'Full diff')}>{preview.diff}</Code>
          <Facts rows={applies} />
        </Fold>
      ) : (
        <Facts rows={applies} />
      )}
      <h3 className="text-sm">{say('根拠（確認用）', 'Evidence (for review)')}</h3>
      <Hint>
        {preview.source} · {preview.ref}
      </Hint>
      {evidence.length > 0 && (
        <ul className="list-disc space-y-2 pl-5">
          {evidence.map((item, index) => (
            <li key={`${index} ${item.source}`} className="wrap-anywhere">
              {item.fact}
              <span className="block text-muted-foreground">
                {`${item.source}${item.line ? `:${item.line}` : ''} ${say(`「${item.quote}」`, `“${item.quote}”`)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {limits.map((limit, index) => (
        <Prose key={index}>{limit}</Prose>
      ))}
      <Fold
        summary={
          decision
            ? say('決定の原文（Git には送りません）', 'Original decision (not sent to Git)')
            : say('知識案の依頼全文', 'Full request for the knowledge proposal')
        }
      >
        <Prose>{preview.assignment}</Prose>
      </Fold>
      <Hint>
        {decision
          ? say(
              '採用した内容の変更・取り消しは Git で行います。',
              'Once adopted, change or withdraw it in Git.',
            )
          : say(
              '本文に個別の依頼や非公開の情報が含まれていないか確認してください。マージ後の新しい依頼から参照され、取り消しは Git で行います。',
              'Check that the text contains no details of individual tasks or private information. New tasks refer to it after merging, and it is withdrawn in Git.',
            )}
      </Hint>
    </>
  );
}

const submitLabels: Record<Step['name'], Text> = {
  auth: text('提案先を選ぶ', 'Choose where to propose'),
  target: text('差分と適用先を確認', 'Review diff and scope'),
  review: text('ドラフト PR を作成', 'Create draft PR'),
  done: text('完了', 'Done'),
};

/**
 * 管理用の認証は、この画面を開いている間だけ ref に置く。state、保存領域、URL、下書き、
 * Git に送る本文には入れない。作成した後、拒否された時、閉じた時に消す。
 */
export function ProposalDialog({
  api,
  source,
  initialDraft,
  onDraft,
  onCreated,
  onClose,
}: {
  api: Api;
  source: ProposalSource;
  initialDraft: ProposalDraft;
  onDraft: (draft: ProposalDraft) => void;
  onCreated: () => void;
  onClose: (created: boolean) => void;
}) {
  const credential = useRef('');
  const operation = useOperation();
  const [step, setStep] = useState<Step>({ name: 'auth' });
  const [draft, setDraft] = useState(initialDraft);
  const decision = Boolean(source.decision);
  useEffect(
    () => () => {
      credential.current = '';
    },
    [],
  );

  const change = (next: ProposalDraft) => {
    setDraft(next);
    onDraft(next);
  };
  const run = (work: () => Promise<void>) =>
    void operation.run(async () => {
      try {
        await work();
      } catch (error) {
        if (isForbidden(error)) {
          credential.current = '';
          setStep({ name: 'auth' });
        }
        throw error;
      }
    });
  const authenticate = async (token: string) => {
    credential.current = token;
    const layers = await loadLayers(api, source, token);
    if (!layers.some((layer) => layer.name === draft.layer)) {
      change({ ...draft, layer: layers[0]?.name ?? '' });
    }
    setStep({ name: 'target', layers });
  };
  const submit = (form: HTMLFormElement) => {
    if (step.name === 'auth') {
      const token = new FormData(form).get('admin');
      run(() => authenticate(typeof token === 'string' ? token : ''));
    } else if (step.name === 'target') {
      run(async () => {
        const preview = await previewProposal(api, source, draft, credential.current);
        setStep({ name: 'review', layers: step.layers, input: draft, preview });
      });
    } else if (step.name === 'review') {
      run(async () => {
        const { input, preview } = step;
        const url = await createProposal(api, source, input, preview.preview, credential.current);
        credential.current = '';
        setStep({ name: 'done', url });
        onCreated();
      });
    } else onClose(true);
  };

  const titles: Record<Step['name'], string> = {
    auth: say('Git への提案', 'Propose to Git'),
    target: decision
      ? say('プロジェクトの決定を提案', 'Propose a project decision')
      : say('知識の提案先', 'Where to propose the knowledge'),
    review: say('ドラフト PR の確認', 'Review draft PR'),
    done: say('ドラフト PR を作成しました', 'Draft PR created'),
  };
  const link = step.name === 'done' ? githubLink(step.url) : null;
  return (
    <FormDialog
      wide={step.name === 'review' || (decision && step.name === 'target')}
      title={titles[step.name]}
      step={step.name}
      submit={read(submitLabels[step.name])}
      cancel={step.name === 'done' ? null : say('閉じる', 'Close')}
      operation={operation}
      extra={
        step.name === 'review' && (
          <Button
            variant="outline"
            disabled={operation.busy}
            onClick={() => run(async () => setStep({ name: 'target', layers: step.layers }))}
          >
            {say('内容を直す', 'Edit')}
          </Button>
        )
      }
      onSubmit={submit}
      onClose={() => onClose(step.name === 'done')}
    >
      {/* 段階ごとに作り直し、認証の入力欄を次の入力欄として使い回さない。 */}
      <div key={step.name} className="space-y-4">
        {step.name === 'auth' && (
          <Field
            label={say('管理トークン', 'Admin token')}
            hint={say(
              'この画面を閉じるか、ドラフト PR を作成すると破棄します。',
              'It is discarded when you close this dialog or create the draft PR.',
            )}
          >
            {(props) => (
              <Input {...props} name="admin" type="password" required minLength={24} autoComplete="off" />
            )}
          </Field>
        )}
        {step.name === 'target' && (
          <Target source={source} layers={step.layers} draft={draft} onChange={change} />
        )}
        {step.name === 'review' && <Review preview={step.preview} decision={decision} />}
        {step.name === 'done' &&
          (link ? (
            <OuterLink href={link}>{say('GitHub で確認', 'View on GitHub')}</OuterLink>
          ) : (
            <Prose>
              {say(
                '作成先は、この依頼の「知識の提案」から確認してください。',
                'Find where it was created under “Knowledge proposals” in this task.',
              )}
            </Prose>
          ))}
      </div>
    </FormDialog>
  );
}
