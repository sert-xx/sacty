const messages = {
  invalid: '取得元の指定を確認してください',
  denied: 'この取得元は許可されていません。運用設定の git_access を確認してください',
  local: 'Git から取得した内容は、手元の場所を参照できません。HTTPS か SSH の URL を指定してください',
  login: '認証できません。運用設定の認証情報または SSH エージェントと、読取の権限を確認してください',
  host_key: 'SSH の接続先を確認できません。運用者がホスト鍵の一覧に正しい鍵を登録してください',
  moved: '別の URL へ転送されました。転送先を確かめ、正式な URL を指定してください',
  missing: '見つかりません。場所と読取の権限を確認してください',
  version: '指定した版がありません。ブランチ、タグ、コミットを確認してください',
  repository: '手元のリポジトリを開けません。最上位の場所、所有者、読取の権限を確認してください',
  submodule: 'サブモジュールの取得元が分かりません。.gitmodules を確認してください',
  uninitialized: 'サブモジュールが取り込まれていません。手元で取り込んでから、もう一度実行してください',
  link: 'リンクの先は読みません。実体のファイルまたはフォルダーを置いてください',
  unreadable: '通常のファイルとして読めません。種類、複数リンク、読取の権限を確認してください',
  limit: '読取の上限を超えました。対象を減らすか、大きなファイルを分けてください',
  unsupported: 'SHA-256 形式の Git リポジトリには対応していません',
  unreachable: '取得元に接続できません。URL、接続、取得元の状態を確認してください',
  timeout: '取得が制限時間を超えました。接続を確認し、もう一度実行してください',
  cancelled: '取得を取り消しました',
  git: 'git を起動できません。SSH の URL では ssh も必要です。制御側の実行環境を確認してください',
} as const;

export type GitSourceFailure = keyof typeof messages;

/** Shown to people. It never holds a secret, a path on this host or the output of Git. */
export class GitSourceError extends Error {
  readonly code: GitSourceFailure;

  /** The place is a URL without credentials, a reference or a path inside the repository. */
  constructor(code: GitSourceFailure, place?: string, detail: string = messages[code]) {
    super(place === undefined ? detail : `${place}: ${detail}`);
    this.name = 'GitSourceError';
    this.code = code;
  }
}
