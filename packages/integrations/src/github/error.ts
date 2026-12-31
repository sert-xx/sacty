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
  settings:
    '公開先は、GitHub での今の名前で確かめると、登録したプロジェクトの Git です。差分に sacty.project.yaml か repositories.yaml の変更があるため、PR を作成しませんでした。この依頼の PR も見つかりませんでした。このファイルを元の内容に戻す修正を依頼し、設定の変更は別に提案してください',
  renamed:
    '公開先のリポジトリは、GitHub で改名または移管されています。この依頼の PR は見つからず、今回も作成していません。運用設定とプロジェクトの定義の URL を今の名前に直し、新しい依頼を作成してください',
} as const;

export type GitHubFailure = keyof typeof messages;

/** Never carries a cause, which could quote a header or the output of a command. */
export class GitHubError extends Error {
  readonly code: GitHubFailure;
  /** The HTTP status with which GitHub refused a request, if its headers were requested. */
  readonly status: number | undefined;

  /** Only pass an address that has been compared with the expected repository. */
  constructor(code: GitHubFailure, url?: string, status?: number) {
    super(url === undefined ? messages[code] : `${messages[code]}。対象は ${url}`);
    this.name = 'GitHubError';
    this.code = code;
    this.status = status;
  }
}
