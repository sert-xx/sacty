import { causeOf, sentence, statusOf } from '@/features/contexts/requests';
import type { Api } from '@/lib/api';
import { read, say } from '@/lib/locale';
import type {
  ProjectChange,
  ProjectEdit,
  ProjectEditResult,
  ProjectSettings,
  SettingsProposal,
} from '@/lib/types';
import { sentences } from './model';

export type SettingsApi = Pick<Api, 'get' | 'post'>;

const settingsPath = (project: string) => `/api/admin/projects/${encodeURIComponent(project)}/settings`;

// 管理トークンは呼び出しごとに受け取る。この層では保持せず、URL と本文にも入れない。
export function readSettings(
  api: SettingsApi,
  project: string,
  admin: string,
  signal?: AbortSignal,
): Promise<ProjectSettings> {
  return api.get<ProjectSettings>(settingsPath(project), { admin, signal });
}

/** 差分と影響を確かめるだけで、Git には書き込まない。 */
export async function checkChange(
  api: SettingsApi,
  project: string,
  edit: ProjectEdit,
  admin: string,
  signal?: AbortSignal,
): Promise<ProjectChange> {
  const { change } = await api.post<ProjectEditResult>(settingsPath(project), edit, { admin, signal });
  if (!change) throw new TypeError(say('差分のない応答です。', 'The response has no change.'));
  return change;
}

/**
 * 確認した内容を提案する。同じ値での再送は、作成済みの PR を返す照合になる。
 * 送信後の中断では書き込みを取り消せないため、signal は受け取らない。
 */
export async function proposeChange(
  api: SettingsApi,
  project: string,
  edit: ProjectEdit,
  preview: string,
  admin: string,
): Promise<SettingsProposal> {
  const { proposal } = await api.post<ProjectEditResult>(
    settingsPath(project),
    { ...edit, preview },
    { admin },
  );
  if (!proposal) throw new TypeError(say('提案のない応答です。', 'The response has no proposal.'));
  return proposal;
}

export interface SettingsFailure {
  /** 読むたびに今の言語の文になる。状態には、この文ではなく SettingsFailure ごと持つ。 */
  readonly message: string;
  /**
   * denied: 管理トークンの入力からやり直す。stale: 最新の設定を読み直す。
   * unknown: 提案の結果が分からない。unsent: 送っていないので、同じ操作をやり直せる。
   * refused: 入力か許可を直す。
   */
  kind: 'denied' | 'stale' | 'unknown' | 'unsent' | 'refused';
}

/** check は書き込みのない操作、send は PR の作成と照合。 */
export function describeSettingsFailure(error: unknown, phase: 'check' | 'send'): SettingsFailure {
  const status = statusOf(error);
  const cause = causeOf(error);
  const message = () => sentence(read(cause));
  if (status === 403)
    return failure('denied', () =>
      sentences(message(), say('管理トークンを入力し直してください。', 'Enter the admin token again.')),
    );
  if (status === 409) return failure('stale', message);
  if (status === 412) return failure('unsent', message);
  if (status && status < 500) return failure('refused', message);
  // 503 だけは、直す所をサーバーが説明する。ほかの文面は依頼の履歴を案内するので、ここでは使わない。
  const reason = () => (status === 503 ? message() : '');
  if (phase === 'send')
    return failure('unknown', () =>
      sentences(
        reason(),
        say(
          '提案の結果を確認できませんでした。PR ができている場合があります。「提案の結果を確認する」で、同じ内容を照合してください。',
          'The result of the proposal could not be confirmed. A PR may already exist. Select “Check proposal result” to check with the same content.',
        ),
      ),
    );
  return failure(
    'refused',
    () =>
      reason() ||
      say(
        '応答を確認できませんでした。Git には書き込んでいません。接続を確認して、もう一度お試しください。',
        'The response could not be confirmed. Nothing was written to Git. Check your connection and try again.',
      ),
  );
}

function failure(kind: SettingsFailure['kind'], message: () => string): SettingsFailure {
  return {
    kind,
    get message() {
      return message();
    },
  };
}
