const messages = {
  secret: '公開先の認証情報を取得できません。参照名とログイン状態を確認してください',
  changed: '公開先の設定、版、親または本文が前回と異なります。反映を中止しました',
  unreadable: '公開先のページ全体を確認できません。接続先と読み取り権限を確認してください',
  unreachable: '公開先に接続する前に終了し、反映は送っていません。接続先とネットワークを確認してください',
  rejected: '公開先が反映を受け付けませんでした。ページと書き込み権限を確認してください',
  unknown: '反映結果を確認できません。再送せず、公開先を確認して照合してください',
} as const;

export type PageFailure = keyof typeof messages;

/** Never carries a cause, which could quote the credential or an answer of the service. */
export class PageError extends Error {
  /** Only `unknown` leaves open whether the page was written. */
  readonly code: PageFailure;
  /** The affected page, if an unconfirmed write is known to concern it. */
  readonly id?: string;

  /** A denied read is actionable without forwarding any upstream details. */
  readonly accessDenied?: true;

  constructor(code: PageFailure, id?: string, status?: number) {
    super(messages[code]);
    this.name = 'PageError';
    this.code = code;
    if (id !== undefined) this.id = id;
    if (status === 401 || status === 403) this.accessDenied = true;
  }
}
