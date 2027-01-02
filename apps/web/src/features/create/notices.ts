import { ApiError } from '@/lib/api';
import { text, type Text } from '@/lib/locale';
import type { NewTaskInput } from '@/lib/types';
import { messageOf, type Problem } from './draft';

/** 送った後の失敗。check が返すものと同じく、出したまま言語を切り替えても追従するよう、文は読むたびに作る。 */
export const replyProblem = (error: unknown, outdated: boolean): Problem => ({
  outdated,
  get message() {
    return messageOf(error);
  },
});

/** 別の画面へ移った後に、依頼できなかったと知らせる文。サーバーの原文は変えない。 */
export function failedNotice(error: unknown, uncertain: boolean): Text {
  const reason = error instanceof ApiError ? error.text : messageOf(error);
  const { ja, en } = typeof reason === 'string' ? { ja: reason, en: reason } : reason;
  return uncertain
    ? text(
        `依頼を登録できたか確認できませんでした。入力は「新しい依頼」に残っています。${ja}`,
        `Sacty could not confirm whether the task was registered. Your input is kept in “New task”. ${en}`,
      )
    : text(
        `依頼は登録されませんでした。入力は「新しい依頼」に残っています。${ja}`,
        `The task was not registered. Your input is kept in “New task”. ${en}`,
      );
}

/**
 * 送信が済んだ知らせ。同じ Issue の依頼が前からあると、その依頼が返る。応答からは見分けられないので、
 * 新しく登録したとも、今回の選択で動くとも言わない。opened は、その依頼をそのまま開いたとき。
 */
export function sentNotice({ issue, issue_url }: NewTaskInput, opened: boolean): Text {
  if (issue === undefined && issue_url === undefined)
    return opened
      ? text('依頼を開きました', 'Task opened')
      : text(
          '依頼の送信が終わりました。一覧で確認できます',
          'Your task has been sent. You can check it in the task list',
        );
  return opened
    ? text(
        'この Issue の依頼を開きました。前からある依頼なら、今回の選択は反映されていないことがあります',
        'Opened the task for this Issue. If it already existed, the choices you just made may not have been applied',
      )
    : text(
        'Issue の送信が終わりました。依頼は一覧で確認できます。前からある依頼なら、今回の選択は反映されていないことがあります',
        'The Issue has been sent. You can check its task in the task list. If it already existed, the choices you just made may not have been applied',
      );
}
