const messages = {
  read: '規約の版を取得できません。取得元、参照、パス、Git の権限を確認してください',
  conflict: '規約または設定が更新されました。原文を読み直して変更を確認してください',
  write: '変更の保存を確認できません。対象ブランチと既存の PR を確認してください',
  policy: '指定した規約をこの方法で変更する権限がありません',
  interrupted:
    '提案ブランチは作成済みですが、PR の作成を中止しました。対象の Git の更新と共有の可否を確認してください',
  changed:
    '確認した内容と違う変更が、この提案のブランチか PR にあります。上書きはしていません。GitHub で内容を確認してください',
} as const;

export type ContextGitFailure = keyof typeof messages;

/** Shown to people. It never quotes the output of Git or a reply of GitHub. */
export class ContextGitError extends Error {
  readonly code: ContextGitFailure;

  /** The place is the name of a layer or a branch, or the address of a pull request. */
  constructor(code: ContextGitFailure, { place, cause }: { place?: string; cause?: unknown } = {}) {
    const message = messages[code];
    super(place === undefined ? message : `${place}: ${message}`, cause === undefined ? {} : { cause });
    this.name = 'ContextGitError';
    this.code = code;
  }
}

/** Replaces any failure by a known one, because the original could quote a secret. */
export async function expecting<T>(code: ContextGitFailure, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch {
    throw new ContextGitError(code);
  }
}
