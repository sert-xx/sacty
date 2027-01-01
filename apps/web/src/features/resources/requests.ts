import type { Api } from '@/lib/api';
import { say } from '@/lib/locale';
import type {
  Artifact,
  Catalog,
  ContextFiles,
  ContextLayer,
  FeedbackInput,
  FeedbackMode,
  Journal,
  KnowledgeInput,
  KnowledgePreview,
  LearnInput,
  PagePreview,
  PagePreviewInput,
  PagePublishInput,
  PageReconcileInput,
  PageReleaseInput,
  RecallQuery,
  SharingInput,
  Task,
} from '@/lib/types';
import { draftProblem, isUncertain, NoticeError, proposalLayers } from './model';
import type { ProposalDraft, ProposalSource } from './types';

const taskPath = (id: string) => `/api/tasks/${encodeURIComponent(id)}`;
const artifactPath = (ref: string) => `/api/artifacts/${encodeURIComponent(ref)}`;
const knowledgePath = (id: string) => `/api/admin/tasks/${encodeURIComponent(id)}/knowledge`;

export function loadArtifact(api: Api, ref: string): Promise<Artifact> {
  return api.get<Artifact>(artifactPath(ref));
}

export function changeSharing(api: Api, ref: string, input: SharingInput): Promise<Task> {
  return api.post<Task>(`${artifactPath(ref)}/sharing`, input);
}

/** 検索語にはログの一部を含み得るため、URL ではなく本文で送る。 */
export function lookUp(api: Api, task: string, query: RecallQuery): Promise<Journal> {
  return api.post<Journal>(`${taskPath(task)}/recall`, query);
}

export async function sendFeedback(
  api: Api,
  journal: Journal,
  ref: string,
  mode: FeedbackMode,
  text: string,
): Promise<Task> {
  const reason = text.trim();
  if (!reason) throw new NoticeError(() => say('理由を入力してください。', 'Enter a reason.'));
  const input: FeedbackInput = { revision: journal.revision, ref, mode, reason };
  return api.post<Task>(`${taskPath(journal.id)}/feedback`, input);
}

/**
 * 応答を失って押し直しても依頼が増えないよう、同じ記録には同じ key を渡す。
 * 見せた AI の送信先が今と違えば、サーバーが受け付けずに知らせる。
 */
export function requestStudy(
  api: Api,
  journal: Journal,
  ref: string,
  note: string,
  key: string,
  recipients?: Catalog['recipients'],
): Promise<Task> {
  const input: LearnInput = { revision: journal.revision, ref, note: note.trim() };
  if (recipients) input.recipients = recipients;
  return api.post<Task>(`${taskPath(journal.id)}/learn`, input, { key });
}

export async function previewPage(
  api: Api,
  task: string,
  target: string,
  currentRevision: () => number,
): Promise<PagePreview> {
  const input: PagePreviewInput = { target };
  const preview = await api.post<PagePreview>(`${taskPath(task)}/pages/preview`, input);
  if (preview.revision !== currentRevision()) {
    throw new NoticeError(() =>
      say(
        '成果が変わりました。更新後にもう一度お試しください。',
        'The result has changed. Try again after the screen updates.',
      ),
    );
  }
  return preview;
}

/** 確認した版と本文に対応する値だけを返す。編集した本文や宛先の URL は送らない。 */
export function publishPage(api: Api, task: string, preview: PagePreview): Promise<Task> {
  const input: PagePublishInput = {
    target: preview.target,
    revision: preview.revision,
    preview: preview.preview,
  };
  return api.post<Task>(`${taskPath(task)}/pages/publish`, input);
}

export async function reconcilePage(api: Api, task: string, revision: number, pageId: string): Promise<Task> {
  const input: PageReconcileInput = { revision, page_id: pageId.trim() };
  if (!input.page_id) {
    throw new NoticeError(() => say('ページの ID を入力してください。', 'Enter the page ID.'));
  }
  return api.post<Task>(`${taskPath(task)}/pages/reconcile`, input);
}

/** 保留だけを解除する。本人が確かめた資料版と二つの確認を、補わずに送る。 */
export function releasePage(api: Api, task: string, input: PageReleaseInput): Promise<Task> {
  return api.post<Task>(`${taskPath(task)}/pages/release`, input);
}

export async function loadLayers(api: Api, source: ProposalSource, admin: string): Promise<ContextLayer[]> {
  const path = `/api/admin/contexts/${encodeURIComponent(source.context)}`;
  const { layers } = await api.get<ContextFiles>(path, { admin });
  const choices = proposalLayers(layers ?? [], source);
  if (!choices.length) {
    throw new NoticeError(() =>
      say(
        'この規約にはドラフト PR を作成できる GitHub の層がありません。',
        'These rules have no GitHub layer where a draft PR can be created.',
      ),
    );
  }
  return choices;
}

function proposalInput(source: ProposalSource, draft: ProposalDraft): KnowledgeInput {
  const input: KnowledgeInput = { revision: source.revision, layer: draft.layer, name: draft.name.trim() };
  if (!source.decision) return input;
  return { ...input, ref: source.decision.ref, when: draft.when.trim(), rule: draft.rule.trim() };
}

export async function previewProposal(
  api: Api,
  source: ProposalSource,
  draft: ProposalDraft,
  admin: string,
): Promise<KnowledgePreview> {
  const problem = () => draftProblem(draft, Boolean(source.decision));
  if (problem()) throw new NoticeError(problem);
  return api.post<KnowledgePreview>(knowledgePath(source.task), proposalInput(source, draft), { admin });
}

/** 同じ版・入力・確認値の再送は、サービスが作成済みの記録と照合する。 */
export async function createProposal(
  api: Api,
  source: ProposalSource,
  draft: ProposalDraft,
  preview: string,
  admin: string,
): Promise<string | undefined> {
  const input: KnowledgeInput = { ...proposalInput(source, draft), preview };
  try {
    const result = await api.post<KnowledgePreview>(knowledgePath(source.task), input, { admin });
    return result.url;
  } catch (error) {
    if (!isUncertain(error)) throw error;
    throw new NoticeError(
      () =>
        say(
          '作成の結果を確認できません。もう一度押すと同じ確認値で照合します。GitHub のブランチと PR も確認してください。',
          'The outcome of the creation could not be confirmed. Pressing the button again checks it with the same confirmation value. Also check the branches and PRs on GitHub.',
        ),
      { cause: error },
    );
  }
}
