import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { test, type TestContext } from 'node:test';

import { operationRunner, serveTool, useTool } from '@sacty/integrations/operations/invoke';
import { createService } from '@sacty/application/factory';
import type { Service } from '@sacty/application/service';
import { loadConfig } from '@sacty/config/load';
import type { Backend } from '@sacty/contracts/backend';
import type { Result, Spec, Status } from '@sacty/contracts/job';
import type { Creator, PageReleaseRequest, Task } from '@sacty/contracts/task';
import { openStore } from '@sacty/storage/index';

import { createPorts } from '../src/ports.js';
import { loadSettings } from '../src/settings.js';
import { definition, place as registration, url as registeredUrl } from './registered-support.js';
import { images, tempDir } from './support.js';

const pagesPath = '/wiki/api/v2/pages';
const place = { space: '7', parent: '42', created: '81' };
const person: Creator = { id: 'user-1', name: '依頼者', source: 'local' };
/** After this time, a person may release a hold. */
const releaseAfter = 180_000;

const settings = (url: string): string => `version: 1
defaults: {backend: local}
projects:
  manual:
    source: notes
    pages:
      guide:
        provider: confluence
        title: ご利用ガイド
        space: "${place.space}"
        parent: "${place.parent}"
        mock_url: ${url}
providers:
  codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_UNSET_KEY'}}
backends:
  local: {kind: docker, image: 'worker:test'}
`;

/** A synthetic page service on this host. */
interface Site {
  url: string;
  /** What the account may see. A hidden page is missing from a listing without any notice. */
  access: 'all' | 'parent' | 'none';
  /** Whether a write is carried out. Otherwise the connection ends without an answer. */
  arrives: boolean;
  /** Whether a write that was carried out is also answered. */
  answers: boolean;
  /** Every write that was sent, carried out or not. */
  writes: number;
  page?: { title: string; text: string; version?: number };
  moved?: boolean;
  draft?: boolean;
}

/** Undefined if the service does not find anything that the account may see. */
function find({ access, page, moved, draft }: Site, { pathname, searchParams }: URL): unknown {
  const { space, parent, created } = place;
  const visible = access === 'all' ? page : undefined;
  if (pathname === pagesPath) {
    return { results: visible?.title === searchParams.get('title') ? [{ id: created }] : [] };
  }
  if (pathname === `${pagesPath}/${parent}` && access !== 'none') {
    return { id: parent, status: 'current', spaceId: space };
  }
  if (pathname !== `${pagesPath}/${created}` || visible === undefined) return undefined;
  return {
    id: created,
    status: 'current',
    title: visible.title,
    spaceId: space,
    parentId: moved ? '92344' : parent,
    parentType: 'page',
    version: { number: visible.version ?? 1 },
    body: { storage: { value: draft && searchParams.has('get-draft') ? 'draft' : visible.text } },
  };
}

async function answer(site: Site, request: IncomingMessage, response: ServerResponse): Promise<void> {
  let found: unknown;
  if (request.method === 'GET') {
    found = find(site, new URL(request.url ?? '', site.url));
  } else {
    const update = request.method === 'PUT';
    if (update) assert.equal(request.url, `${pagesPath}/${place.created}`);
    else assert.equal(request.method, 'POST');
    const { title, body, version } = (await json(request)) as {
      title: string;
      body: { value: string };
      version?: { number: number };
    };
    if (update) assert.equal(version?.number, (site.page?.version ?? 1) + 1);
    site.writes += 1;
    if (!site.arrives) {
      request.socket.destroy();
      return;
    }
    site.page = { title, text: body.value, ...(version && { version: version.number }) };
    if (!site.answers) {
      request.socket.destroy();
      return;
    }
    found = { id: place.created };
  }
  response.writeHead(found === undefined ? 404 : 200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(found ?? {}));
}

async function startSite(t: TestContext): Promise<Site> {
  const site: Site = { url: '', access: 'all', arrives: true, answers: true, writes: 0 };
  const server = createServer((request, response) => {
    answer(site, request, response).catch((error: unknown) => response.destroy(error as Error));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  site.url = `http://127.0.0.1:${address.port}`;
  return site;
}

/** Answers every request at once with a guide that has the same title. */
function createWorker(): Backend {
  const environments = new Set<string>();
  const results = new Map<string, Result>();
  const status = ({ id }: Spec): Status => {
    const result = results.get(id);
    if (result !== undefined) return { id, phase: 'finished', result };
    return { id, phase: environments.has(id) ? 'ready' : 'missing' };
  };
  return {
    ensure: async ({ id }) => {
      environments.add(id);
    },
    inspect: async (spec) => status(spec),
    submit: async (spec, { input: { title } }) => {
      const response = {
        reason: '案内の依頼です',
        answer: '',
        evidence: [],
        assumptions: [],
        unknowns: ['画面の表示は確認していません'],
        page: { title, intro: `${title}の概要`, sections: [] },
      };
      results.set(spec.id, { response, usage: { input_tokens: 0, output_tokens: 0 } });
      return status(spec);
    },
    remove: async ({ id }) => {
      environments.delete(id);
      results.delete(id);
    },
  };
}

async function createWorld(t: TestContext, throughGit = false) {
  const site = await startSite(t);
  const dir = await tempDir(t);
  const config = join(dir, 'sacty-v2.yaml');
  let source = settings(site.url);
  if (throughGit) {
    const { put } = await registration(t);
    await put({
      'sacty.project.yaml': definition + 'pages: [guide, not-granted]\n',
      'rules.md': '読者向けに書く',
    });
    source = source
      .replace(
        'projects:\n  manual:\n    source: notes\n    pages:',
        `git_access:\n  features:\n    manual:\n      url: "${registeredUrl}"\n      pages:`,
      )
      .replace(/^( {6}guide:| {8}.+)$/gm, '  $1');
  }
  const backend = createWorker();
  let close = async (): Promise<void> => undefined;
  t.after(() => close());

  const world = {
    site,
    /** How far the clock of the application is ahead of the journal. */
    ahead: 0,
    /** Ends the current service. Only the journal carries over to the next one. */
    restart: async (useGit = throughGit): Promise<Service> => {
      await close();
      await writeFile(config, useGit ? source : settings(site.url));
      const store = await openStore({ driver: 'sqlite', directory: join(dir, 'state') });
      close = () => store.close();
      const loaded = useGit
        ? (
            await loadSettings(
              { config, state: join(dir, 'state') },
              { HOME: dir, SACTY_PROJECTS_JSON: JSON.stringify({ manual: registeredUrl }) },
            )
          ).config
        : await loadConfig(config);
      loaded.operations = {
        guide: {
          label: '案内の概要',
          effect: 'ページを更新',
          project: 'manual',
          backend: 'local',
          route: 'standard',
          resource: 'guide',
          adapter: 'confluence',
          ...(useGit && { project_url: registeredUrl }),
        },
      };
      const ports = createPorts(loaded, store);
      ports.operate = operationRunner(async ({ registration, page }, call) => {
        const input = { registration, call, target: page! };
        const proxy = await serveTool(input, '', 0);
        try {
          return await useTool(input, undefined, proxy.port);
        } finally {
          await proxy.close();
        }
      });
      return createService({
        ...ports,
        images,
        now: () => Date.now() + world.ahead,
        secrets: { ...ports.secrets, resolve: async () => 'synthetic' },
        execution: { ...ports.execution, open: async () => backend },
      });
    },
  };
  return world;
}

async function deliver(service: Service, title: string): Promise<string> {
  const { id } = await service.create({ project: 'manual', title, mode: 'page' }, title, person);
  await service.work(true);
  const { state, problem } = await service.get(id);
  assert.equal(state, 'delivered', problem?.message);
  return id;
}

async function publish(service: Service, id: string): Promise<Task> {
  const { revision, preview } = await service.previewPage(id, 'guide');
  return service.publishPage(id, revision, 'guide', preview, person);
}

function releaseOf({ revision, page_pending: pending }: Task): PageReleaseRequest {
  assert.ok(pending);
  return { revision, edition: pending.edition, stopped: true, absent: true };
}

test('restoring a page refuses drafts, a moved page, another edition and a rollback', async (t) => {
  const world = await createWorld(t, false);
  const service = await world.restart();
  await publish(service, await deliver(service, '最初の版'));
  await publish(service, await deliver(service, '公開の手順'));
  const page = world.site.page!;
  const previous = page.text;
  const [registration] = await service.operations();
  assert.ok(registration);
  for (const problem of ['draft', 'moved', 'edition', 'rollback']) {
    world.site.draft = problem === 'draft';
    world.site.moved = problem === 'moved';
    page.text = problem === 'edition' ? previous.replace(/[0-9a-f]{20}/, 'aaabbaabbaabbaabbaab') : previous;
    page.version = problem === 'rollback' ? 1 : 3;
    const { id } = await service.startOperation(
      {
        connection: 'guide',
        binding: registration.binding,
        intent: 'replace',
        instruction: '前文を更新',
        value: '修正後',
      },
      problem,
      person,
    );
    await service.work(true);
    const held = await service.get(id);
    assert.equal(held.operation?.noticeCode, 'edited_page', problem);
    assert.equal(world.site.writes, 2);
  }
});

test('a second page publication while waiting for confirmation prompts for the new value', async (t) => {
  const world = await createWorld(t, false);
  const service = await world.restart();
  await publish(service, await deliver(service, '最初の版'));
  world.site.page!.version = 2;
  const [registration] = await service.operations();
  assert.ok(registration);
  const { id } = await service.startOperation(
    {
      connection: 'guide',
      binding: registration.binding,
      intent: 'replace',
      instruction: '前文を更新',
      value: '修正後',
    },
    'waiting',
    person,
  );
  await service.work(true);
  const held = await service.get(id);
  assert.equal(held.operation?.step, 'question');
  await publish(service, await deliver(service, '相談中に更新した内容'));
  await service.decideOperation(id, { revision: held.revision, action: 'replace', value: '修正後' }, person);
  await service.work(true);
  const again = await service.get(id);
  assert.equal(again.operation?.step, 'question', again.problem?.message);
  assert.equal(again.operation?.before?.version, '3');
  assert.equal(world.site.writes, 2);
});

test('a human edit stays protected, a restored edition may be read and explicitly updated', async (t) => {
  const world = await createWorld(t, false);
  const service = await world.restart();
  await publish(service, await deliver(service, '公開の手順'));
  const page = world.site.page!;
  const previous = page.text;
  page.text = previous.replace('<p>', '<p>Manual edit ');
  page.version = 2;
  const [registration] = await service.operations();
  assert.ok(registration);
  const { id } = await service.startOperation(
    {
      connection: 'guide',
      binding: registration.binding,
      intent: 'replace',
      instruction: '前文を更新',
      value: '修正後の概要',
    },
    'restored',
    person,
  );
  await service.work(true);
  const held = await service.get(id);
  assert.equal(held.operation?.noticeCode, 'edited_page');
  assert.equal(world.site.writes, 1);
  assert.match(page.text, /Manual edit/);
  page.text = previous;
  page.version = 3;
  await service.decideOperation(id, { revision: held.revision, action: 'retry' }, person);
  await service.work(true);
  const asked = await service.get(id);
  assert.equal(asked.operation?.step, 'question', asked.problem?.message);
  assert.equal(asked.operation?.before?.version, '3');
  assert.equal(world.site.writes, 1);
  await service.decideOperation(
    id,
    { revision: asked.revision, action: 'replace', value: '修正後の概要' },
    person,
  );
  await service.work(true);
  const completed = await service.get(id);
  assert.equal(completed.operation?.result, 'applied', completed.problem?.message);
  assert.equal(world.site.page?.version, 4);
  assert.match(world.site.page!.text, /修正後の概要/);
  assert.equal(world.site.writes, 2);
});

for (const throughGit of [false, true]) {
  test(
    (throughGit ? 'Git' : 'settings') + ' partial operation checks and advances the original page ledger',
    async (t) => {
      const world = await createWorld(t, throughGit);
      const original = await world.restart();
      const first = await deliver(original, '操作の手順');
      await publish(original, first);
      const service = await world.restart();
      const [registration] = await service.operations();
      assert.ok(registration);
      const request = {
        connection: 'guide',
        binding: registration.binding,
        intent: 'replace' as const,
        instruction: '概要だけを更新',
        value: '変更した概要',
      };
      const { id } = await service.startOperation(request, 'update', person);
      await service.work(true);
      const task = await service.get(id);
      assert.equal(task.state, 'delivered', task.problem?.message);
      assert.equal(task.operation?.after?.version, '2');
      assert.match(world.site.page!.text, /変更した概要/);
      const next = await deliver(service, '次の版');
      await publish(service, next);
      assert.equal(world.site.page!.version, 3);
      assert.equal(world.site.writes, 3);
    },
  );

  test(`${throughGit ? 'Git' : 'settings'}: create, update and do not overwrite a later human edit`, async (t) => {
    const world = await createWorld(t, throughGit);
    let service = await world.restart();
    if (throughGit) {
      const shown = await service.previewProject('manual');
      assert.deepEqual(shown.pages, ['guide']);
      assert.ok(!JSON.stringify(shown).includes(world.site.url));
    }
    const id = await deliver(service, '操作の手順');
    await assert.rejects(service.previewPage(id, 'not-granted'), { code: 'scope' });
    assert.equal((await publish(service, id)).page_results?.[0].version, '1');
    service = await world.restart();
    const next = await deliver(service, '操作の手順を更新');
    assert.equal((await publish(service, next)).page_results?.[0].version, '2');
    const last = await deliver(service, '説明を追加');
    const { revision, preview } = await service.previewPage(last, 'guide');
    assert.ok(world.site.page);
    world.site.page.text = 'human edit';
    world.site.page.version = 3;
    await assert.rejects(service.publishPage(last, revision, 'guide', preview, person));
    assert.equal(world.site.writes, 2);
    assert.equal(world.site.page.text, 'human edit');
  });
}

test('a confirmed page can migrate once from a direct project to its Git registration', async (t) => {
  const world = await createWorld(t, true);
  const direct = await world.restart(false);
  const original = await deliver(direct, '案内');
  assert.equal((await publish(direct, original)).page_results?.[0].version, '1');
  const git = await world.restart();
  const update = await deliver(git, '案内の更新');
  assert.equal((await publish(git, update)).page_results?.[0].version, '2');
  const back = await world.restart(false);
  await assert.rejects(back.previewPage(await deliver(back, '別の案内'), 'guide'), { code: 'scope' });
  assert.equal(world.site.writes, 2);
});

test('a lost write stays on hold without access, and only a new confirmation writes again', async (t) => {
  const world = await createWorld(t);
  const { site, restart } = world;
  const first = await restart();
  const id = await deliver(first, '出庫の案内');
  const other = await deliver(first, '入庫の案内');
  site.arrives = false;
  await assert.rejects(publish(first, id), { code: 'external', message: /再送せず/ });
  site.arrives = true;

  world.ahead = releaseAfter;
  const second = await restart();
  const held = await second.get(id);
  const release = releaseOf(held);
  // Without access, the listing is just as empty as it is without the page.
  site.access = 'none';
  await assert.rejects(second.releasePage(id, release, person), { code: 'external', message: /閲覧権限/ });
  assert.deepEqual(await second.get(id), held);
  await assert.rejects(second.previewPage(other, 'guide'), { code: 'conflict', message: /未確認の反映/ });

  site.access = 'all';
  await second.releasePage(id, release, person);
  assert.equal(site.writes, 1);

  const third = await restart();
  const { task, history } = await third.detail(id);
  assert.equal(task.page_pending, undefined);
  assert.equal(history.at(-1)?.kind, 'page_released');
  const [result] = (await publish(third, id)).page_results ?? [];
  assert.ok(result);
  assert.equal(result.id, place.created);
  assert.notEqual(result.edition, release.edition);
  assert.equal(site.writes, 2);

  const next = await (await restart()).previewPage(other, 'guide');
  assert.deepEqual([next.action, next.previous?.edition], ['update', result.edition]);
});

test('a created page that was renamed stays on hold until a person has found it', async (t) => {
  const world = await createWorld(t);
  const { site, restart } = world;
  const first = await restart();
  const id = await deliver(first, '出庫の案内');
  site.answers = false;
  await assert.rejects(publish(first, id), { code: 'external', message: /再送せず/ });
  site.answers = true;
  const { page } = site;
  assert.ok(page);
  site.page = { ...page, title: '改名後の案内' };

  world.ahead = releaseAfter;
  const second = await restart();
  const held = await second.get(id);
  assert.equal(held.page_pending?.id, undefined);
  const release = releaseOf(held);
  // The title leads nowhere now. Only the missing confirmation prevents a second page.
  await assert.rejects(second.releasePage(id, { ...release, absent: false }, person), {
    code: 'invalid',
    message: /改名・移動先.*分からなければ解除せず/,
  });
  assert.deepEqual(await second.get(id), held);
  await assert.rejects(second.previewPage(id, 'guide'), { code: 'action' });

  // The person has found the edition, and the page has its title again.
  site.page = page;
  await assert.rejects(second.releasePage(id, release, person), {
    code: 'external',
    message: /保留を続けます/,
  });
  const done = await second.reconcilePage(id, held.revision, place.created, person);
  assert.equal(done.page_pending, undefined);
  assert.equal(done.page_results?.[0]?.edition, release.edition);
  assert.equal(site.writes, 1);
});

test('a created page that is hidden from the account is never taken for a lost write', async (t) => {
  const world = await createWorld(t);
  const { site, restart } = world;
  const first = await restart();
  const id = await deliver(first, '出庫の案内');
  site.access = 'parent';
  await assert.rejects(publish(first, id), { code: 'external', message: /再送せず/ });

  world.ahead = releaseAfter;
  const second = await restart();
  const held = await second.get(id);
  assert.equal(held.page_pending?.id, place.created);
  const release = releaseOf(held);
  // With the parent alone, the page is not found and the listing is empty.
  for (const access of ['parent', 'none', 'all'] as const) {
    site.access = access;
    await assert.rejects(second.releasePage(id, release, person), {
      code: 'external',
      message: /保留を続けます/,
    });
  }
  assert.deepEqual(await second.get(id), held);

  const done = await second.reconcilePage(id, held.revision, '', person);
  assert.equal(done.page_pending, undefined);
  assert.equal(done.page_results?.[0]?.edition, release.edition);
  assert.equal((await (await restart()).previewPage(id, 'guide')).action, 'verify');
  assert.equal(site.writes, 1);
});
