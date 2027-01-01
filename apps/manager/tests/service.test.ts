import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';

import { PublicationError } from '@sacty/contracts/backend';
import type { Project } from '@sacty/contracts/config';
import type { Source, Status } from '@sacty/contracts/job';
import type { ManagerCall } from '@sacty/execution/http/messages';

import { canPublish, canRead, managerAccess } from '../src/access.js';
import { verification } from './bridge/support.js';
import { commit, config, failure, image, project, publication, service, spec, target } from './support.js';

const connected = (): boolean => true;
const other = { ...spec, image: 'worker:other' };
const publish: ManagerCall = { operation: 'publish', body: { publication } };

function load(change: Pick<Source, 'github' | 'paths' | 'together'>, image = spec.image): ManagerCall {
  const source = { commit, github: 'example/project', paths: ['src', 'test'], files: null, ...change };
  return { operation: 'load', body: { spec: { ...spec, image, remote: true }, source } };
}

test('only a registered image starts, and each image has its own target', async () => {
  const opened: string[] = [];
  const open = (image: string) => {
    opened.push(image);
    return target({ ensure: async () => {} });
  };
  const call: ManagerCall = { operation: 'ensure', body: { spec: other } };
  await assert.rejects(service({ open }).execute(call, connected), failure('access'));
  assert.deepEqual(opened, []);
  const access = { projects: [], images: [other.image] };
  assert.deepEqual(await service({ open, access }).execute(call, connected), {});
  assert.deepEqual(opened, [other.image]);
});

test('a retired image can be removed, and only its absence is disclosed', async () => {
  let status: Status = { id: spec.id, phase: 'running', instance: 'instance-1' };
  let removed = 0;
  const retired = service({
    open: () => target({ inspect: async () => status, remove: async () => void removed++ }),
  });
  const inspect = () => retired.execute({ operation: 'inspect', body: { spec: other } }, connected);
  await assert.rejects(inspect(), failure('access'));
  assert.deepEqual(await retired.execute({ operation: 'remove', body: { spec: other } }, connected), {});
  assert.equal(removed, 1);
  for (const phase of ['lost', 'missing'] as const) {
    status = { id: spec.id, phase, instance: 'instance-1', observed_reason: 'oom' };
    assert.deepEqual(await inspect(), { status: { id: spec.id, phase } });
  }
});

test('an environment with a retired image receives neither a source nor a request', async () => {
  // The project is still registered, so only the image can be the reason.
  const retired = service({ access: { projects: [project], images: [] } });
  const submit: ManagerCall = { operation: 'submit', body: { spec: other, request: verification } };
  for (const call of [load({}, other.image), submit]) {
    await assert.rejects(retired.execute(call, connected), failure('access'), call.operation);
  }
});

test('a repository is only read with its registered paths', async () => {
  const entry = { digest: 'd'.repeat(64), lines: 1, bytes: 1 };
  const manifest = { commit, entries: { 'src/a': entry, 'test/a': entry } };
  let loads = 0;
  const reader = service({
    access: { projects: [project, { ...project, github: 'example/local', source: 'local' }], images: [] },
    target: target({
      load: async () => {
        loads++;
        return manifest;
      },
    }),
  });
  assert.deepEqual(await reader.execute(load({}), connected), { manifest });
  for (const change of [
    { github: 'example/other' },
    { github: 'example/local' },
    { github: 'Example/Project' },
    { paths: ['src'] },
    { paths: ['test', 'src'] },
    { paths: ['src', 'test', 'docs'] },
    { paths: [] },
  ]) {
    await assert.rejects(reader.execute(load(change), connected), failure('access'), JSON.stringify(change));
  }
  assert.equal(loads, 1);
});

test('publishing needs the permission of the operator and the registered branch', async () => {
  const unwritten = (error: unknown): boolean =>
    error instanceof PublicationError && error.code === 'unwritten';
  const access = { projects: [project], images: [] };
  await assert.rejects(service({ access }).execute(publish, connected), unwritten);

  let head = 'e'.repeat(40);
  const published: string[] = [];
  const publisher = async ({ github, branch }: typeof publication): Promise<string> => {
    published.push(`${github}@${branch}`);
    return head;
  };
  const manager = service({ access, publisher });
  assert.deepEqual(await manager.execute(publish, connected), { head });
  for (const change of [{ branch: 'other' }, { github: 'example/other' }]) {
    const body = { publication: { ...publication, ...change } };
    await assert.rejects(manager.execute({ operation: 'publish', body }, connected), unwritten);
  }
  assert.deepEqual(published, ['example/project@main']);
  head = 'main';
  await assert.rejects(manager.execute(publish, connected), failure('invalid'));
});

test('a revision reaches the publisher unchanged and needs the same permission', async () => {
  const head = 'e'.repeat(40);
  const revision = { ...publication, previous: { head: 'd'.repeat(40), number: 7 } };
  const call: ManagerCall = { operation: 'publish', body: { publication: revision } };
  const received: unknown[] = [];
  const publisher = async (sent: typeof publication): Promise<string> => {
    received.push(sent);
    return head;
  };
  const permitted = service({ access: { projects: [project], images: [] }, publisher });
  assert.deepEqual(await permitted.execute(call, connected), { head });
  await assert.rejects(service({ publisher }).execute(call, connected), { code: 'unwritten' });
  assert.deepEqual(received, [revision]);
});

test('a definition is only asked where no project of the settings speaks for the repository', () => {
  const git_access = { repositories: ['https://github.com/example/'] };
  const projects: Record<string, Project> = {
    a: project,
    b: { ...project, github: 'example/second', backends: ['second'] },
    c: { ...project, github: 'example/local', source: 'local', path: '/synthetic' },
  };
  const { definable } = managerAccess(config({ projects, git_access }), 'manager');
  assert.equal(definable?.('example/warehouse'), true);
  for (const github of [
    'example/project',
    'Example/Project',
    'example/project.git',
    'example/second',
    'example/local',
    'other/warehouse',
  ]) {
    assert.equal(definable?.(github), false, github);
  }
  // A registered project runs on the default backend, and nothing follows without the list.
  assert.equal(managerAccess(config({ projects, git_access }), 'second').definable, undefined);
  assert.equal(managerAccess(config({ projects }), 'manager').definable, undefined);
});

test('a definition decides right before the publication, but never against the settings', async () => {
  const git_access = { repositories: ['https://github.com/example/'] };
  const access = managerAccess(config({ projects: { a: project }, git_access }), 'manager');
  const head = 'e'.repeat(40);
  const events: string[] = [];
  let answer = async (): Promise<boolean> => true;
  const options = {
    access,
    defines: ({ github, branch }: { github: string; branch: string }): Promise<boolean> => {
      events.push(`asked ${github}@${branch}`);
      return answer();
    },
  };
  const manager = service({
    ...options,
    publisher: async ({ github }) => {
      events.push(`published ${github}`);
      return head;
    },
  });
  const send = (change: object, used = manager) =>
    used.execute({ operation: 'publish', body: { publication: { ...publication, ...change } } }, connected);
  const defined = { github: 'example/warehouse' };

  assert.deepEqual(await send(defined), { head });
  assert.deepEqual(await send({}), { head });
  assert.deepEqual(events.splice(0), [
    'asked example/warehouse@main',
    'published example/warehouse',
    'published example/project',
  ]);

  // The settings name another branch, the list lacks the repository, or publishing is not allowed at all.
  await assert.rejects(send({ branch: 'other' }), { code: 'unwritten' });
  await assert.rejects(send({ github: 'other/warehouse' }), { code: 'unwritten' });
  await assert.rejects(send(defined, service(options)), { code: 'unwritten' });
  assert.deepEqual(events, []);

  for (const refusal of [async () => false, async () => Promise.reject(new Error('synthetic'))]) {
    answer = refusal;
    await assert.rejects(send(defined), (error) => {
      return error instanceof PublicationError && error.code === 'unwritten';
    });
  }
  assert.deepEqual(events, ['asked example/warehouse@main', 'asked example/warehouse@main']);
});

test('nothing is published once the caller or the manager has gone while a definition is read', async () => {
  const git_access = { repositories: ['https://github.com/example/'] };
  const access = managerAccess(config({ git_access }), 'manager');
  const stop = new AbortController();
  let waiting = true;
  let leave = (): void => void (waiting = false);
  const manager = service({
    access,
    signal: stop.signal,
    publisher: async () => assert.fail('unexpected publication'),
    defines: async (_target, signal) => {
      assert.equal(signal.aborted, false);
      leave();
      return !signal.aborted;
    },
  });
  await assert.rejects(
    manager.execute(publish, () => waiting),
    { code: 'unwritten' },
  );
  waiting = true;
  leave = () => stop.abort();
  await assert.rejects(
    manager.execute(publish, () => waiting),
    { code: 'unwritten' },
  );
});

test('a removal waits for a creation whose caller is gone', async () => {
  const events: string[] = [];
  const created = Promise.withResolvers<void>();
  let creation: AbortSignal | undefined;
  const manager = service({
    target: target({
      ensure: async (_spec, signal) => {
        creation = signal;
        await created.promise;
        events.push('created');
      },
      remove: async () => void events.push('removed'),
    }),
  });
  let waiting = true;
  const ensure = manager.execute({ operation: 'ensure', body: { spec } }, () => waiting);
  const remove = manager.execute({ operation: 'remove', body: { spec } }, connected);
  await settle();
  waiting = false;
  // Nobody would remove an environment that only starts now.
  const late = manager.execute({ operation: 'ensure', body: { spec } }, () => waiting);
  const refused = assert.rejects(late, failure('unavailable'));
  await settle();
  assert.deepEqual(events, []);
  assert.equal(creation?.aborted, false);
  created.resolve();
  await Promise.all([ensure, remove, refused]);
  assert.deepEqual(events, ['created', 'removed']);
});

test('environments do not wait for each other, and a failure does not block the next call', async () => {
  const blocked = Promise.withResolvers<void>();
  const manager = service({
    target: target({
      ensure: ({ runtime }) => (runtime === spec.runtime ? blocked.promise : Promise.resolve()),
    }),
  });
  const first = manager.execute({ operation: 'ensure', body: { spec } }, connected);
  const failed = assert.rejects(first, /broken/);
  const next = manager.execute({ operation: 'ensure', body: { spec } }, connected);
  const second = assert.rejects(next, /broken/);
  const free = { ...spec, runtime: '4'.repeat(32) };
  assert.deepEqual(await manager.execute({ operation: 'ensure', body: { spec: free } }, connected), {});
  blocked.reject(new Error('broken'));
  await Promise.all([failed, second]);
});

test('a result of another environment or attempt is not passed on', async () => {
  const observe = (status: Status) =>
    service({ target: target({ inspect: async () => status }) }).execute(
      { operation: 'inspect', body: { spec } },
      connected,
    );
  await assert.rejects(observe({ id: spec.id, phase: 'ready', instance: 'instance-2' }), failure('conflict'));
  await assert.rejects(
    observe({ id: 'f'.repeat(32), phase: 'ready', instance: 'instance-1' }),
    failure('invalid'),
  );
});

test('stopping the manager ends an exchange, but not a creation', async () => {
  const stop = new AbortController();
  const signals: (AbortSignal | undefined)[] = [];
  const manager = service({
    signal: stop.signal,
    target: target({
      ensure: async (_spec, signal) => void signals.push(signal),
      inspect: async ({ id }, signal) => {
        signals.push(signal);
        return { id, phase: 'missing' };
      },
    }),
  });
  await manager.execute({ operation: 'ensure', body: { spec } }, connected);
  await manager.execute({ operation: 'inspect', body: { spec } }, connected);
  stop.abort();
  assert.deepEqual(
    signals.map((signal) => signal?.aborted),
    [false, true],
  );
});

test('a project without backends belongs to the default manager', () => {
  const settings = config({
    projects: { a: project, b: { ...project, backends: ['second'] }, c: { ...project, backends: [] } },
  });
  assert.equal(managerAccess(settings, 'manager').projects.length, 2);
  assert.deepEqual(managerAccess(settings, 'second'), { projects: [settings.projects['b']], images: [] });
});

test('a manager only starts the images that are registered for its own name', () => {
  const fixed = (name: string): string => `registry.example/${name}@sha256:${'a'.repeat(64)}`;
  const backend = { kind: 'manager', image, workspace: 'task' } as const;
  const settings = config({
    backends: { manager: backend, second: backend },
    environments: {
      node: { image: fixed('node'), images: { second: fixed('node-second') } },
      go: { image: '', images: { second: fixed('go') } },
      // The content behind a tag can change, so no controller selects it either.
      tagged: { image: 'worker:node' },
    },
  });
  assert.deepEqual(managerAccess(settings, 'manager').images, [fixed('node')]);
  assert.deepEqual(managerAccess(settings, 'second').images, [fixed('node-second'), fixed('go')]);
});

test('a repository that a definition names needs the list of the operator', () => {
  const git_access = { repositories: ['https://github.com/example/'] };
  const settings = config({ projects: { a: project }, git_access });
  const access = managerAccess(settings, 'manager');
  assert.equal(canRead(access, 'example/warehouse'), true);
  assert.equal(canRead(access, 'Example/Warehouse', []), true);
  // Whoever may read all of it may also ask for less.
  assert.equal(canRead(access, 'example/warehouse', ['src']), true);
  for (const github of [undefined, '', 'other/warehouse', 'example/../other/warehouse', 'example']) {
    for (const paths of [undefined, ['src']]) assert.equal(canRead(access, github, paths), false, github);
  }

  // The registration alone is no permission here, unlike for a single person.
  const registrations = { sacty: 'https://github.com/example/warehouse' };
  for (const git of [undefined, {}, { checkouts: { [registrations.sacty]: '/synthetic' } }]) {
    const unlisted = managerAccess(config({ registrations, git_access: git }), 'manager');
    for (const paths of [undefined, ['src']]) {
      assert.equal(canRead(unlisted, 'example/warehouse', paths), false);
    }
  }
});

test('the list neither widens a limited project nor permits a publication', () => {
  const git_access = { repositories: ['https://github.com/example/'] };
  const access = managerAccess(config({ projects: { a: project }, git_access }), 'manager');
  assert.equal(canRead(access, 'example/project', ['src', 'test']), true);
  for (const github of ['example/project', 'Example/Project', 'example/project.git']) {
    for (const paths of [undefined, ['src'], ['test', 'src'], ['src', 'test', 'docs'], ['docs']]) {
      assert.equal(canRead(access, github, paths), false, `${github} ${paths}`);
    }
  }
  assert.equal(canPublish(access, 'example/project', 'main'), true);
  assert.equal(canPublish(access, 'example/warehouse', 'main'), false);
});

test('a project for publishing without paths permits the whole repository and any part of it', () => {
  const whole = { ...project, source_paths: undefined };
  const access = managerAccess(config({ projects: { a: whole } }), 'manager');
  for (const paths of [undefined, ['src'], ['docs', 'src']]) {
    assert.equal(canRead(access, 'example/project', paths), true, `${paths}`);
    // Without a list, only the registered spelling counts.
    assert.equal(canRead(access, 'Example/Project', paths), false, `${paths}`);
    assert.equal(canRead(access, 'example/warehouse', paths), false, `${paths}`);
  }
  assert.equal(canPublish(access, 'example/project', 'main'), true);
  assert.equal(canPublish(access, 'example/project', 'other'), false);
  // A limited project beside it takes nothing away.
  const both = managerAccess(config({ projects: { a: whole, b: project } }), 'manager');
  assert.equal(canRead(both, 'example/project', ['docs']), true);
  // It belongs to another manager, so it permits nothing here.
  const foreign = managerAccess(config({ projects: { a: { ...whole, backends: ['second'] } } }), 'manager');
  assert.equal(canRead(foreign, 'example/project', ['src']), false);
});

test('a combined load needs read permission on every source and its exact paths', async () => {
  const entry = { digest: 'a'.repeat(64), bytes: 1, lines: 1 };
  const manifest = {
    commit,
    entries: { 'api/src/a': entry, 'web/test/a': entry, 'api/test/a': entry, 'web/src/a': entry },
  };
  let calls = 0;
  const reader = service({
    access: { projects: [project, { ...project, github: 'example/second' }], images: [] },
    target: target({
      load: async () => {
        calls++;
        return manifest;
      },
    }),
  });
  const part = { github: 'example/second', folder: 'web', commit, paths: ['src', 'test'] };
  const combined = (item: typeof part) => load({ together: { root: 'api', others: [item] } });
  await assert.rejects(reader.execute(combined({ ...part, paths: ['src'] }), connected), failure('access'));
  await assert.rejects(
    reader.execute(combined({ ...part, github: 'example/unknown' }), connected),
    failure('access'),
  );
  assert.equal(calls, 0);
  assert.deepEqual(await reader.execute(combined(part), connected), { manifest });
  assert.equal(calls, 1);
});
