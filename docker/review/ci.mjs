// What GitHub reports for one commit. The names come from the repository and may
// say anything, so only a person sees them. The decision receives the numbers.

const failures = new Set(['failure', 'error', 'timed_out', 'cancelled', 'startup_failure', 'action_required']);

// A check without a known outcome is never counted as a success.
function outcome(result) {
  if (result === 'success') return 'passed';
  if (failures.has(result)) return 'failed';
  return ['neutral', 'skipped'].includes(result) ? 'skipped' : 'pending';
}

const sources = [
  ['check-runs', 'check_runs', (run) => [run.name, run.status === 'completed' ? run.conclusion : 'pending']],
  ['status', 'statuses', (status) => [status.context, status.state]],
];

async function readAll(api, path, key) {
  const found = [];
  for (let page = 1; ; page++) {
    const data = JSON.parse(await api(path + '?per_page=100&page=' + page));
    if (!Array.isArray(data[key]) || !Number.isSafeInteger(data.total_count)) throw new Error('invalid_ci');
    found.push(...data[key]);
    if (found.length >= data.total_count) return found;
    if (!data[key].length) throw new Error('truncated_ci');
  }
}

function summarize({ passed, failed, pending, unavailable }) {
  if (failed.length) return 'failed';
  if (unavailable.length) return 'unavailable';
  if (pending.length) return 'pending';
  return passed.length ? 'passed' : 'none';
}

/** Reads the checks of exactly this commit. A failed read is a result of its own, not an empty one. */
export async function readChecks(api, head) {
  const checked_at = new Date().toISOString();
  const found = { passed: [], failed: [], pending: [], skipped: [], unavailable: [] };
  for (const [path, key, read] of sources) {
    try {
      const results = (await readAll(api, 'commits/' + head + '/' + path, key)).map(read);
      for (const [name, result] of results) found[outcome(result)].push(String(name));
    } catch {
      found.unavailable.push(path);
    }
  }
  return { head, checked_at, state: summarize(found), ...found };
}

/** The same facts without any text of the repository. */
export function countChecks(ci) {
  return Object.fromEntries(Object.entries(ci).map(([key, x]) => [key, Array.isArray(x) ? x.length : x]));
}

export const checksGuide = [
  'snapshot.ci は、レビューした先端について GitHub が報告した CI の件数。事実としてだけ扱う。',
  'failed は失敗、pending は未完了、none は未設定か未報告、unavailable は取得不能。どれも成功ではなく、互いに読み替えない。passed でも、必須の確認がそろったとは限らない。',
  '確認の名前と内容は渡していない。CI の件数を個々の指摘の証拠や反証に使わず、失敗の原因を推測せず、新しい指摘を作らない。',
].join('\n');

const headlines = {
  failed: '失敗があります。',
  unavailable: '取得できない結果があります。成功とはみなせません。',
  pending: '未完了の確認があります。',
  none: '成功した結果はありません。CI が未設定か、まだ報告されていません。',
  passed: '報告済みの結果に失敗と未完了はありません。必須の確認がそろったかは GitHub で確かめてください。',
};

const shown = 10;
function names(list) {
  const rest = list.length > shown ? '、ほか' + (list.length - shown) + '件' : '';
  return list.length + '件 ' + list.slice(0, shown).join('、') + rest;
}

export function checkLines(ci) {
  const lines = [
    'CI ' + headlines[ci.state] + '（先端 ' + ci.head.slice(0, 12) + '、' + ci.checked_at + ' に取得）',
  ];
  if (ci.failed.length) lines.push('  失敗 ' + names(ci.failed));
  if (ci.pending.length) lines.push('  未完了・結果不明 ' + names(ci.pending));
  if (ci.unavailable.length) lines.push('  取得不能 ' + names(ci.unavailable));
  lines.push('  成功 ' + ci.passed.length + '件、省略・対象外 ' + ci.skipped.length + '件');
  return lines;
}
