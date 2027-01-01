import type { Exchange, HistoryEvent } from '@sacty/contracts/task';

import { row } from '../extra/output.js';
import { operatorName } from './labels.js';

/** What a reply without an edit announced. By the time a person reads it, that has usually happened. */
const announcement = /^(差分は同じです。)記録済みの検証結果を使い、AI の判断をやり直します。/;

/** What the overview calls the exchange where it only refers to it. */
export function exchangeName({ origin }: Exchange): string {
  return origin === undefined ? '最新の指摘と返答' : '起点と最新の指摘、返答';
}

/** Nothing is shortened here, because a limit or a negation often comes last. */
export function exchangeLines({ asked, between = 0, first, latest, origin }: Exchange): string[] {
  const lines: string[] = [];
  if (origin !== undefined) lines.push(...requestLines('起点の指摘', origin));
  if (between > 0) lines.push(row('間の指摘', `${between} 件`, '下の history で読めます'));
  lines.push(...requestLines('最新の指摘', asked));
  if (first !== undefined) {
    lines.push(row('最初の返答', `r${first.revision}`, '途中版での返答'), quoted(first));
  }
  if (latest === undefined) {
    lines.push('採用した返答はまだありません。下の報告と検証は依頼時の版のものです。');
  } else {
    lines.push(row(first === undefined ? '今回の返答' : '最新の報告', `r${latest.revision}`), quoted(latest));
  }
  lines.push('指摘と返答は、その時の発言です。採否や確定した条件を示すものではありません。');
  if (origin !== undefined) {
    lines.push(
      '起点の指摘の修正が止まり、最新の指摘で続けました。変わったファイルは最新の指摘の後の分だけなので、起点の指摘は差分全体で確かめてください。',
    );
  }
  if (first !== undefined) {
    lines.push('最初の返答の後にも報告があります。今の版でも同じかは、差分で確かめてください。');
  }
  return lines;
}

function requestLines(label: string, request: HistoryEvent): string[] {
  return [row(label, `r${request.revision}`, operatorName(request.by)), quoted(request)];
}

/** Every line is indented as in the history, so that none can pass for a line of the overview. */
function quoted({ detail, kind }: HistoryEvent): string {
  const text = kind === 'revise_unchanged' ? detail.replace(announcement, '$1') : detail;
  return `      ${text.replace(/\n/g, '\n      ')}`;
}
