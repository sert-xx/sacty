import { checkLines, countChecks } from './ci.mjs';
import { codex, digest, failureCode, hash, pool } from './runner.mjs';
import { collect, lensJob } from './viewpoints.mjs';
import { decide, filterJob } from './filter.mjs';
import { addIndependent, independentJob } from './independent.mjs';

export const defaults = {
  code: ['C-1', 'C-2', 'C-4', 'C-6', 'C-15', 'C-18', 'X-1'],
  'user-doc': ['U-1', 'U-2', 'U-3', 'U-4', 'U-6', 'X-1'],
};

export function validateSnapshot(data) {
  const text = (s) => typeof s === 'string' && !!s.trim();
  if (
    !data ||
    !Object.hasOwn(defaults, data.kind) ||
    !text(data.diff) ||
    !(text(data.request) || (data.request && text(data.request.request))) ||
    !data.sources ||
    typeof data.sources !== 'object' ||
    Array.isArray(data.sources) ||
    Object.values(data.sources).some((s) => typeof s !== 'string')
  )
    throw new Error('invalid_snapshot');
}

// Advisory only. A failed lens cannot be replaced by a silent vote from another lens.
export async function review({
  snapshot,
  pack,
  parallel = 2,
  independent = false,
  invoke = codex,
  checks,
  signal,
}) {
  validateSnapshot(snapshot);
  const run = async (job) => {
    try {
      if (signal?.aborted) return { error: 'interrupted' };
      const result = await invoke(job, { signal });
      if (result.input !== digest(job)) return { error: 'mismatched_input' };
      return result;
    } catch (e) {
      return { error: failureCode(e) };
    }
  };
  const jobs = pack.lenses.map(({ id }) => lensJob(pack, id, snapshot));
  if (independent) jobs.push(independentJob(snapshot));
  const reports = await pool(jobs, parallel, run);
  if (signal?.aborted) throw new Error('interrupted');
  const extra = independent ? reports.pop() : undefined;
  const panel = collect(pack, reports);
  if (independent) addIndependent(panel, extra);
  const { issues, missing, limited } = panel;
  const result = {
    version: 1,
    state: 'advisory',
    target: digest(snapshot),
    patch: hash(snapshot.diff),
    skills: pack.revision,
    viewpoints: pack.lenses.map((l) => l.id),
    reports,
    independent: extra,
    issues,
    missing,
    limited,
    groups: [],
    errors: [],
  };
  if (missing.length) result.errors.push('missing_viewpoint');
  if (checks) {
    // Read as late as possible. The viewpoints have judged the change without it.
    result.ci = await checks();
    if (signal?.aborted) throw new Error('interrupted');
  }
  if (issues.length) {
    const known = result.ci ? { ...snapshot, ci: countChecks(result.ci) } : snapshot;
    result.selection = await run(filterJob(pack, known, issues));
    if (signal?.aborted) throw new Error('interrupted');
    try {
      result.groups = decide(snapshot, issues, result.selection.answer);
    } catch {
      result.errors.push('incomplete_selection');
    }
  }
  if (limited.length) result.state = 'partial';
  if (result.errors.length) result.state = 'incomplete';
  return result;
}

export const clean = (text) => String(text).replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, ' ');

export function render(r, { saved = false } = {}) {
  const lines = [
    r.pr ? r.pr.url + ' @ ' + r.pr.head : '差分 ' + r.patch.slice(0, 12),
    r.state === 'advisory'
      ? '観点別レビューの助言（承認・投稿なし）'
      : r.state === 'partial'
        ? '一部の観点は資料不足です。確認できた範囲の助言です。'
        : 'レビュー未完了。納品判断には使えません。',
    r.viewpoints.length +
      '観点' +
      (r.independent ? '＋独立再読' : '') +
      '、指摘・メモ ' +
      r.issues.length +
      '件、集約後 ' +
      r.groups.length +
      '件',
  ];
  if (r.pr?.feedback) lines.push('公開前の人の指摘・回答 ' + r.pr.feedback + '件を資料に含めました。');
  if (r.errors.length) lines.push('未完了 ' + r.errors.join('、') + ' ' + r.missing.join('、'));
  for (const [i, call] of [...r.reports, r.independent, r.selection].entries()) {
    if (call?.error)
      lines.push(
        (r.viewpoints[i] ?? (i === r.reports.length ? '独立再読' : '選別')) + ' の実行失敗 ' + call.error,
      );
  }
  for (const id of r.limited) {
    const record = r.reports[r.viewpoints.indexOf(id)].answer;
    lines.push(id + ' 確認範囲が限定されています。' + record.limitations.find((s) => s.trim()));
  }
  if (r.errors.includes('stale') || r.errors.includes('unconfirmed')) {
    lines.push('対象の版を再確認してください。以前の指摘は表示しません。');
  } else {
    if (r.ci) lines.push(...checkLines(r.ci));
    for (const [action, label] of [
      ['fix', '修正候補'],
      ['check', '要確認'],
    ]) {
      const groups = r.groups.filter((g) => g.action === action);
      lines.push(label + ' ' + groups.length + '件');
      for (const g of groups) {
        const details = g.ids.map((id) => r.issues.find((i) => i.id === id));
        if (g.guard) {
          lines.push('- ' + g.guard + '。元の指摘と根拠を照合してください。');
          for (const item of details)
            lines.push(
              '  [' +
                item.id +
                '] ' +
                item.title +
                (item.path ? ' （' + item.path + ' L' + item.line + '）' : ''),
            );
          continue;
        }
        const place = details.find((i) => i.path);
        lines.push(
          '- ' +
            g.title +
            (place ? ' （' + place.path + ' L' + place.line + '）' : '') +
            ' [' +
            g.ids.join(', ') +
            ']',
        );
        lines.push('  ' + g.reason);
        if (g.next) lines.push('  ' + g.next);
      }
    }
    if (r.errors.includes('incomplete_selection'))
      for (const i of r.issues) lines.push('未整理 ' + i.id + ' ' + i.title);
    lines.push(
      '別件 ' +
        r.groups.filter((g) => g.action === 'separate').length +
        '件、見送り ' +
        r.groups.filter((g) => g.action === 'dismiss').length +
        '件',
    );
    if (!saved)
      for (const g of r.groups) {
        if (['separate', 'dismiss'].includes(g.action))
          lines.push((g.action === 'separate' ? '別件' : '見送り') + ' [' + g.ids.join(', ') + '] ' + g.reason);
      }
    // Only a person adopts a finding. Nothing here starts the revision.
    if (r.pr?.task)
      lines.push(
        '採否は人が決めます。直す場合は、PR をドラフトのままにして、採用した内容だけを依頼します。検証後に同じ PR が更新されます。',
        '  sacty-v2 revise ' + r.pr.task.id + ' -rev ' + r.pr.task.revision + " -note '直す内容'",
      );
  }
  const notes = r.reports.filter(
    (x, i) => !r.limited.includes(r.viewpoints[i]) && x.answer?.limitations?.some((s) => s.trim()),
  ).length;
  if (r.limited.length) lines.push('資料不足で判断保留 ' + r.limited.length + '観点。');
  if (notes) lines.push('確認範囲の注記あり ' + notes + '観点。');
  lines.push(
    saved
      ? '全指摘、選別理由、観点ごとの記録は入力した JSON で確認できます。'
      : 'この実行の記録は保存していません。記録を残すには起動時に --json でファイルへ出力してください。',
  );
  return lines.map(clean).join('\n');
}
