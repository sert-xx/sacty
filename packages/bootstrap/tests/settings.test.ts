import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { describeFailure } from '@sacty/application/errors';

import { isShared, type LoadedSettings, loadSettings } from '../src/settings.js';
import { openService, type StartOptions } from '../src/start.js';
import { settings, tempDir } from './support.js';

const url = 'https://github.com/example/project-context.git';
const connected = 'version: 1\nproviders: {codex: {auth: {mode: subscription}}}\n';

interface Place {
  dir: string;
  /** Nobody has selected a settings file. */
  options: StartOptions;
  env: NodeJS.ProcessEnv;
  /** Writes ~/.sacty/config.yaml. */
  register(text: string): Promise<string>;
  /** Writes a settings file and selects it. */
  select(text: string): Promise<StartOptions>;
}

/** A home directory of its own, so that no test reads the one of the person who runs it. */
async function place(t: TestContext): Promise<Place> {
  const dir = await tempDir(t);
  const state = join(dir, '.sacty-v2');
  return {
    dir,
    options: { config: join(dir, 'sacty-v2.yaml'), optionalConfig: true, state },
    env: { HOME: dir },
    async register(text) {
      const file = join(dir, '.sacty', 'config.yaml');
      await mkdir(join(dir, '.sacty'), { recursive: true });
      await writeFile(file, text);
      return file;
    },
    async select(text) {
      const config = join(dir, 'operation.yaml');
      await writeFile(config, text);
      return { config, state };
    },
  };
}

const json = (value: unknown): NodeJS.ProcessEnv => ({ SACTY_PROJECTS_JSON: JSON.stringify(value) });
const names = ({ config }: LoadedSettings): string[][] =>
  [config.projects, config.registrations ?? {}, config.registration_faults ?? {}].map((table) =>
    Object.keys(table),
  );

test('a name and a URL are enough to start and to look around', async (t) => {
  const { dir, env, options, register } = await place(t);
  const text = `projects:\n  sacty: ${url}\n`;
  const file = await register(text);
  const { close, notices = [], service, automaticWork } = await openService(options, undefined, env);
  try {
    assert.equal(automaticWork, false);
    const { config } = await service.current();
    assert.deepEqual([config.projects, config.registrations], [{}, { sacty: url }]);
    assert.equal(config.backends?.[config.defaults.backend].kind, 'docker');
    assert.deepEqual(await service.list(10), []);
    const { stages } = await service.projectContext('', config.defaults.context);
    assert.equal(typeof stages, 'object');
  } finally {
    await close();
  }
  assert.equal(notices.length, 2);
  assert.match(notices[0], /AI の接続先がない.*providers.*-config/);
  assert.match(notices[1], /手元の Docker/);
  // The folder of the registration can belong to another program.
  assert.equal(await readFile(file, 'utf8'), text);
  assert.deepEqual(await readdir(join(dir, '.sacty')), ['config.yaml']);
});

test('settings without projects are shared by everything that is registered', async (t) => {
  const { env, register, select } = await place(t);
  await register(`projects: {sacty: "${url}", other: "https://github.com/example/other.git"}\n`);
  const loaded = await loadSettings(await select(connected), env);
  assert.equal(loaded.automaticWork, true);
  assert.deepEqual(names(loaded), [[], ['sacty', 'other'], []]);
  assert.equal(loaded.config.agents['lead'].provider, 'codex');
  assert.deepEqual([loaded.problems, loaded.notices], [[], []]);
});

test('guidance for a name that nobody registered is reported and stops nothing', async (t) => {
  const { env, select } = await place(t);
  const rules = (...listed: string[]): string =>
    `git_access: {guidance: {${listed.map((name) => `${name}: {repo: /srv/rules}`).join(', ')}}}\n`;
  const registered = { ...env, ...json({ sacty: url, broken: '/srv/git/app' }) };
  const loaded = await loadSettings(await select(connected + rules('sacty', 'broken', 'sacti')), registered);
  assert.deepEqual(names(loaded), [[], ['sacty'], ['broken']]);
  // A registration with an error already has its own problem.
  assert.equal(loaded.problems.length, 1);
  assert.equal(loaded.notices.length, 1);
  assert.match(loaded.notices[0], /^sacti: .*git_access\.guidance.*登録した Git の規約を使います/);
  assert.doesNotMatch(loaded.notices[0], /\/srv/);

  // A project of the settings file selects its guidance in another way.
  const own = await loadSettings(await select(settings + rules('shop')), env);
  assert.deepEqual([names(own), own.problems], [[['shop'], [], []], []]);
  assert.match(own.notices[0], /^shop: /);
});

test('feature grants use the registered repository identity and report unused entries', async (t) => {
  const { env, select } = await place(t);
  const entry = (origin: string) =>
    `{url: "${origin}",profiles: {qa: {repository: "${url}", comparison: {command: [/opt/probe], input: 残数}}}}`;
  const options = await select(
    `${connected}git_access: {features: {sacty: ${entry(url)}, moved: ${entry(url)}, typo: ${entry(url)}}}\n`,
  );
  const loaded = await loadSettings(options, {
    ...env,
    ...json({ sacty: url, moved: 'https://github.com/example/other.git' }),
  });
  assert.equal(loaded.notices.length, 2);
  assert.match(loaded.notices[0], /^moved: .*git_access\.features/);
  assert.match(loaded.notices[1], /^typo: .*git_access\.features/);
  assert.doesNotMatch(loaded.notices.join('\n'), /probe/);
});

test('added checks that no task can use are reported and stop nothing', async (t) => {
  const { env, select } = await place(t);
  const entry = (origin: string): string =>
    `{url: "${origin}", repository: "${url}", checks: [[secret-check]]}`;
  const other = 'https://github.com/example/other.git';
  const added = `sacty: {web: ${entry(url)}, api: ${entry(other)}}, sacti: {web: ${entry(url)}}`;
  const options = await select(`${connected}git_access: {added_checks: {${added}}}\n`);
  const loaded = await loadSettings(options, { ...env, ...json({ sacty: url }) });
  assert.deepEqual([names(loaded), loaded.problems], [[[], ['sacty'], []], []]);
  assert.equal(loaded.notices.length, 2);
  assert.match(loaded.notices[0], /^sacty: .*added_checks.*対象 api の url が、登録した Git と違う/);
  assert.match(loaded.notices[1], /^sacti: .*added_checks.*登録したプロジェクトにない/);
  assert.doesNotMatch(loaded.notices.join('\n'), /secret-check/);
});

test('environments that leave the base image at its standard name are reported and stop nothing', async (t) => {
  const { env, select } = await place(t);
  const registered = { ...env, ...json({ sacty: url }) };
  const web = 'web: {image: registry.example/private/web:v2}';
  const load = async (text: string): Promise<LoadedSettings> => loadSettings(await select(text), registered);

  const { notices, problems } = await load(`${connected}environments: {${web}}\n`);
  assert.deepEqual([problems, notices.length], [[], 1]);
  assert.match(notices[0], /environments に sacty-base がない.*標準の sacty-base:dev を使います/);
  assert.doesNotMatch(notices[0], /registry\.example/);

  // Either the base is registered as well, or the operator has written the image of the backend.
  const base = 'sacty-base: {image: sacty-base:v2}';
  const own = 'backends: {local: {kind: docker, image: worker:v2}}\ndefaults: {backend: local}\n';
  for (const text of [`environments: {${web}, ${base}}\n`, `${own}environments: {${web}}\n`]) {
    assert.deepEqual((await load(connected + text)).notices, [], text);
  }
});

test('a permission for a proposal that nobody can make is reported and stops nothing', async (t) => {
  const { env, select } = await place(t);
  const hosted = 'https://git.example.org/team/context.git';
  const unread = 'https://github.com/example/unread.git';
  const missing = 'https://github.com/example/missing.git';
  const repositories = `repositories: ["${url}", "${hosted}"]`;
  const proposals = `proposals: [git@github.com:Example/project-context, "${hosted}", "${unread}", "${missing}"]`;
  const options = await select(`${connected}git_access: {${repositories}, ${proposals}}\n`);
  const registered = json({ sacty: url, alias: url, hosted, unread });
  const { notices, problems } = await loadSettings(options, { ...env, ...registered });
  // Only the registration itself is wrong here, and one problem says so.
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^unread: .*git_access\.repositories/);
  const unused = notices.filter((notice) => notice.includes('git_access.proposals'));
  assert.equal(unused.length, 2);
  assert.match(unused[0], /team\/context\.git は github\.com にない/);
  assert.match(unused[1], /missing\.git: .*登録した Git にない/);
});

test('the retired list of repositories for drafts stops the start and says what to do', async (t) => {
  const { env, options, select } = await place(t);
  const registered = { ...env, ...json({ sacty: url }) };
  // An empty list used to prevent every draft, so none of them may be ignored.
  for (const list of [' [example/shop]', ' []', '']) {
    const start = await select(`${connected}pr_first:${list}\n`);
    await assert.rejects(openService(start, undefined, registered), (error) => {
      const { message } = describeFailure(error);
      assert.match(message, /pr_first は廃止.*削除してください/, list);
      assert.doesNotMatch(message, /example\/shop/);
      return true;
    });
  }
  await assert.rejects(stat(options.state), { code: 'ENOENT' });
});

test('settings with projects stay as they were and never open the default file', async (t) => {
  const { env, register, select } = await place(t);
  await register('projects: [');
  const loaded = await loadSettings(await select(settings), env);
  assert.deepEqual(names(loaded), [['shop'], [], []]);
  assert.deepEqual([loaded.problems, loaded.notices], [[], []]);
  assert.equal('registrations' in loaded.config, false);
});

test('a name in both places is unusable, and the others still work', async (t) => {
  const { env, select } = await place(t);
  const registered = { shop: url, team: url, broken: '/srv/git/app' };
  const options = await select(settings);
  const loaded = await loadSettings(options, { ...env, ...json(registered) });
  assert.deepEqual(names(loaded), [[], ['team'], ['shop', 'broken']]);
  assert.match(loaded.problems[0], /^shop: .*どちらも使えません/);
  assert.match(loaded.problems[1], /^broken: .*手元のパス/);
});

test('the history stays available even if no registration can be used', async (t) => {
  const { env, options, register } = await place(t);
  await register('projects: {first: /srv/git/app, second: "http://git.example.org/team/app"}\n');
  const { close, notices = [], service, automaticWork } = await openService(options, undefined, env);
  t.after(close);
  assert.equal(automaticWork, false);
  assert.deepEqual(await service.list(10), []);
  assert.deepEqual(
    notices.slice(0, 2).map((notice) => notice.split(':')[0]),
    ['first', 'second'],
  );
});

test('a list that was cleared on purpose leaves the history', async (t) => {
  const { env, options, register, select } = await place(t);
  await register('projects: {}\n');
  const { close, notices = [], service, automaticWork } = await openService(options, undefined, env);
  t.after(close);
  assert.equal(automaticWork, true);
  assert.deepEqual(await service.list(10), []);
  assert.match(notices[0], /登録がすべて消されています.*履歴/);

  // Whoever clears the registrations does not lose the projects of the settings file.
  const kept = await loadSettings(await select(settings), { ...env, ...json({}) });
  assert.deepEqual([names(kept), kept.notices], [[['shop'], [], []], []]);
});

test('nothing starts without any project or with a selected file that is missing', async (t) => {
  const { dir, env, options, register, select } = await place(t);
  const shows =
    (expected: RegExp) =>
    (error: unknown): boolean =>
      expected.test(describeFailure(error).message);
  await assert.rejects(
    openService(options, undefined, env),
    shows(/登録がありません.*~\/\.sacty\/config\.yaml/),
  );
  await assert.rejects(openService(await select(connected), undefined, env), shows(/登録がありません/));

  await register(`projects: {sacty: "${url}"}\n`);
  const missing = { config: join(dir, 'missing.yaml'), state: options.state };
  await assert.rejects(openService(missing, undefined, env), shows(/設定ファイル .* を読み取れません/));
  const both = { ...env, ...json({ sacty: url }), SACTY_CONFIG: join(dir, 'projects.yaml') };
  await assert.rejects(openService(options, undefined, both), shows(/同時に指定できません/));
  await assert.rejects(stat(options.state), { code: 'ENOENT' });
});

test('the prices of the operator are read at the start and change nothing else', async (t) => {
  const { env, select } = await place(t);
  const options = await select(settings);
  const prices = (value: object): NodeJS.ProcessEnv => ({ ...env, SACTY_PRICING_JSON: JSON.stringify(value) });
  const { config: standard, notices } = await loadSettings(options, env);
  assert.equal(standard.pricing?.common.codex['gpt-6.1-terra'].rates.input, 1);
  assert.deepEqual(notices, []);

  const loaded = await loadSettings(
    options,
    prices({
      version: 1,
      prices: { codex: { 'gpt-6.1-terra': { input: 0.8125 } } },
      backends: { local: { claude: { 'claude-opus-5-6': { output: 16.0625 } } } },
    }),
  );
  const { pricing, ...others } = loaded.config;
  assert.ok(pricing);
  assert.equal(pricing.common.codex['gpt-6.1-terra'].rates.input, 0.8125);
  assert.equal(pricing.common.claude['claude-opus-5-6'].rates.output, 20);
  assert.equal(pricing.backends?.local.claude['claude-opus-5-6'].rates.output, 16.0625);
  // Neither an agent nor a permission depends on a price.
  assert.deepEqual({ ...others, pricing: standard.pricing }, standard);
  assert.deepEqual([loaded.problems, loaded.notices.length], [[], 1]);
  assert.match(
    loaded.notices[0],
    /共通（gpt-6\.1-terra）、実行先 local（gpt-6\.1-terra、claude-opus-5-6）.*2026-12-30 版/,
  );
  assert.doesNotMatch(loaded.notices[0], /8125|0625/);

  const unknown = prices({ version: 1, backends: { remote: {} } });
  const expected = /SACTY_PRICING_JSON: backends\.remote は使えません.*local/;
  await assert.rejects(openService(options, undefined, unknown), (error) => {
    assert.match(describeFailure(error).message, expected);
    return true;
  });
  await assert.rejects(stat(options.state), { code: 'ENOENT' });
});

test('an installation for several people needs a list of repositories', async (t) => {
  const { env, options, register, select } = await place(t);
  await register(`projects: {sacty: "${url}", other: "https://git.example.org/team/app"}\n`);
  const database = { driver: 'postgres', dsn: 'env:SACTY_TEST_UNSET_DSN' } as const;
  const denied = async (start: StartOptions): Promise<string[]> => {
    const { config, problems } = await loadSettings(start, env);
    // A denied project stays visible with its reason.
    assert.deepEqual(Object.keys(config.registrations ?? {}), ['sacty', 'other']);
    for (const problem of problems) assert.match(problem, /運用者が.*git_access\.repositories/);
    return problems.map((problem) => problem.split(':')[0]);
  };
  assert.deepEqual(await denied(options), []);
  assert.deepEqual(await denied({ ...options, database }), ['sacty', 'other']);

  const list = 'git_access: {repositories: ["https://github.com/example/"]}\n';
  const listed = await select(connected + list);
  assert.deepEqual(await denied({ ...listed, database }), ['other']);
  // The list also decides for a single person.
  assert.deepEqual(await denied(listed), ['other']);
});

test('selecting a shared database does not authorize automatic work without the settings file', async (t) => {
  const { env, options, register, select } = await place(t);
  await register(`projects: {sacty: "${url}"}\n`);
  for (const driver of ['postgres', 'mysql'] as const) {
    const database = { driver, dsn: 'env:SACTY_TEST_UNSET_DSN' };
    assert.equal((await loadSettings({ ...options, database }, env)).automaticWork, false);
  }
  const configured = await select(connected);
  const database = { driver: 'postgres', dsn: 'env:SACTY_TEST_UNSET_DSN' } as const;
  assert.equal((await loadSettings({ ...configured, database }, env)).automaticWork, true);
});

test('only a journal on this host belongs to a single person', () => {
  assert.equal(isShared({}), false);
  assert.equal(isShared({ database: { driver: 'sqlite', dsn: '' } }), false);
  assert.equal(isShared({ database: { driver: 'mysql', dsn: 'env:DSN' } }), true);
});
