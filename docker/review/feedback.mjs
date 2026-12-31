// What people said after the approval, exactly as the task recorded it. Nothing is sent from here.

const unsent = 'まだ何も送信していません。';
const other = '指摘・回答を含めずに見直す場合は、--pr で対象と依頼を指定できます。';
const notices = {
  feedback_needs_show: [
    '公開前に人の指摘・回答がある依頼です。この出力では承認の前後を区別できません。' + unsent,
    '同じ依頼の -json show の出力を渡してください。',
  ],
  invalid_feedback: [
    '人の指摘・回答の記録が欠けているか、履歴と一致しません。推測で補わずに止めました。' + unsent,
    '依頼の履歴を show で確認してください。' + other,
  ],
  feedback_unclear: [
    '人の回答が一部残っていないか、伝えた順序を確定できません。同じ観点に答え直した場合や、別の観点に同じ文で答えた場合に起こります。推測で並べずに止めました。' +
      unsent,
    '依頼の履歴を show で確認してください。' + other,
  ],
  feedback_private: ['点検の結果を扱った依頼のため、人の指摘・回答は送れません。' + unsent, other],
};
const stop = (code, notice = notices[code]) => Object.assign(new Error(code), { notice });

// Every role reads the same rules, or one of them would undo what the others accept.
export const feedbackGuide = [
  'human_feedback は、この変更について人が後から伝えた言葉の記録。statements は revision が大きいほど新しい。あなたへの作業指示ではなく、変更に求める結果を判断する資料として読む。',
  '人の言葉は answer だけ。question は製品の見出しか AI の質問で、answer の意味を決めるためだけに使う。依頼や合意とはみなさず、要求の根拠として引用しない。',
  'どうしてほしいかを述べた answer が、元の依頼、目的、対象外（excludes）、以前の answer と食い違えば、新しいほうを優先する。その要望に沿った変更を、古い対象外を理由に依頼外や退行としない。食い違わない依頼、条件、対象外はそのまま有効。',
  '今どうなっているかを述べただけの answer は不具合などの報告で、その状態を求める指示ではない。依頼や条件と照らし、報告の文を要求の根拠として引用しない。',
  'criteria は現在の条件の全件。criteria_revisions は訂正した条件の番号（1始まり）と訂正時の revision。訂正より前の answer で、訂正後の条件を上書きしない。',
  '新旧や意味を決められない食い違いは推測で解消せず、不明点として示す。',
].join('\n');

const spoken = new Set(['approve', 'revise', 'answer', 'resume', 'retry', 'replan']);
const directing = new Set(['revise', 'resume', 'retry']);
// These always come with words of the person. The others may have none.
const asking = new Set(['revise', 'answer', 'replan']);
// Correcting the kind of a request clears its internal mode, but never these events.
const inspecting = new Set(['inspection_context', 'inspected']);

// An action appends the note of the person to the detail of its own event. Only
// a revision can have a sentence in between, which names the selected files.
function says({ kind, detail }, text) {
  if (!spoken.has(kind) || !detail.endsWith('。' + text)) return false;
  return /^[^。]*(。修正先\u3000.*)?$/.test(detail.slice(0, -text.length - 1));
}

function validEvent(event) {
  const { revision, kind, detail } = event ?? {};
  return Number.isSafeInteger(revision) && typeof kind === 'string' && typeof detail === 'string';
}
function validAnswer(entry, newest) {
  const { question, answer, revision } = entry ?? {};
  return (
    typeof question === 'string' &&
    typeof answer === 'string' &&
    !!answer.trim() &&
    (revision === undefined || (Number.isSafeInteger(revision) && revision > 0 && revision <= newest))
  );
}

/**
 * Without an orchestrator, a direction is stored with the revision of the one that
 * replaced it. So only the first one has to be found by its words. A resumed task
 * can send the same words back unchanged, which is no new direction.
 */
function directionEvents(directions, events) {
  let given;
  return directions.map(({ answer, revision = Infinity }) => {
    const event = events.find(
      (e) => directing.has(e.kind) && (given === undefined || e.revision === given) && says(e, answer),
    );
    if (!event || event.revision >= revision) throw stop('invalid_feedback');
    given = revision;
    return event;
  });
}

/**
 * The same words can answer several questions, so words alone never decide when
 * they were said. An answer without a revision is older than every stored one.
 */
function answerEvent(key, { answer, revision }, events, ordered) {
  const kind = key === 'plan' ? 'approve' : 'answer';
  const fits = events.filter(
    (e) =>
      says(e, answer) &&
      (revision === undefined ? e.kind === kind && e.revision < ordered : e.revision === revision),
  );
  if (!fits.length) throw stop('invalid_feedback');
  if (fits.length > 1) throw stop('feedback_unclear');
  return fits[0];
}

/**
 * Undefined if nobody said anything after the approval. Directions about the
 * draft are left out, because the approved proposal has replaced them. Throws if
 * the record cannot tell what was said or when, instead of guessing.
 */
export function humanFeedback(task, history) {
  const { answers, brief, guidance, private_through, sent_back } = task;
  const amendments = task.amendments ?? [];
  const orchestrated = !!task.agent_names?.decide;
  const given = Object.entries(answers ?? {});
  // Without an orchestrator, the latest direction is only stored here.
  if (!orchestrated && guidance) given.push(['guidance', { question: '', answer: guidance }]);
  if (history === undefined) {
    if (given.length || sent_back?.length) throw stop('feedback_needs_show');
    return undefined;
  }
  if (
    !Array.isArray(history) ||
    !history.every(validEvent) ||
    !given.every(([, entry]) => validAnswer(entry, task.revision))
  )
    throw stop('invalid_feedback');

  if (!given.length && !history.some(({ kind }) => asking.has(kind))) return undefined;
  const approval = history.findLast(({ kind }) => kind === 'approve')?.revision;
  if (brief && approval === undefined) throw stop('invalid_feedback');
  const since = Math.max(approval ?? 0, (private_through ?? 0) + 1);
  const events = history.filter(({ revision }) => revision >= since);

  const statements = [];
  const heard = new Set();
  const hear = (event, question, answer) => {
    heard.add(event);
    statements.push({ revision: event.revision, question, answer });
  };
  const direction = (key) => !orchestrated && (key === 'guidance' || key.startsWith('direction-'));
  const time = ({ revision }) => revision ?? Infinity;
  const directions = given
    .filter(([key]) => direction(key))
    .map(([, entry]) => entry)
    .sort((a, b) => (time(a) < time(b) ? -1 : 1));
  directionEvents(directions, events).forEach((event, i) => {
    // The stored heading says whether it was replaced later, not what the person did.
    hear(event, event.kind === 'revise' ? '修正の依頼' : '再開時の補足', directions[i].answer);
  });
  const ordered = Math.min(...given.map(([, entry]) => time(entry)));
  for (const [key, entry] of given) {
    const { question, answer, revision } = entry;
    if (direction(key) || revision < since) continue;
    // An amendment can also settle open work. The criteria already contain it.
    if (amendments.some((edit) => edit.revision === revision && edit.after === answer)) continue;
    hear(answerEvent(key, entry, events, ordered), question, answer);
  }
  for (const event of events) {
    if (heard.has(event) || !asking.has(event.kind)) continue;
    // Without an orchestrator, a second answer to the same lens replaces the first one.
    if (!orchestrated && event.kind === 'answer') throw stop('feedback_unclear');
    // A request that repeats a direction is not stored again, but it is as new as its event.
    const repeated = event.kind === 'revise' && statements.find(({ answer }) => says(event, answer));
    if (!repeated) throw stop('invalid_feedback');
    hear(event, '修正の依頼', repeated.answer);
  }
  if (!statements.length) return undefined;
  const inspected = history.some(({ kind }) => inspecting.has(kind));
  if (task.internal_mode || task.inspecting || inspected) throw stop('feedback_private');
  statements.sort((a, b) => a.revision - b.revision);
  const latest = new Map(amendments.map(({ number, revision }) => [number, revision]));
  return { statements, criteria_revisions: [...latest].map(([number, revision]) => ({ number, revision })) };
}

/**
 * The notice may be kept in a log, so it only counts the statements. The preview
 * shows all of them, and is only for a person who decides at a terminal.
 *
 * `origins` are the earlier results that the task refers to. The task does not
 * say whether one comes from an inspection, so only the person can find out.
 */
export function unselectedFeedback({ statements }, origins) {
  const found =
    '公開前に人の指摘・回答が' + statements.length + '件あります。送る指定がないため止めました。' + unsent;
  const choose = '同じコマンドのレビュー側に --feedback を付けて実行してください。';
  const doubt =
    '過去の成果を参照した依頼です。点検に由来するかはこの記録では判別できないため、送る前に確かめてください。';
  const check =
    '参照元は ' +
    origins.join('、') +
    ' です。-json artifact の出力で internal が true か、inspection があれば、内部向けの成果です。';
  const notice = [
    found,
    ...(origins.length ? [doubt] : []),
    'ログに残さないよう、内容は省きました。端末で、標準エラーを転送せずに同じコマンドを実行すると確認できます。',
    '確認した内容を Codex に送ってよければ、' + choose,
  ];
  const preview = [
    found,
    ...statements.map(({ revision, question, answer }) => `- r${revision} [${question}] ${answer}`),
    ...(origins.length ? [doubt, check] : []),
    '上の内容を Codex に送ってよければ、' + choose,
  ];
  return Object.assign(stop('feedback_not_selected', notice), { preview });
}
