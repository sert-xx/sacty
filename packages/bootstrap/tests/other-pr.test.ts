import { join } from 'node:path';
import { loadSettings } from '../src/settings.js';
import { place, definition, url as registeredUrl } from './registered-support.js';
import { writeFile } from 'node:fs/promises';
import { PublicationError } from '@sacty/contracts/backend';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Ports, ReviewGateway } from '@sacty/application/ports';
import type { PullSnapshot, ReviewAnalysis, ReviewMessage } from '@sacty/contracts/reviews';
import { git } from './support.js';
import {
  advance,
  connect,
  connectedSettings,
  createPlace,
  createWorker,
  openWith,
  visitor,
  stockFile,
} from './worker-support.js';

const url = 'https://github.com/example/shop/pull/72';
const ask = { project: 'shop', url };
async function setup(t: TestContext, images?: Ports['images']) {
  const { shop, paths } = await createPlace(
    t,
    connectedSettings.replace('orchestration: false', 'concurrency: 1'),
  );
  const packet: PullSnapshot = {
    github: 'example/shop',
    number: 72,
    url,
    base: 'a'.repeat(40),
    head: git(shop, 'rev-parse', 'HEAD').trim(),
    branch: 'main',
    ref: 'feature',
    fork: false,
    open: true,
    writable: true,
    title: '在庫表示',
    body: '負の数を表示しない',
    ci: 'success',
    files: [{ path: stockFile, patch: '@@ -1 +1 @@\n-4\n+5' }],
    comments: [],
    omissions: [],
  };
  const worker = createWorker();
  const phases: string[] = [];
  const sent: ReviewMessage[] = [];
  const receipts = {
    rejected: false,
    delayed: false,
    reads: 0,
    packets: 0,
    failPacket: 0,
    visible: true,
    afterPush: false,
    writes: 0,
    now: Date.now(),
    notSent: false,
    author: false,
  };
  const gateway: ReviewGateway = {
    diagnose: async () => assert.fail(),
    revision: async () => ({ ...packet }),
    snapshot: async (_a, _paths, ignore) => {
      receipts.packets++;
      if (receipts.packets === receipts.failPacket) throw new Error('temporary snapshot failure');
      return structuredClone({ ...packet, comments: packet.comments.filter((c) => !ignore.includes(c.id)) });
    },
    actor: async () => '17',
    comment: async (_pr, message) => {
      sent.push(message);
      if (receipts.afterPush) packet.head = 'f'.repeat(40);
      throw new Error('response lost');
    },
    findComment: async (_pr, message, actor) => {
      if (!receipts.visible) return undefined;
      assert.equal(message.body, sent.at(-1)?.body);
      return { id: '123', ids: ['review:123', 'line:7'], actor, head: _pr.head };
    },
    append: async ({ task }) => {
      assert.equal(task.base, packet.head);
      assert.equal(task.pr_first, undefined);
      assert.ok(task.repair_pull?.confirmed);
      receipts.writes++;
      if (receipts.rejected) throw new PublicationError('refused');
      if (receipts.delayed) {
        packet.head = 'd'.repeat(40);
        packet.files[0].patch = '@@ -1 +1 @@\n-4\n+0';
        return packet.head;
      }
      if (receipts.notSent) throw new Error('request lost');
      if (receipts.author) {
        packet.head = 'e'.repeat(40);
        packet.open = false;
        packet.omissions = ['unrelated image'];
        packet.unreadable = ['assets/banner.png'];
        throw new Error('author pushed and merged');
      }
      packet.head = 'd'.repeat(40);
      packet.files[0].patch = '@@ -1 +1 @@\n-4\n+0';
      throw new Error('lost append');
    },
    findAppend: async () =>
      receipts.delayed && receipts.reads++ === 0
        ? undefined
        : receipts.author
          ? 'd'.repeat(40)
          : packet.head === 'd'.repeat(40)
            ? packet.head
            : undefined,
  };
  const github: Ports['github'] = {
    reviews: gateway,
    issue: async () => assert.fail(),
    publish: async () => assert.fail('no new PR'),
  };
  worker.stock = '0\n';
  worker.answer = ({ input }) => {
    if (!input.inspect_pull) return;
    const { pass, context } = input.inspect_pull;
    phases.push(pass);
    const received = JSON.parse(context) as { candidates?: { id: string }[] };
    const fixed = packet.head === 'd'.repeat(40) || receipts.author;
    const item = { path: stockFile, line: 1, quote: '5', fact: '残数が5です', impact: '負の在庫が表示される' };
    const analysis: ReviewAnalysis = {
      summary: '在庫を確認',
      perspectives: [],
      observations: pass === 'overview' && !fixed ? [item] : [],
      decisions: (received.candidates ?? []).map(({ id }) => ({
        id,
        state: fixed ? 'fixed' : 'open',
        why: '差分で残数を確認',
      })),
      risk: {
        level: 'medium',
        evidence: '在庫の表示が変わる',
        impact: '購入者',
        gaps: [],
        check: '残数の表示',
      },
    };
    return { analysis };
  };
  const open = () =>
    openWith(paths, worker.backend, { github, ...(images && { images }), now: () => receipts.now });
  const using = async <T>(run: (s: Awaited<ReturnType<typeof open>>['service']) => Promise<T>) => {
    const { service, close } = await open();
    try {
      return await run(service);
    } finally {
      await close();
    }
  };
  const create = () => using((s) => s.reviewPull(ask, visitor));
  const first = async () => {
    const task = await create();
    const done = await advance(open, task.id);
    assert.equal(done.state, 'delivered', JSON.stringify(done.problem));
    const finding = done.external_review?.rounds.at(-1)?.findings[0];
    assert.equal(finding?.state, 'open');
    assert.ok(finding);
    return { done, selection: { revision: done.revision, selected: [finding.id] } };
  };
  return { open, using, create, first, packet, sent, phases, receipts, worker, paths, shop, github };
}
test('single history and one COMMENT even after lost response and full process restart', async (t) => {
  const { using, first, create, sent, phases, receipts, packet, open } = await setup(t);
  const { done, selection } = await first();
  assert.equal((await create()).id, done.id);
  assert.deepEqual(phases, ['overview', 'decision']);
  receipts.visible = false;
  await assert.rejects(
    using((s) => s.postReview(done.id, selection, visitor)),
    /不明/,
  );
  const pending = await using((s) => s.get(done.id));
  assert.equal(pending.external_review?.rounds[0].publication?.status, 'pending');
  await assert.rejects(
    using((s) => s.postReview(done.id, { ...selection, revision: pending.revision }, visitor)),
  );
  receipts.visible = true;
  const posted = await using((s) => s.reconcileReview(done.id, pending.revision, visitor));
  assert.equal(posted.external_review?.rounds[0].publication?.status, 'posted');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].comments.length, 1);
  packet.comments.push({ id: 'line:7', body: 'our own', author: 'same' });
  assert.equal(
    (await using((s) => s.refreshReview(done.id, posted.revision, visitor))).revision,
    posted.revision,
  );
  packet.comments.push({ id: 'line:8', body: 'fixed?', author: 'same', reply_to: 'line:7' });
  await using((s) => s.refreshReview(done.id, posted.revision, visitor));
  const read = await advance(open, done.id);
  assert.equal(read.external_review?.rounds.length, 2);
  assert.equal(read.external_review?.rounds[1].findings[0].posted, '123');
  await assert.rejects(using((s) => s.postReview(done.id, { ...selection, revision: read.revision }, visitor)));
  assert.equal(sent.length, 1);
});
test('an author push before posting prevents a write; a push during posting is marked obsolete', async (t) => {
  const { using, first, sent, packet, receipts, open } = await setup(t);
  const { done, selection } = await first();
  packet.head = 'b'.repeat(40);
  await assert.rejects(
    using((s) => s.postReview(done.id, selection, visitor)),
    /最新/,
  );
  assert.equal(sent.length, 0);
  const stale = await using((s) => s.get(done.id));
  packet.head = 'c'.repeat(40);
  await using((s) => s.refreshReview(done.id, stale.revision, visitor));
  const latest = await advance(open, done.id);
  receipts.afterPush = true;
  const posted = await using((s) =>
    s.postReview(done.id, { ...selection, revision: latest.revision }, visitor),
  );
  assert.equal(posted.external_review?.rounds[1].publication?.status, 'superseded');
  assert.equal(sent.length, 1);
});
test('a selected repair starts at the author head, waits for the digest and verifies the appended revision once', async (t) => {
  const { using, first, receipts, open, packet } = await setup(t);
  const { done, selection } = await first();
  const repair = await using((s) => s.repairPull(done.id, selection, visitor));
  assert.notEqual(repair.id, done.id);
  assert.equal(repair.base, packet.head);
  const ready = await advance(open, repair.id);
  assert.equal(ready.state, 'ready', JSON.stringify(ready.problem));
  assert.equal(receipts.writes, 0);
  const hash = ready.candidate?.digest ?? '';
  await assert.rejects(using((s) => s.appendRepair(ready.id, ready.revision, '0'.repeat(64), visitor)));
  const applied = await using((s) => s.appendRepair(ready.id, ready.revision, hash, visitor));
  assert.equal(applied.repair_pull?.applied, packet.head);
  await advance(open, done.id);
  const result = await using((s) => s.get(repair.id));
  assert.equal(result.repair_pull?.resolution, 'fixed', JSON.stringify(result.problem));
  assert.equal(result.release_basis?.digest, hash);
  await using(async (s) => {
    await s.work(true, t.signal);
    const audit = await s.audit(repair.id);
    assert.equal(audit?.delivery.head, packet.head);
    assert.equal(audit?.delivery.digest, hash);
    assert.deepEqual(audit?.scan?.findings, []);
    assert.deepEqual(audit?.scan?.gaps, []);
  });
  assert.equal(result.state, 'delivered');
  assert.equal(receipts.writes, 1);
});
test('a fork remains diff-only and cannot start a repair', async (t) => {
  const run = await setup(t);
  run.packet.fork = true;
  run.packet.writable = false;
  const { done, selection } = await run.first();
  await assert.rejects(
    run.using((s) => s.repairPull(done.id, selection, visitor)),
    /fork/,
  );
  assert.deepEqual(run.worker.stages, ['respond', 'respond']);
});

test('manual reconciliation after a complete absence check never silently re-sends', async (t) => {
  const { using, first, receipts, sent } = await setup(t);
  const { done, selection } = await first();
  receipts.visible = false;
  await assert.rejects(using((s) => s.postReview(done.id, selection, visitor)));
  const pending = await using((s) => s.get(done.id));
  receipts.now += 599_999;
  await assert.rejects(using((s) => s.reconcileReview(done.id, pending.revision, visitor)));
  receipts.now++;
  const unposted = await using((s) => s.reconcileReview(done.id, pending.revision, visitor));
  assert.equal(unposted.external_review?.rounds[0].publication?.status, 'refused');
  assert.equal(sent.length, 1);
  receipts.visible = true;
  await using((s) => s.postReview(done.id, { ...selection, revision: unposted.revision }, visitor));
  assert.equal(sent.length, 2);
});
test('an absent append needs another human confirmation, a later push and merge do not undo a verified append', async (t) => {
  const { using, first, receipts, open, packet } = await setup(t);
  const { done, selection } = await first();
  const repair = await using((s) => s.repairPull(done.id, selection, visitor));
  const ready = await advance(open, repair.id);
  const hash = ready.candidate?.digest ?? '';
  packet.ci = 'none';
  packet.comments.push({ id: 'line:24', author: 'author', body: 'thank you' });
  receipts.notSent = true;
  const confirm = (revision: number) => using((s) => s.appendRepair(ready.id, revision, hash, visitor));
  await assert.rejects(confirm(ready.revision), /確認/);
  const pending = await using((s) => s.get(ready.id));
  assert.ok(pending.repair_pull?.confirmed);
  await assert.rejects(
    using((s) =>
      s.reassign(
        ready.id,
        { revision: pending.revision, stage: 'implement', provider: 'claude', when: 'next' },
        visitor,
      ),
    ),
    { code: 'action' },
  );
  assert.equal((await using((s) => s.get(ready.id))).revision, pending.revision);
  await assert.rejects(confirm(pending.revision));
  receipts.now += 600_000;
  const seen = await confirm(pending.revision);
  assert.equal(seen.repair_pull?.awaiting_retry, true);
  assert.equal(receipts.writes, 1);
  receipts.author = true;
  receipts.notSent = false;
  const applied = await confirm(seen.revision);
  assert.equal(applied.repair_pull?.applied, 'd'.repeat(40));
  assert.equal(applied.repair_pull?.seen_at_head, 'e'.repeat(40));
  await advance(open, done.id);
  const result = await using((s) => s.get(repair.id));
  assert.equal(result.repair_pull?.resolution, 'fixed');
  assert.equal(result.state, 'delivered');
  assert.equal(receipts.writes, 2);
});
test('an author push before confirmation leaves a patch and does not push', async (t) => {
  const { using, first, receipts, open, packet } = await setup(t);
  const { done, selection } = await first();
  const repair = await using((s) => s.repairPull(done.id, selection, visitor));
  const ready = await advance(open, repair.id);
  packet.head = 'a'.repeat(40);
  const fallback = await using((s) =>
    s.appendRepair(ready.id, ready.revision, ready.candidate?.digest ?? '', visitor),
  );
  assert.equal(receipts.writes, 0);
  assert.ok(fallback.repair_pull?.rejected);
  assert.equal(fallback.repair_pull?.writable, false);
  assert.equal(fallback.candidate?.digest, ready.candidate?.digest);
  await using(async (s) => {
    const approved = await s.act(ready.id, { kind: 'accept', revision: fallback.revision }, visitor);
    assert.equal(approved.state, 'approved');
    await s.work(true, t.signal);
    const audit = await s.audit(ready.id);
    assert.equal(audit?.delivery.digest, ready.candidate?.digest);
    assert.deepEqual(audit?.scan?.findings, []);
    assert.equal(receipts.writes, 0);
  });
});

test('a backend image rotation preserves the review and pins a new id before launching', async (t) => {
  const oldId = 'sha256:' + '1'.repeat(64);
  const newId = 'sha256:' + '2'.repeat(64);
  const launches: string[] = [];
  let available = false;
  const { using, first, packet, open, paths, worker } = await setup(t, {
    resolve: async (_backend, { image }) => {
      if (image === 'worker:next' && !available) throw new Error('not yet available');
      return { reference: image, id: image === 'worker:next' ? newId : oldId };
    },
  });
  const submit = worker.backend.submit;
  worker.backend.submit = async (spec, request, signal) => {
    launches.push(spec.image);
    return submit(spec, request, signal);
  };
  const { done, selection } = await first();
  assert.deepEqual([...new Set(launches)], [oldId]);
  launches.length = 0;
  await writeFile(
    paths.config,
    connectedSettings.replace('orchestration: false', 'concurrency: 1').replace('worker:test', 'worker:next'),
  );
  const posted = await using((s) => s.postReview(done.id, selection, visitor));
  packet.head = 'c'.repeat(40);
  await assert.rejects(using((s) => s.refreshReview(done.id, posted.revision, visitor)));
  const kept = await using((s) => s.get(done.id));
  assert.equal(kept.revision, posted.revision);
  assert.equal(kept.base_image?.id, oldId);
  assert.equal(kept.external_review?.rounds.length, 1);
  assert.deepEqual(launches, []);
  available = true;
  await using((s) => s.refreshReview(done.id, posted.revision, visitor));
  const updated = await advance(open, done.id);
  assert.equal(updated.state, 'delivered', JSON.stringify(updated.problem));
  assert.equal(updated.external_review?.rounds.length, 2);
  assert.notEqual(updated.pin_digest, done.pin_digest);
  assert.deepEqual([...new Set(launches)], [newId]);
  assert.deepEqual(updated.base_image, { reference: 'worker:next', id: newId });
  assert.equal(updated.external_review?.rounds[0].publication?.status, 'posted');
  await writeFile(paths.config, connectedSettings.replace('example/shop', 'another/shop'));
  await assert.rejects(using((s) => s.refreshReview(done.id, updated.revision, visitor)));
});
test('a tag is not resolved again mid-review, but an explicit image change starts with fresh observations', async (t) => {
  let lookups = 0;
  const { using, create, paths, open, phases } = await setup(t, {
    resolve: async (_backend, { image }) => ({
      reference: image,
      id: 'sha256:' + String(++lookups).repeat(64),
    }),
  });
  let task = await create();
  for (
    let i = 0;
    i < 12 && (task.state !== 'queued' || !task.external_review?.rounds[0].observations.length);
    i++
  ) {
    task = await using(async (s) => {
      await s.step(task.id);
      return s.get(task.id);
    });
  }
  assert.equal(task.state, 'queued');
  assert.equal(task.external_review?.rounds[0].observations.length, 1);
  assert.equal(lookups, 1);
  const halt = () => using((s) => s.act(task.id, { kind: 'cancel', revision: task.revision }, visitor));
  const resume = () => using((s) => s.refreshReview(task.id, task.revision, visitor));
  task = await halt();
  const original = connectedSettings.replace('orchestration: false', 'concurrency: 1');
  await writeFile(
    paths.config,
    original.replace("image: 'worker:test'", "image: 'worker:test', network: none"),
  );
  await assert.rejects(resume(), { code: 'scope' });
  const rotated = original.replace('worker:test', 'worker:next');
  await writeFile(paths.config, rotated.replace('SACTY_TEST_UNSET_KEY', 'SACTY_TEST_OTHER_KEY'));
  await assert.rejects(resume(), { code: 'scope' });
  assert.equal(lookups, 1);
  await writeFile(paths.config, original);
  task = await resume();
  assert.equal(task.external_review?.rounds.length, 1);
  assert.equal(task.external_review?.rounds[0].observations.length, 1);
  assert.equal(lookups, 1);
  task = await halt();
  await writeFile(paths.config, rotated);
  task = await resume();
  assert.equal(lookups, 2);
  assert.equal(task.external_review?.rounds[0].stale, true);
  assert.equal(task.external_review?.rounds[1].observations.length, 0);
  task = await advance(open, task.id);
  assert.equal(task.state, 'delivered');
  assert.deepEqual(phases, ['overview', 'overview', 'decision']);
  assert.equal(lookups, 2);
});

test('a refused commit, a delayed read and a rewritten history all have a safe exit', async (t) => {
  for (const scenario of ['rejected', 'notSent', 'delayed'] as const) {
    const { using, first, open, receipts, packet } = await setup(t);
    const { done, selection } = await first();
    const repair = await using((s) => s.repairPull(done.id, selection, visitor));
    const ready = await advance(open, repair.id),
      hash = ready.candidate?.digest ?? '';
    receipts[scenario] = true;
    const send = () => using((s) => s.appendRepair(ready.id, ready.revision, hash, visitor));
    if (scenario === 'delayed') {
      const applied = await send();
      assert.equal(applied.repair_pull?.applied, packet.head);
      assert.equal(receipts.reads, 2);
    } else {
      if (scenario === 'notSent') {
        await assert.rejects(send());
        packet.head = 'f'.repeat(40);
        const pending = await using((s) => s.get(ready.id));
        const stop = () => using((s) => s.collectRepair(ready.id, pending.revision, hash, visitor));
        await assert.rejects(stop());
        receipts.now += 240_000;
        await stop();
      } else await send();
      const detail = await using((s) => s.detail(ready.id));
      assert.equal(detail.task.repair_pull?.writable, false);
      assert.ok(detail.task.repair_pull?.confirmed);
      assert.ok(detail.actions.includes('accept'));
      await assert.rejects(using((s) => s.appendRepair(ready.id, detail.task.revision, hash, visitor)));
    }
    assert.equal(receipts.writes, 1);
  }
});

test('a human can stop an inconclusive post after a timeout without claiming success or reposting', async (t) => {
  const { using, first, receipts, sent, packet, open } = await setup(t);
  const { done, selection } = await first();
  receipts.visible = false;
  await assert.rejects(using((s) => s.postReview(done.id, selection, visitor)));
  const pending = await using((s) => s.get(done.id));
  const stop = () => using((s) => s.stopReviewPost(done.id, pending.revision, visitor));
  await assert.rejects(stop());
  receipts.now += 600_000;
  const uncertain = await stop();
  assert.equal(uncertain.external_review?.rounds[0].publication?.status, 'unresolved');
  packet.comments.push({ id: 'line:16', author: 'user', body: 'edited' });
  await using((s) => s.refreshReview(done.id, uncertain.revision, visitor));
  const updated = await advance(open, done.id);
  assert.ok(updated.external_review?.rounds.at(-1)?.findings[0].omitted);
  await assert.rejects(
    using((s) => s.postReview(done.id, { ...selection, revision: updated.revision }, visitor)),
  );
  assert.equal(sent.length, 1);
});

test('a Git registration can review two identically named repositories on different hosts without executing the PR', async (t) => {
  const { dir, put } = await place(t);
  const { packet, worker, shop, github } = await setup(t);
  const publicUrl = 'https://github.com/example/shop.git',
    enterprise = 'https://code.example.org/example/shop.git';
  await put({
    'sacty.project.yaml': definition,
    'rules.md': '同じ目的の処理に限って調査',
    'repositories.yaml':
      'repositories:\n  public: {repository: "' +
      publicUrl +
      '", branch: main}\n  alt: {repository: "' +
      enterprise +
      '", branch: main}\n',
  });
  const options = { config: join(dir, 'operate.yaml'), state: join(dir, 'state-other') };
  await writeFile(
    options.config,
    `version: 1
defaults: {backend: local, concurrency: 1}
providers: {codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_UNSET_KEY'}}}
backends: {local: {kind: docker, image: 'worker:test'}}
environments: {node: {image: 'worker:test', checks: [[node, --test]]}}
git_access:
  repositories: ["${registeredUrl}", "${publicUrl}", "${enterprise}"]
  github_hosts: [code.example.org]
  checkouts: {"${publicUrl}": "${shop}"}
`,
  );
  const { config } = await loadSettings(options, {
    HOME: dir,
    SACTY_PROJECTS_JSON: JSON.stringify({ stock: registeredUrl }),
  });
  const open = () => connect(config, options.state, worker.backend, { github });
  const { service, close } = await open();
  t.after(close);
  const preview = await service.previewProject('stock');
  const input = { project: 'stock', preview: preview.preview, url };
  const one = await service.reviewPull(input, visitor);
  assert.equal(one.external_review?.target, 'public');
  assert.equal(one.pr_first, undefined);
  assert.equal(one.notes_only, true);
  const other = url.replace('github.com', 'code.example.org');
  await assert.rejects(service.reviewPull({ ...input, url: other, target: 'public' }, visitor));
  packet.github = 'code.example.org/example/shop';
  packet.url = other;
  packet.fork = true;
  packet.writable = false;
  const two = await service.reviewPull({ ...input, url: other, target: 'alt' }, visitor);
  assert.notEqual(one.id, two.id);
  assert.equal(two.external_review?.target, 'alt');
  assert.equal((await advance(open, two.id)).state, 'delivered');
  assert.deepEqual(worker.stages, ['respond', 'respond']);
});

test('a temporary permission loss or a pending review never consumes the right to retry the same patch', async (t) => {
  const { using, first, open, receipts, packet } = await setup(t);
  const { done, selection } = await first();
  const repair = await using((s) => s.repairPull(done.id, selection, visitor));
  const ready = await advance(open, repair.id);
  const send = () =>
    using((s) => s.appendRepair(ready.id, ready.revision, ready.candidate?.digest ?? '', visitor));
  packet.writable = false;
  await assert.rejects(send(), /追記権限/);
  packet.writable = true;
  receipts.visible = false;
  await assert.rejects(
    using((s) => s.postReview(done.id, selection, visitor)),
    /不明/,
  );
  const pending = await using((s) => s.get(done.id));
  await assert.rejects(send(), /投稿の照合/);
  assert.equal(receipts.writes, 0);
  receipts.visible = true;
  await using((s) => s.reconcileReview(done.id, pending.revision, visitor));
  const result = await send();
  assert.equal(receipts.writes, 1);
  assert.equal(result.repair_pull?.applied, packet.head);
});

const incoming = {
  kind: 'github',
  project: 'shop',
  event: 'review-request',
  match: 'triage',
  actors: ['maintainer'],
  post: true,
} as const;
function watch(data: Awaited<ReturnType<typeof setup>>, post = true) {
  const { github, receipts, using } = data;
  const trigger = {
    id: '72',
    key: '#72',
    url,
    actor: 'maintainer',
    title: '在庫',
    at: receipts.now,
    updated: receipts.now,
    eligible: true,
    fingerprint: 'e'.repeat(64),
  };
  let requested = true;
  github.feed = { list: async () => (requested ? [trigger] : []) };
  return {
    touch: () => {
      trigger.updated = ++receipts.now;
    },
    again: () => {
      requested = true;
      trigger.fingerprint = 'a'.repeat(64);
      trigger.updated = trigger.at = ++receipts.now;
    },
    clear: () => {
      requested = false;
    },
    async begin() {
      const subscription = { ...incoming, post, actors: [...incoming.actors] };
      return using(async (s) => {
        const preview = await s.previewSubscription(subscription);
        await s.subscribe({ subscription, preview: preview.digest, past: [trigger.fingerprint] }, visitor);
        return (await s.poll()).rules[0];
      });
    },
  };
}
test('review requests follow replies after the trigger disappears, reconcile lost publication and do not post twice', async (t) => {
  const data = await setup(t);
  const { using, open, sent, receipts, packet, phases } = data;
  const source = watch(data);
  const started = await source.begin();
  const id = started.latest;
  assert.ok(id, started.problem);
  source.clear();
  const done = await advance(open, id);
  assert.equal(done.origin?.rule, started.id);
  assert.equal(done.state, 'delivered');
  receipts.visible = false;
  const lost = await using((s) => s.poll());
  assert.equal(sent.length, 1, lost.rules[0].problem);
  assert.equal(sent[0].comments.length, 1);
  receipts.visible = true;
  await using((s) => s.poll());
  packet.comments.push({ id: 'line:7', body: 'our own', author: 'same' });
  await using((s) => s.poll());
  assert.equal((await using((s) => s.get(id))).external_review?.rounds[0].publication?.status, 'posted');
  assert.deepEqual(phases, ['overview', 'decision']);
  receipts.now += 31 * 60000;
  packet.comments.push({ id: 'line:8', body: 'please check again', author: 'author', reply_to: 'line:7' });
  await using((s) => s.poll());
  const checked = await advance(open, id);
  assert.equal(checked.external_review?.rounds.length, 2);
  await using((s) => s.poll());
  assert.equal(sent.length, 1);
  const prior = receipts.packets;
  for (let i = 0; i < 3; i++) {
    receipts.now += 60000;
    await using((s) => s.poll());
  }
  assert.equal(receipts.packets, prior, 'no further detail fetch until the quiet interval elapses');
  receipts.now += 31 * 60000;
  packet.head = 'd'.repeat(40);
  await using((s) => s.poll());
  const resolved = await advance(open, id);
  assert.equal(resolved.external_review?.rounds.length, 3);
  const final = await using((s) => s.poll());
  assert.equal(sent.length, 1);
  assert.equal(final.rules[0].following.length, 0);
  packet.head = 'e'.repeat(40);
  source.again();
  await using((s) => s.poll());
  const again = await advance(open, id);
  assert.equal(again.external_review?.rounds.length, 4);
  assert.equal(again.external_review?.rounds.at(-1)?.head, packet.head);
});
test('an automatic trigger never takes over publication of an existing human review', async (t) => {
  const data = await setup(t);
  const { done } = await data.first();
  const active = await watch(data).begin();
  assert.equal(active.latest, done.id);
  await data.using((s) => s.poll());
  assert.equal(data.sent.length, 0);
});

test('an explicit review requested during work survives unrelated changes and a failed refresh', async (t) => {
  const data = await setup(t);
  const { receipts, using, open, packet } = data;
  receipts.author = true;
  const feed = watch(data, false);
  const id = (await feed.begin()).latest;
  assert.ok(id);
  feed.again();
  await using((s) => s.poll());
  feed.touch();
  const changed = await using((s) => s.poll());
  assert.equal(changed.rules[0].following[0].requested, true);
  const first = await advance(open, id);
  assert.equal(first.state, 'delivered', first.problem?.message);
  assert.equal(first.external_review?.rounds[0].findings.length, 0);
  packet.head = 'd'.repeat(40);
  receipts.failPacket = receipts.packets + 2;
  const failed = await using((s) => s.poll());
  assert.ok(failed.rules[0].problem);
  assert.equal(failed.rules[0].following[0].requested, true);
  await using((s) => s.poll());
  const second = await advance(open, id);
  assert.equal(second.external_review?.rounds.length, 2);
  assert.equal(second.external_review?.rounds.at(-1)?.head, packet.head);
  assert.equal(data.sent.length, 0);
});
