const messages = {
  unavailable: 'GitHub の操作を確認できません。gh のログイン、権限、対象を確認してください',
  truncated:
    'リポジトリが大きく、GitHub がファイルの一覧を途中で打ち切りました。ログインや権限の問題ではありません',
  issue: '対象は指定リポジトリの未完了 Issue に限ります',
  not_ready: '検証とレビューが完了した差分はありません',
  target: '承認した差分と公開先が一致しません。リポジトリ、ブランチと変更範囲を確認してください',
  publisher: 'この実行先からは公開できません。GitHub への公開に対応した実行先を設定してください',
  unwritten:
    'GitHub への公開を始められませんでした。今回はブランチも PR も作成していません。gh のログイン、権限、接続を確認してから、もう一度公開してください。Manager から公開する場合は、起動時の -publish と公開先の登録も確認してください',
  refused:
    'GitHub がブランチまたはドラフト PR の作成を拒否しました。権限、ブランチの規則、ドラフト PR を使えるリポジトリかを確認してください。専用ブランチが残っている場合があります',
  collision: '異なる内容のブランチまたは PR が存在します',
  changed:
    'この依頼の専用ブランチには PR がありますが、承認した差分のドラフトのままではありません。マージ、クローズ、下書きの解除、内容の変更を確かめ、この PR の扱いを決めるまで新しい依頼で作り直さないでください',
  base_moved:
    '基準ブランチが更新されています。この依頼の PR は見つかりませんでした。専用ブランチが残っていれば確認し、最新のコミットで新しい依頼を作成してください',
} as const;

export type GitHubFailure = keyof typeof messages;

/** Never carries a cause, which could quote a header or the output of a command. */
export class GitHubError extends Error {
  readonly code: GitHubFailure;

  /** Only pass an address that has been compared with the expected repository. */
  constructor(code: GitHubFailure, url?: string) {
    super(url === undefined ? messages[code] : `${messages[code]}。対象は ${url}`);
    this.name = 'GitHubError';
    this.code = code;
  }
}
