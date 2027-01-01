// 依頼を送れなかったときの、理由の見分けと、画面に示す文。
import { ApiError } from '@/lib/api';
import { read, say, type Text } from '@/lib/locale';

/** 呼んだ時の言語の文。原因を持っておけば、言語を切り替えた後も、同じ失敗を今の言語で示せる。 */
export function messageOf(error: unknown): string {
  return error instanceof ApiError
    ? read(error.text)
    : say('操作に失敗しました。状態を確認してください。', 'The operation failed. Check the current state.');
}

/**
 * サーバーか手前の入口が受け付けなかったか。応答がないときと 5xx は、登録済みの可能性がある。
 * 送り直しへの断りからは、先の送信が登録されなかったとは分からない。その区別は控えの側で行う。
 */
export function isRefused(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

/**
 * 見せたプロジェクトの内容が古い可能性がある断り。対象の改名、削除、許可の取消しは 400 で届き、
 * 入力の誤りと区別できないので、どちらも今の内容を読み直す。依頼は自動で送り直さない。
 */
export function needsReread(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 400 || error.status === 409);
}

/** 照合に使う、サーバーの原文。英語の message は、状態ごとの案内が前に付くので使わない。 */
const originalOf = (message: Text | string): string => (typeof message === 'string' ? message : message.ja);

/**
 * 断られた理由が、確認した内容の更新だけか。API は理由を文でしか返さないので、サーバーの文で見分ける。
 * 文が変わって見分けられなければ、変更点の案内と重なっても、エラーを隠さず残す。
 */
export function isOutdated(error: unknown): boolean {
  // 規約の指定への断りは、直接書いたものから Git での登録に替わったときに届く。読み直すと、規約の欄はなくなる。
  const updated =
    /確認した後に更新されました|規約の指定を外してから依頼してください|^指定した対象は .+ にありません/;
  return error instanceof ApiError && needsReread(error) && updated.test(originalOf(error.text));
}
