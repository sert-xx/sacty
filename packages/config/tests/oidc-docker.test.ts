import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { test } from 'node:test';

import { resolveEnvironment } from '@sacty/domain/project';
import { parse } from 'yaml';

import { readDefinition } from '../src/definition.js';
import { parseConfig } from '../src/load.js';
import { matchEnvironments, permitTarget, repositoryPermission } from '../src/permit.js';
import { readRegistry } from '../src/registry.js';

/** Only what these tests read of a Compose file. */
interface Compose {
  services: Record<
    string,
    {
      environment: Record<string, string>;
      configs: { source: string; target: string }[];
      volumes: { source: string; target: string; read_only: boolean }[];
    }
  >;
}

const read = (path: string): Promise<string> => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');
const compose = async (name: string): Promise<Compose> => parse(await read(`examples/oidc/${name}`)) as Compose;
const settings = (): Promise<string> => read('examples/oidc/sacty-v2.yaml');

const placeholder = 'sha256:REPLACE_WITH_64_HEX_DIGEST';
const digest = `sha256:${'0'.repeat(64)}`;

test('the Manager on the host and Sacty in its container find the same socket', async () => {
  const text = await settings();
  const socket = (directory: string) => parseConfig(text, directory).backends?.['manager']?.socket;
  const [base, layer] = await Promise.all([compose('compose.yaml'), compose('manager.compose.yaml')]);

  const file = base.services['sacty'].configs.find(({ source }) => source === 'sacty');
  const [mount, ...others] = layer.services['sacty'].volumes;
  assert.ok(file !== undefined);
  assert.deepEqual(others, []);
  assert.match(mount.source, /^\$\{SACTY_MANAGER_DIR:\?/);
  assert.equal(mount.read_only, true);
  assert.equal(socket(dirname(file.target)), `${mount.target}/api.sock`);
  assert.equal(socket('/home/operator/sacty-team'), '/home/operator/sacty-team/manager/api.sock');
});

test('only Sacty receives what its settings refer to, and nobody controls Docker', async () => {
  const { services } = await compose('manager.compose.yaml');
  assert.deepEqual(Object.keys(services), ['sacty']);
  const { SACTY_PROJECTS_JSON: projects, ...secrets } = services['sacty'].environment;
  // Under its own name, it would also reach every command line started from that shell.
  assert.match(projects, /^\$\{SACTY_TEAM_PROJECTS:\?/);
  const used = Array.from((await settings()).matchAll(/\benv:(\w+)/g), ([, name]) => name);
  assert.deepEqual(Object.keys(secrets).sort(), [...new Set(used)].sort());
  // A login with more rights in the shell of the operator keeps its usual name.
  assert.match(secrets['GH_TOKEN'], /^\$\{SACTY_GITHUB_READ:\?/);

  for (const name of ['compose.yaml', 'manager.compose.yaml']) {
    const text = await read(`examples/oidc/${name}`);
    assert.doesNotMatch(text, /docker\.sock|DOCKER_HOST|privileged:|cap_add:|: host\b/, name);
  }
});

test('the settings run the example project through the Manager once the digests are filled in', async () => {
  const text = await settings();
  const config = parseConfig(text.replaceAll(placeholder, digest), '/etc');
  const { backends = {}, environments = {}, git_access: access } = config;
  const { docker, manager } = backends;
  // sacty-manager refuses to start with any other pair.
  assert.deepEqual([manager.kind, docker.kind], ['manager', 'docker']);
  assert.deepEqual([docker.workspace, docker.image], ['task', manager.image]);
  assert.equal(config.defaults.backend, 'manager');
  assert.equal(config.database?.driver, 'postgres');
  assert.deepEqual(Object.keys(config.providers), ['codex']);

  // A placeholder that was forgotten is explained before any work.
  for (const name of ['sacty-base', ...Object.keys(environments)]) {
    assert.equal(resolveEnvironment(config, name, 'manager').problem, undefined, name);
    assert.match(resolveEnvironment(parseConfig(text, '/etc'), name, 'manager').problem ?? '', /@sha256/, name);
  }

  const guide = await read('docs/oidc-docker.md');
  const [, json = ''] = /^export SACTY_TEAM_PROJECTS='([^']+)'$/m.exec(guide) ?? [];
  const registry = await readRegistry({ env: { SACTY_PROJECTS_JSON: json }, settingsProjects: [], state: '' });
  assert.deepEqual([Object.keys(registry.registrations), registry.faults], [['stock'], {}]);
  const policy = { access, registered: registry.registrations['stock'], shared: true };
  assert.equal(repositoryPermission(policy.registered, policy), 'granted');

  const [project, repositories] = await Promise.all(
    ['sacty.project.yaml', 'repositories.yaml'].map((name) =>
      read(`examples/git-project/project-context/${name}`),
    ),
  );
  const { definition, fault } = readDefinition('stock', {
    project: Buffer.from(project),
    repositories: Buffer.from(repositories),
  });
  assert.ok(definition, fault?.message);
  assert.ok(Object.keys(definition.targets).length > 0);
  for (const [name, target] of Object.entries(definition.targets)) {
    assert.deepEqual(permitTarget(target, policy), {}, name);
    const usable = matchEnvironments(target, environments);
    assert.deepEqual(usable.environments, target.environments, usable.fault?.message);
  }
});

test('the guide sets every value that the two Compose files require', async () => {
  const guide = await read('docs/oidc-docker.md');
  const files = ['compose.yaml', 'manager.compose.yaml'];
  assert.ok(guide.includes(`export COMPOSE_FILE=${files.map((name) => `examples/oidc/${name}`).join(':')}\n`));
  const [, prompted = ''] = /^for name in (SACTY_[A-Z_ ]+); do$/m.exec(guide) ?? [];
  const exported = Array.from(guide.matchAll(/(?:^export| )\s*(SACTY_\w+)=/gm), ([, name]) => name);
  const set = new Set([...prompted.split(' '), ...exported]);
  for (const name of files) {
    const text = await read(`examples/oidc/${name}`);
    const required = Array.from(text.matchAll(/\$\{(\w+):\?/g), ([, key]) => key);
    assert.ok(required.length > 0, name);
    for (const key of required) assert.ok(set.has(key), `${name}: ${key}`);
  }
});
