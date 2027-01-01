// Read an existing PR only. Never run its checkout, its tests, or any Git hook.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { outbound } from '../../packages/system/src/outbound.ts';
import { readChecks } from './ci.mjs';
import { humanFeedback, unselectedFeedback } from './feedback.mjs';
import { digest } from './runner.mjs';
import { review } from './review.mjs';

const oid = /^[0-9a-f]{40}$/;

const unsent = 'まだ何も Codex に送信していません。';
const reconcile = 'reconcile で PR を照合してから、新しい -json show の出力を渡してください。';
const notices = {
  pr_unverified: ['発行した先端が記録されていないため、PR と照合できません。' + unsent, reconcile],
  pr_changed: [
    'PR の先端、基準ブランチ、所在のどれかが、発行した版の記録と異なります。' + unsent,
    reconcile + '一致しない版を見直す場合は、--pr で対象を直接指定できます。',
  ],
  pr_not_open: [
    'PR が開いていないため、指摘を同じ PR に反映できません。' + unsent,
    '閉じた PR を見直す場合は、--pr で対象を直接指定できます。',
  ],
};
const stop = (code) => Object.assign(new Error(code), { notice: notices[code] });

const runGH = promisify(execFile);
async function gh(args, signal) {
  const { stdout } = await outbound(
    'github',
    'https://github.com',
    () =>
      runGH('gh', args, {
        encoding: 'utf8',
        timeout: 60000,
        signal,
        killSignal: 'SIGKILL',
        maxBuffer: 16 * 1024 * 1024,
        env: {
          ...process.env,
          GH_HOST: 'github.com',
          GH_PROMPT_DISABLED: '1',
          GH_PAGER: 'cat',
          GH_NO_UPDATE_NOTIFIER: '1',
        },
      }),
    { signal },
  );
  return stdout;
}

// Same reserved paths as the worktree importer, with a narrower plain-text path grammar.
const reserved = new Set(
  (
    '.git .ssh .aws .gnupg .kube .docker .claude .codex .agents .kouba .mcp.json .npmrc .netrc .pypirc ' +
    '.sacty .sacty-v2 .credentials.json auth.json credentials credentials.json .git-credentials ' +
    'id_rsa id_dsa id_ecdsa id_ed25519 id_ed448 id_xmss id_ecdsa_sk id_ed25519_sk'
  ).split(' '),
);
function checkFile(path) {
  if (
    typeof path !== 'string' ||
    !/^[\w./@+[\]-]+$/.test(path) ||
    path
      .toLowerCase()
      .split('/')
      .some(
        (p) =>
          !p ||
          p.endsWith('.') ||
          reserved.has(p) ||
          p.startsWith('.env') ||
          /\.env(?:\.|$)|\.(pem|key|p12|pfx|keystore|jks|ppk|der)$/.test(p),
      )
  )
    throw new Error('unsupported_path');
}

// Task.Criteria uses the approved brief when present, then replays amendments in order.
// Both the wrapped show record and the raw publish record must yield the same conditions.
function effectiveCriteria(task, shown) {
  const active = [...((task.brief ?? task.input).criteria ?? [])];
  const edits = task.amendments ?? [];
  if (!Array.isArray(edits) || (edits.length && (!active.length || !Number.isSafeInteger(task.revision))))
    throw new Error('invalid_amendments');
  let revision = 0;
  for (const edit of edits) {
    const { number, before = '', after, revision: current } = edit ?? {};
    if (
      !Number.isSafeInteger(current) ||
      current <= revision ||
      current > task.revision ||
      !Number.isSafeInteger(number) ||
      number < 1 ||
      number > active.length + 1 ||
      typeof after !== 'string' ||
      !after ||
      after.trim() !== after ||
      [...after].length > 140 ||
      /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(after) ||
      active.some((s) => s.trim() === after) ||
      (number > active.length ? before !== '' : active[number - 1] !== before)
    )
      throw new Error('invalid_amendments');
    active[number - 1] = after;
    revision = current;
  }
  if (shown !== undefined && digest(shown) !== digest(active)) throw new Error('invalid_amendments');
  return active;
}

// Refuses a task with later words of a person unless the operator has chosen to send them.
export function published(input, { feedback: selected = false } = {}) {
  const task = input?.task ?? input;
  if (
    task?.state !== 'published' ||
    !task.github ||
    !oid.test(task.base) ||
    !task.input ||
    !Array.isArray(task.candidate?.paths) ||
    !task.candidate.paths.length
  )
    throw new Error('not_published');
  // Only with pr_first does the task know which commit was published.
  const issued =
    task.pr_first === true
      ? { head: task.pr_head, branch: task.branch, task: { id: task.id, revision: task.revision } }
      : undefined;
  if (issued && !oid.test(issued.head)) throw stop('pr_unverified');
  const { title, request, criteria } = task.input;
  const { goal, criteria: accepted, excludes } = task.brief ?? {};
  if (
    ![title, request, goal].every((s) => s === undefined || typeof s === 'string') ||
    ![criteria, accepted, excludes].every(
      (list) =>
        list === undefined ||
        list === null ||
        (Array.isArray(list) && list.every((s) => typeof s === 'string')),
    )
  )
    throw new Error('invalid_request');
  const active = effectiveCriteria(task, input.task ? input.criteria : undefined);
  const feedback = humanFeedback(task, input.task ? input.history : undefined);
  if (feedback && !selected) throw unselectedFeedback(feedback, task.input.from ?? []);
  return {
    url: task.published_url,
    publication: {
      repo: task.github,
      base: task.base,
      paths: task.candidate.paths,
      request: { title, request: request || title, criteria: active, goal, excludes },
      feedback,
      issued,
    },
  };
}

function matchFiles(files, diff) {
  const remaining = new Map(files.map((f) => [f.path, f]));
  const blocks = diff.split(/^diff --git /m);
  if (blocks.shift() !== '' || remaining.size !== files.length) throw new Error('unsupported_diff');
  for (const block of blocks) {
    const [header, ...lines] = block.split('\n');
    const match = /^a\/(\S+) b\/(\S+)$/.exec(header);
    if (!match || match[1] !== match[2]) throw new Error('unsupported_diff');
    const file = remaining.get(match[2]);
    const hunk = lines.findIndex((l) => l.startsWith('@@ '));
    if (!file || hunk < 0) throw new Error('unsupported_diff');
    const body = lines.slice(hunk);
    if (
      body.filter((l) => l.startsWith('+')).length !== file.additions ||
      body.filter((l) => l.startsWith('-')).length !== file.deletions
    )
      throw new Error('truncated_diff');
    remaining.delete(file.path);
  }
  if (remaining.size) throw new Error('truncated_diff');
}

export async function reviewPR({
  url,
  issue,
  alsoIssues = [],
  publication,
  include = [],
  rule = [],
  kind = 'code',
  read: fetch = gh,
  ...options
}) {
  const parts = /^https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9_.-]+)\/pull\/([1-9][0-9]*)$/i.exec(url);
  if (
    !parts ||
    ['.', '..'].includes(parts[1].split('/')[1]) ||
    (issue !== undefined && !/^[1-9][0-9]*$/.test(issue)) ||
    !Array.isArray(alsoIssues) ||
    alsoIssues.some((id) => typeof id !== 'string' || !/^[1-9][0-9]*$/.test(id) || id === String(issue)) ||
    new Set(alsoIssues).size !== alsoIssues.length
  )
    throw new Error('invalid_target');
  const repo = parts[1];
  if (
    publication &&
    (typeof publication.repo !== 'string' ||
      publication.repo.toLowerCase() !== repo.toLowerCase() ||
      issue !== undefined)
  )
    throw new Error('invalid_publication');
  const read = async (args) => {
    options.signal?.throwIfAborted();
    const text = await fetch(args, options.signal);
    options.signal?.throwIfAborted();
    return text;
  };
  const api = (path, ...args) =>
    read(['api', '--hostname', 'github.com', 'repos/' + repo + '/' + path, ...args]);
  [...include, ...rule].forEach(checkFile);
  const getIssue = async (id) =>
    JSON.parse(
      await read(['issue', 'view', String(id), '--repo', 'github.com/' + repo, '--json', 'title,body']),
    );
  const issued = publication?.issued;
  const fields =
    'headRefOid,baseRefOid,title,body,changedFiles,files' + (issued ? ',url,state,baseRefName' : '');
  const metadata = async () => {
    const p = JSON.parse(await read(['pr', 'view', url, '--json', fields]));
    if (
      !oid.test(p.headRefOid) ||
      !oid.test(p.baseRefOid) ||
      !p.changedFiles ||
      p.changedFiles !== p.files.length
    )
      throw new Error('incomplete_metadata');
    for (const f of p.files) checkFile(f.path);
    const text = issue ? await getIssue(issue) : p;
    const request = publication?.request ?? { title: text.title, request: text.body || text.title };
    // Only issues explicitly chosen by the operator enter the scope. Never
    // expand links in the issue body or follow cross-repository references.
    const related = [];
    for (const id of alsoIssues) {
      const other = await getIssue(id);
      related.push({ number: id, title: other.title, request: other.body || other.title });
    }
    return {
      head: p.headRefOid,
      // The base branch may move on. The published change still starts at its own base.
      base: issued ? publication.base : p.baseRefOid,
      files: p.files,
      request: related.length ? { ...request, alsoIssues: related } : request,
      ...(issued ? { pull: { url: p.url, state: p.state, branch: p.baseRefName } } : {}),
    };
  };
  const pinned = await metadata();
  if (issued) {
    const { pull, head } = pinned;
    // GitHub leads a former name to the renamed or transferred repository.
    const same = String(pull.url).toLowerCase() === url.toLowerCase();
    if (!same || head !== issued.head || pull.branch !== issued.branch) throw stop('pr_changed');
    if (pull.state !== 'OPEN') throw stop('pr_not_open');
  }
  if (
    publication &&
    (publication.base !== pinned.base ||
      digest([...publication.paths].sort()) !== digest(pinned.files.map((f) => f.path).sort()))
  )
    throw new Error('publication_changed');
  const diff = await api(
    'compare/' + pinned.base + '...' + pinned.head,
    '-H',
    'Accept: application/vnd.github.diff',
  );
  matchFiles(pinned.files, diff);
  const fromGit = async (paths, sha) => {
    const entries = [];
    for (const path of new Set(paths)) {
      // Dynamic routes such as projects/[id] are literal repository paths.
      const encoded = path.split('/').map(encodeURIComponent).join('/');
      const res = JSON.parse(await api('contents/' + encoded + '?ref=' + sha));
      if (res.type !== 'file' || res.path !== path || res.encoding !== 'base64' || !res.content)
        throw new Error('missing_source');
      const bytes = Buffer.from(res.content, 'base64');
      if (bytes.length !== res.size || bytes.includes(0)) throw new Error('invalid_source');
      entries.push([path, new TextDecoder('utf-8', { fatal: true }).decode(bytes)]);
    }
    return Object.fromEntries(entries);
  };
  const sources = await fromGit(include, pinned.head);
  const request = rule.length
    ? { ...pinned.request, projectRules: await fromGit(rule, pinned.base) }
    : pinned.request;
  const matches = async () => digest(await metadata()) === digest(pinned);
  if (!(await matches())) throw new Error('stale');
  const feedback = publication?.feedback;
  const snapshot = { kind, request, ...(feedback ? { human_feedback: feedback } : {}), diff, sources };
  const checks = issued && (() => readChecks(api, issued.head));
  const result = await review({ ...options, snapshot, checks });
  result.pr = {
    url,
    issue,
    ...(alsoIssues.length ? { alsoIssues } : {}),
    ...(feedback ? { feedback: feedback.statements.length } : {}),
    base: pinned.base,
    head: pinned.head,
    include,
    rule,
    requestSource: publication ? 'task' : issue ? 'issue' : 'pr',
    ...(issued ? { task: issued.task } : {}),
  };
  try {
    if (!(await matches())) result.errors.push('stale');
  } catch {
    options.signal?.throwIfAborted();
    result.errors.push('unconfirmed');
  }
  if (result.errors.length) result.state = 'incomplete';
  return result;
}
