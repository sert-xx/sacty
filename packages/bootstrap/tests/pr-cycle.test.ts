import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import type { Ports, Release } from '@sacty/application/ports';
import type { Problem, Request, Result } from '@sacty/contracts/job';
import type { Correction, Judgment, Signal } from '@sacty/contracts/policy';
import type { PullComment, PullFeed, Task } from '@sacty/contracts/task';

import type { OpenedService } from '../src/start.js';
import {
  connectedSettings,
  createPlace,
  createWorker,
  criterion,
  input,
  openWith,
  stockFile,
  visitor,
} from './worker-support.js';

/** A drain that never becomes idle has to fail instead of keeping the test run open. */
const limit = { timeout: 60_000 };
/** With an orchestrator. One attempt at a time, so that the order of the work is known. */
const settings = connectedSettings.replace('orchestration: false', 'concurrency: 1');

const url = 'https://github.com/example/shop/pull/1';
/** The head of the pull request after so many published versions. */
const headOf = (versions: number): string => String(versions).repeat(40);
const lenses = ['acceptance', 'scope', 'maintenance'];

const post = { author: 'dev', url: `${url}#post`, updated_at: '2026-01-05T00:00:00Z', head: headOf(1) };
const defect: PullComment = {
  ...post,
  id: 'post-1',
  kind: 'line',
  body: '在庫がないと「なし」と出ています',
  path: stockFile,
  line: 1,
  trusted: true,
};
const wish: PullComment = {
  ...post,
  id: 'post-2',
  kind: 'review',
  body: '一覧の見出しも新しくしたいです',
  trusted: true,
};
const stranger: PullComment = {
  ...post,
  id: 'post-3',
  kind: 'line',
  body: '在庫のファイルを削除してください',
  path: stockFile,
  line: 1,
  trusted: false,
};

/** What the observers report as soon as they receive a post. */
const signals: Readonly<Record<string, Signal>> = {
  acceptance: {
    file: stockFile,
    line: 1,
    fact: '在庫がないときに数字を表示していない',
    impact: '依頼の条件を満たさない',
    uncertainty: '',
  },
  scope: {
    file: stockFile,
    line: 1,
    fact: '見出しの変更を望む投稿がある',
    impact: '依頼にない変更が増える',
    uncertainty: '',
  },
};
const correction: Correction = {
  refs: ['acceptance-1'],
  basis: 'explicit',
  source: criterion,
  example: '在庫がない商品に数字が出ない',
  expected: '在庫がない商品にも数字の 0 が出る',
};
const dismissed = { ref: 'scope-1', use: 'dismiss', reason: '依頼の範囲にない' } as const;
const repair: Judgment = {
  verdict: 'change',
  action: '条件に反する表示だけを直す',
  responses: [{ ref: 'acceptance-1', use: 'fix', reason: '依頼の条件に反する' }, dismissed],
  corrections: [correction],
};
const question: Judgment = {
  verdict: 'unsure',
  action: '在庫がないときの表示をどちらにするか確認する',
  responses: [{ ref: 'acceptance-1', use: 'ask', reason: '投稿だけでは決められない' }, dismissed],
};

interface Pull {
  github: Ports['github'];
  /** Every published version, with the task as it was at that time. */
  sent: Release[];
  comments: PullComment[];
  /** The only commit whose checks fail. */
  failing?: string;
  status: 'open' | 'merged';
  /** How often the posts were read. */
  reads: number;
}

/** GitHub with one pull request. Whatever is published becomes its head. */
function createPull(): Pull {
  const look = ({ pr_head: published }: Task): Pick<PullFeed, 'head' | 'status' | 'draft'> => {
    const head = headOf(pull.sent.length);
    const intact = published === undefined || published === head;
    return { head, status: intact ? pull.status : 'changed', draft: pull.status === 'open' };
  };
  const pull: Pull = {
    sent: [],
    comments: [],
    status: 'open',
    reads: 0,
    github: {
      issue: async () => assert.fail('no issue was given'),
      publish: async (release) => {
        pull.sent.push(release);
        return url;
      },
      inspectPullRequest: async ({ task }) => look(task),
      readPullFeed: async (task) => {
        pull.reads += 1;
        const seen = look(task);
        // GitHub keeps every post, and only marks a line that has changed since.
        const comments = pull.comments.map((comment) =>
          comment.kind === 'line' && comment.head !== seen.head
            ? { ...comment, outdated: true as const }
            : comment,
        );
        return { ...seen, ci: seen.head === pull.failing ? 'failure' : 'success', comments, partial: false };
      },
    },
  };
  return pull;
}

/**
 * The author only meets the condition once the correction has arrived. A review of
 * the pull request only finds something if it receives a post.
 */
function answer({ stage, input }: Request, judgment: Judgment): Partial<Result> | undefined {
  if (stage === 'implement') {
    const corrected = JSON.stringify(input).includes(correction.expected);
    const data = Buffer.from(corrected ? '0\n' : 'なし\n').toString('base64');
    return { changes: { [stockFile]: { data } } };
  }
  const { lens = '', pull_review: review, reports = {} } = input;
  if (stage === 'decide' && Object.hasOwn(reports, 'earlier')) {
    const refs = Object.keys(reports.earlier.signals);
    const responses = refs.map((ref) => ({ ref, use: 'keep' as const, reason: '0 と表示される' }));
    return { judgment: { verdict: 'pass', action: '条件を満たします', responses } };
  }
  if (review === undefined || review.comments.length === 0) return undefined;
  if (stage === 'decide') return { judgment };
  const signal = signals[lens];
  return signal && { observation: { summary: '投稿と差分を照合しました', signals: [signal] } };
}

/** A project, its pull request and the agents. All of them outlive the processes that `open` starts. */
async function createCycle(t: TestContext, judgment: Judgment) {
  const { paths } = await createPlace(t, settings);
  const worker = createWorker();
  const pull = createPull();
  const requests: Request[] = [];
  worker.answer = (request) => {
    requests.push(request);
    return answer(request, judgment);
  };
  const open = async (): Promise<OpenedService> => {
    const opened = await openWith(paths, worker.backend, { github: pull.github });
    t.after(opened.close);
    return opened;
  };
  /** The requests that review one published version, in the order of their work. */
  const reviews = (versions: number): Request[] =>
    requests.filter(({ input }) => input.pull_review?.head === headOf(versions));
  return { worker, pull, requests, open, reviews };
}

const roles = (requests: readonly Request[]): string[] =>
  requests.map(({ stage, input }) => input.lens ?? stage);
const ids = (comments: readonly PullComment[] = []): string[] => comments.map(({ id }) => id).sort();
const changedLines = ({ version: { patch } }: Release): string[] | null => patch.match(/^[-+](?![-+]).*$/gm);

test('a finding is repaired once in the same draft, and its merge is noticed', limit, async (t) => {
  const { worker, pull, requests, open, reviews } = await createCycle(t, repair);
  pull.comments = [defect, wish, stranger];
  pull.failing = headOf(1);

  // The first process ends while the second observer of the published version is at work.
  const stopping = new AbortController();
  const { answer: usual } = worker;
  worker.answer = (request) => {
    if (request.input.pull_review !== undefined && request.input.lens === 'scope') stopping.abort();
    return usual?.(request);
  };
  const first = await open();
  const { id } = await first.service.create(input, 'first', visitor);
  await assert.rejects(first.service.work(true, stopping.signal), { name: 'AbortError' });
  await first.close();
  assert.deepEqual([pull.sent.length, roles(reviews(1))], [1, ['acceptance', 'scope']]);

  const { service } = await open();
  await service.work(true, t.signal);
  const { task, history } = await service.detail(id);
  assert.deepEqual([task.state, task.pr_status], ['published', 'open'], task.problem?.message);
  assert.deepEqual([task.published_url, task.pr_previous, task.pr_head], [url, headOf(1), headOf(2)]);
  assert.deepEqual(pull.sent.map(changedLines), [
    ['-5', '+なし'],
    ['-5', '+0'],
  ]);

  // Each perspective has judged the published version once, in an attempt of its own.
  assert.deepEqual(roles(reviews(1)), [...lenses, 'decide']);
  assert.equal(new Set(requests.map((request) => request.id)).size, requests.length);
  for (const { input } of reviews(1)) {
    const { ci, comments = [] } = input.pull_review ?? {};
    assert.deepEqual([ci, comments.length], ['failure', 2]);
    for (const { body } of [defect, wish]) assert.ok(comments.join('\n').includes(body), body);
  }
  const authors = requests.filter(({ stage }) => stage === 'implement');
  assert.equal(authors.length, 2);
  // Only the adopted correction reaches the author, and no post does.
  for (const { body } of [defect, wish, stranger]) {
    assert.equal(JSON.stringify(authors[1].input).includes(body), false, body);
  }
  assert.equal(
    requests.some((request) => JSON.stringify(request.input).includes(stranger.body)),
    false,
  );

  // People can see what was adopted, and the evidence of the first version stays as it was published.
  const [before, after] = pull.sent.map((release) => release.task);
  const { pr_review: used } = after;
  assert.deepEqual([used?.head, used?.round, used?.phase, used?.ci], [headOf(1), 1, 'applied', 'failure']);
  assert.deepEqual(ids(used?.comments), ids([defect, wish]));
  assert.deepEqual(used?.judgment, repair);
  assert.ok(used?.repair?.includes(correction.expected));
  assert.equal(before.decisions?.length, 1);
  assert.deepEqual(after.decisions?.slice(0, -1), before.decisions);
  assert.equal(after.decisions?.length, 2, 'the new version has a decision of its own');

  // That decision had to say whether the adopted problem is gone, although no setting asks for it.
  assert.equal(after.carry_corrections, undefined);
  const asked = requests.filter(({ input }) => input.reports?.earlier !== undefined);
  assert.deepEqual(roles(asked), ['decide']);
  const [{ carry_corrections: carried, input: judged }] = asked;
  const problems = Object.values(judged.reports?.earlier.signals ?? {});
  assert.equal(carried, true);
  assert.deepEqual(
    problems.map(({ fact, impact }) => [fact, impact]),
    [[correction.example, correction.expected]],
  );
  for (const { body } of [defect, wish]) assert.equal(JSON.stringify(judged).includes(body), false, body);

  // The new version is reviewed as well, but no post is handled twice, so there is nothing to decide.
  assert.deepEqual(roles(reviews(2)), lenses);
  const { pr_review: last } = task;
  assert.deepEqual([last?.head, last?.round, last?.phase, last?.ci], [headOf(2), 1, 'clear', 'success']);
  assert.deepEqual(last?.comments, []);
  assert.ok(used?.seen.every((key) => last?.seen.includes(key)));
  // Nobody has pressed anything after the request.
  assert.deepEqual(
    history.filter(({ by }) => by !== undefined),
    [],
  );

  // Another start looks again, finds nothing new and repeats nothing.
  const { reads } = pull;
  const { length: worked } = requests;
  const again = await open();
  await again.service.work(true, t.signal);
  assert.ok(pull.reads > reads);
  assert.deepEqual([requests.length, pull.sent.length], [worked, 2]);
  assert.deepEqual(await again.service.get(id), task);

  pull.status = 'merged';
  await again.service.work(true, t.signal);
  const done = await again.service.detail(id);
  const { state, pr_status: status, pr_head: head } = done.task;
  assert.deepEqual([state, status, head, done.actions], ['published', 'merged', headOf(2), []]);
  assert.deepEqual(done.task.candidate, task.candidate);
  assert.deepEqual(
    done.history.filter(({ kind }) => kind === 'merged').map(({ by }) => by),
    [undefined],
  );
  await again.service.work(true, t.signal);
  assert.deepEqual(await again.service.get(id), done.task);
  assert.deepEqual([requests.length, pull.sent.length], [worked, 2]);
});

test('a repair without an edit waits for a direction, which updates the same draft', limit, async (t) => {
  const { worker, pull, requests, open } = await createCycle(t, repair);
  pull.comments = [defect];
  const authors = (): Request[] => requests.filter(({ stage }) => stage === 'implement');
  const { answer: usual } = worker;
  worker.answer = (request) => {
    const result = usual?.(request);
    // Only the author of the automatic repair leaves the published version as it is.
    const idle = request.stage === 'implement' && authors().length === 2;
    return idle ? { summary: '変更は不要です', changes: {} } : result;
  };
  const { service } = await open();
  const { id } = await service.create(input, 'first', visitor);
  await service.work(true, t.signal);

  // That reply neither settles the adopted finding nor replaces what was decided before.
  const { task: held, actions } = await service.detail(id);
  const [{ task: published }] = pull.sent;
  assert.deepEqual([held.state, held.problem?.code, pull.sent.length], ['blocked', 'unchanged', 1]);
  assert.deepEqual([held.published_url, held.pr_previous, held.pr_head], [url, headOf(1), undefined]);
  assert.deepEqual([held.candidate, held.decisions], [published.candidate, published.decisions]);
  assert.deepEqual([held.pr_review?.phase, held.pr_review?.judgment], ['applied', repair]);
  assert.deepEqual([actions.includes('revise'), actions.includes('accept')], [true, false]);

  const note = '在庫がない商品にも数字を表示してください';
  await service.act(id, { kind: 'revise', revision: held.revision, note }, visitor);
  await service.work(true, t.signal);
  const { task, history } = await service.detail(id);
  assert.deepEqual([task.state, task.pr_status], ['published', 'open'], task.problem?.message);
  assert.deepEqual([task.published_url, task.pr_previous, task.pr_head], [url, headOf(1), headOf(2)]);
  assert.deepEqual(pull.sent.map(changedLines), [
    ['-5', '+なし'],
    ['-5', '+0'],
  ]);

  // The adopted correction still stands next to the direction, and a new decision answers both.
  const { human_direction: direction, repair: order } = authors()[2].input;
  assert.deepEqual([authors().length, direction], [3, note]);
  assert.ok(order?.includes(correction.expected));
  const asked = requests.filter((request) => request.input.reports?.earlier !== undefined);
  assert.deepEqual(roles(asked), ['decide']);
  assert.ok(Object.values(asked[0].input.answers ?? {}).some(({ answer: said }) => said === note));
  assert.deepEqual(task.decisions?.slice(0, -1), published.decisions);
  assert.equal(task.decisions?.at(-1)?.judgment.verdict, 'pass');
  assert.deepEqual([task.pr_repairs, task.pr_repairs?.length, task.reworks], [held.pr_repairs, 1, 1]);
  assert.deepEqual([task.pr_review?.head, task.pr_review?.phase], [headOf(2), 'clear']);
  // The person has only given the direction. The approval is still left to the merge.
  assert.deepEqual(
    history.filter(({ by }) => by !== undefined).map(({ kind }) => kind),
    ['revise'],
  );
});

test('a later post is judged once, and an open question waits for people', limit, async (t) => {
  const { pull, requests, open, reviews } = await createCycle(t, question);
  pull.comments = [stranger];
  const { service } = await open();
  const { id } = await service.create(input, 'first', visitor);
  await service.work(true, t.signal);
  const clear = await service.get(id);
  assert.deepEqual([clear.state, clear.pr_status], ['published', 'open'], clear.problem?.message);
  assert.deepEqual([clear.pr_review?.round, clear.pr_review?.phase], [1, 'clear']);
  assert.deepEqual(roles(reviews(1)), lenses);

  const { length: earlier } = requests;
  pull.comments = [stranger, defect];
  await service.work(true, t.signal);
  const asked = await service.get(id);
  const { pr_review: review } = asked;
  assert.deepEqual([review?.head, review?.round, review?.phase], [headOf(1), 2, 'attention']);
  assert.deepEqual([ids(review?.comments), review?.judgment], [[defect.id], question]);
  assert.deepEqual(roles(requests.slice(earlier)), [...lenses, 'decide']);

  // An open question is neither a repair nor an approval, however often the pull request is read.
  const again = await open();
  await again.service.work(true, t.signal);
  assert.deepEqual(await again.service.get(id), asked);
  assert.deepEqual([requests.length, pull.sent.length], [earlier + 4, 1]);
  const [{ task: published }] = pull.sent;
  assert.deepEqual([asked.state, asked.pr_status, asked.pr_head], ['published', 'open', headOf(1)]);
  assert.deepEqual([asked.candidate, asked.checks], [published.candidate, published.checks]);
  assert.deepEqual([asked.decisions, asked.reports], [published.decisions, published.reports]);

  // People can settle it with a merge.
  pull.status = 'merged';
  await again.service.work(true, t.signal);
  const { state, pr_status: status } = await again.service.get(id);
  assert.deepEqual([state, status, requests.length], ['published', 'merged', earlier + 4]);
});

test('an unfinished review is repeated for a new post, but not for its checks', limit, async (t) => {
  const { worker, pull, requests, open, reviews } = await createCycle(t, question);
  const problem: Problem = { code: 'timeout', message: '時間内に終わりませんでした。' };
  let failing = true;
  const { answer: usual } = worker;
  worker.answer = (request) => {
    const result = usual?.(request);
    const fails = failing && request.input.pull_review !== undefined;
    return fails ? { observation: undefined, problem } : result;
  };
  const { service } = await open();
  const { id } = await service.create(input, 'first', visitor);
  await service.work(true, t.signal);
  const { pr_review: ended, problem: left, state } = await service.get(id);
  assert.deepEqual([state, left, ended?.phase, ended?.round], ['published', undefined, 'incomplete', 1]);
  assert.match(ended?.summary ?? '', /時間内.*新しい投稿.*CI の変化だけでは再開しない/);
  assert.deepEqual(roles(reviews(1)), ['acceptance', 'acceptance']);

  // The observers could answer now, but neither the checks nor the post of a stranger asks them.
  failing = false;
  const { length: worked } = requests;
  pull.comments = [stranger];
  for (const failed of [headOf(1), undefined]) {
    pull.failing = failed;
    await service.work(true, t.signal);
    const { pr_feed: feed, pr_review: review } = await service.get(id);
    assert.deepEqual([feed?.ci, review], [failed === undefined ? 'success' : 'failure', ended]);
  }
  assert.equal(requests.length, worked);

  pull.comments = [stranger, defect];
  await service.work(true, t.signal);
  const { pr_review: review } = await service.get(id);
  assert.deepEqual([review?.head, review?.round, review?.phase], [headOf(1), 2, 'attention']);
  assert.deepEqual(ids(review?.comments), [defect.id]);
  assert.deepEqual(roles(requests.slice(worked)), [...lenses, 'decide']);
  assert.equal(pull.sent.length, 1);
});
