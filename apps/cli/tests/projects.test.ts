import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ApplicationError } from '@sacty/application/errors';
import type { Service } from '@sacty/application/service';
import type { Config, Material } from '@sacty/contracts/config';
import type { ContextMaterial, ProjectPreview } from '@sacty/contracts/task';

import { row } from '../src/extra/output.js';
import { includes, output, refused, start } from './support.js';

const url = 'https://github.com/example/project-context.git';
const warehouse = 'https://github.com/example/warehouse.git';
const commit = 'b'.repeat(40);
const seal = 'c'.repeat(64);

const material: Material = {
  rules: [{ source: `${url}//rules.md`, text: '規約の本文' }],
  skills: { count: { source: `${url}//skills/count/SKILL.md`, text: 'スキルの本文', locked: false } },
  denials: [
    { provider: 'claude', source: 'settings', rule: 'Read(./private/**)' },
    { provider: 'claude', source: 'settings', rule: 'Read(./private/**)' },
    { provider: 'codex', source: 'rules', unenforceable: '再現できない禁止があります' },
  ],
  unavailable: [{ kind: 'mcp', name: 'stock', source: 'mcp.yaml' }],
};

const guidance: ContextMaterial = {
  digest: 'd'.repeat(64),
  // The same guidance for several stages is one guidance for a person.
  stages: { plan: material, implement: material },
  versions: [
    { name: 'sacty-default', origin: 'builtin', ref: '', commit: '', digest: 'e'.repeat(64) },
    {
      name: `${url}//guide`,
      origin: 'git',
      url,
      directory: 'guide',
      ref: 'refs/heads/main',
      commit,
      digest: 'f'.repeat(64),
      submodules: [{ path: 'guide/skills', url: 'https://github.com/example/skills.git', commit }],
    },
  ],
  record: {
    format: 'sacty-v1',
    reader: 1,
    items: [
      { kind: 'rule', source: 'rules.md', use: 'adopted' },
      { kind: 'skill', name: 'count', source: 'base', use: 'adopted', locked: true },
      { kind: 'skill', name: 'count', source: 'child', use: 'refused', by: 'base' },
    ],
    warnings: Array.from({ length: 7 }, (_, i) => ({ source: `file-${i}`, message: `警告 ${i}` })),
  },
};

function preview(parts: Partial<ProjectPreview> = {}): ProjectPreview {
  return {
    url,
    commit,
    digest: 'a'.repeat(64),
    preview: seal,
    definition: {
      name: '在庫管理',
      context: { format: 'sacty-v1', path: 'guide' },
      base_environment: 'sacty-base',
      targets: {
        web: {
          repository: warehouse,
          branch: 'main',
          environments: ['nodejs', 'nodejs-playwright'],
          allowed_paths: ['src', 'test'],
          checks: [['node', '--test']],
        },
      },
    },
    context: guidance,
    ...parts,
  };
}

const showing = (shown: ProjectPreview): Partial<Service> => ({ previewProject: async () => shown });

test('the list names every project and the reason of each fault', async () => {
  const config = {
    projects: { app: { path: '/srv/private/app' } },
    registrations: { stock: url, closed: 'https://git.example.org/closed.git' },
    registration_faults: { broken: { code: 'invalid', message: 'URL を確認してください' } },
    providers: { codex: { auth: { mode: 'api-key', secret: 'env:PRIVATE_KEY' } } },
  } as unknown as Config;
  const git = {
    sameRepository: () => false,
    permission: (repository: string) => (repository === url ? 'granted' : 'denied') as 'granted' | 'denied',
    permitsDirectory: () => false,
    assignsCheckout: () => false,
  };
  const methods = { current: async () => ({ config, git, revision: 0 }) };
  const text = await output(['projects'], methods);
  const [app, broken, closed = '', stock] = text.split('\n');
  assert.deepEqual(
    [app, broken, stock],
    ['app     運用設定で定義', `broken  ${row('使えません', 'URL を確認してください')}`, `stock   ${url}`],
  );
  assert.match(closed, /^closed {2}https:\/\/git\.example\.org\/closed\.git\u3000使えません\u3000.*git_access/);
  includes(text, ['使えない登録が 2 件', row('内容の確認', 'projects 名前')]);

  const json = await output(['-json', 'projects'], methods);
  const rows = JSON.parse(json) as { name: string; registered: boolean }[];
  assert.deepEqual(
    rows.map(({ name, registered }) => [name, registered]),
    [
      ['app', false],
      ['broken', true],
      ['closed', true],
      ['stock', true],
    ],
  );
  for (const shown of [text, json])
    assert.ok(!shown.includes('/srv/private') && !shown.includes('PRIVATE_KEY'));

  const empty = { config: { projects: {} } as unknown as Config, revision: 0 };
  includes(await output(['projects'], { current: async () => empty }), ['config.yaml', 'Git の URL']);
});

test('a preview explains the project and leads to a request for exactly this content', async () => {
  const text = await output(['projects', 'stock'], showing(preview({ warnings: ['AI の接続先がありません'] })));
  includes(text, [
    `在庫管理（stock）\n${row('定義の Git の版', `${url}@bbbbbbbbbbbb`)}\n`,
    row('作業対象', '1 件'),
    row('  web', warehouse, 'main', '環境 nodejs、nodejs-playwright（先頭を優先）'),
    '変更範囲 src、test　検証 node --test\n',
    row('コードを変えない依頼の作業環境', 'sacty-base'),
    row('規約', 'sacty-v1', '2 層（番号の順に重ねる）'),
    row('  層 1', 'sacty-default', 'Sacty v2 に付属（eeeeeeeeeeee）'),
    row('  層 2', `${url}//guide`, 'bbbbbbbbbbbb'),
    row('採用', '規約 1 件', 'スキル 1 件（count）'),
    row('保護', 'count'),
    row('不採用', 'count', 'child', '前の層が名前を保護しているため不採用（base）'),
    `${row('注意', 'file-4', '警告 4')}\n  ほか 2 件\n`,
    row('禁止の設定', 'Claude Code 1 件'),
    row('Codex では実行できません', 'rules', '再現できない禁止があります'),
    row('使えない機能', 'MCP stock', 'mcp.yaml'),
    row('注意', 'AI の接続先がありません'),
    row('確認値', seal),
    // The only target needs no name.
    row('依頼', `create -project stock -preview ${seal} -title '…'`),
  ]);
  assert.ok(!text.includes('private') && !text.includes('本文'));
});

test('a protection names its layer, and one without a skill is not counted as unused', async () => {
  const context: ContextMaterial = {
    ...guidance,
    record: {
      format: 'sacty-v1',
      reader: 1,
      items: [
        { kind: 'skill', name: 'count', source: 'base/count', use: 'adopted', locked: true, by: 'team' },
        { kind: 'skill', name: 'draft', source: 'base/draft', use: 'removed', by: 'team' },
        { kind: 'skill', name: 'approval', source: 'team/yaml', use: 'refused', locked: true, by: 'team' },
      ],
      warnings: [],
    },
  };
  const text = await output(['projects', 'stock'], showing(preview({ context })));
  includes(text, [
    `${row('保護', 'count', '保護した層 team')}\n`,
    row('保護した名前', 'approval', '保護した層 team', '使うスキルがなく、後の層の定義も使いません'),
    row('不採用', 'draft', 'base/draft', '後の層が除外（team）'),
  ]);
  assert.ok(!text.includes(row('不採用', 'approval')));
});

test('scripts are counted with the limit of the prohibitions, and only if there are any', async () => {
  const { record } = guidance;
  assert.ok(record);
  const context = { ...guidance, record: { ...record, scripts: ['skills/count/scripts/count.sh'] } };
  const text = await output(['projects', 'stock'], showing(preview({ context })));
  includes(text, [row('スキルのスクリプト', '1 件が起動の対象'), '禁止の設定では止まらない', '信頼できる規約']);
  const none = await output(['projects', 'stock'], showing(preview()));
  assert.ok(!none.includes('スクリプト'));
});

test('neither form of the preview repeats the guidance or its prohibitions', async () => {
  const json = await output(['-json', 'projects', 'stock'], showing(preview()));
  const shown = JSON.parse(json) as Record<string, unknown>;
  const { context, ...rest } = preview();
  assert.deepEqual(shown, {
    ...rest,
    context: {
      digest: context?.digest,
      versions: context?.versions,
      record: context?.record,
      rules: 1,
      skills: ['count'],
      denials: { claude: 1 },
      blocked: [{ provider: 'codex', source: 'rules', unenforceable: '再現できない禁止があります' }],
      unavailable: [{ kind: 'mcp', name: 'stock', source: 'mcp.yaml' }],
    },
  });
  assert.ok(!json.includes('private') && !json.includes('本文'));
});

test('a target with an error counts, but is never offered', async () => {
  const fault = { code: 'forbidden' as const, message: '作業環境 java は登録されていません' };
  const text = await output(['projects', 'stock'], showing(preview({ faults: { api: fault } })));
  includes(text, [
    row('作業対象', '2 件'),
    row('  api', '使えません', fault.message),
    row('依頼', `create -project stock -target 名前 -preview ${seal} -title '…'`),
    'コードを変える依頼には -target が必要です',
  ]);

  // A target that is defined and refused at the same time cannot be selected.
  const refusedOnly = await output(['projects', 'stock'], showing(preview({ faults: { web: fault } })));
  includes(refusedOnly, [row('作業対象', '1 件'), row('  web', '使えません', fault.message)]);
  assert.ok(!refusedOnly.includes('-target') && !refusedOnly.includes('warehouse.git'));

  const { definition } = preview();
  const none = await output(
    ['projects', 'stock'],
    showing(preview({ definition: { ...definition, targets: {} } })),
  );
  includes(none, [row('作業対象', 'なし', '相談、調査、企画を依頼できます')]);
});

test('a target that only lacks an environment is offered to questions', async () => {
  const limit = { code: 'forbidden' as const, message: '使える作業環境がありません' };
  const alone = preview({ read_only: { web: limit } });
  const text = await output(['projects', 'stock'], showing(alone));
  includes(text, [
    row('  web', warehouse, 'main', '相談や調査だけに使えます'),
    row('    ほかの依頼に使えない理由', limit.message),
    // A question reads no code unless it names the target, even if there is only one.
    row('依頼', `create -project stock -target web -preview ${seal} -title '…'`),
    'コードを変える依頼は、今はできません',
  ]);
  assert.ok(!text.includes(row('  web', '使えません')));
  const json = JSON.parse(await output(['-json', 'projects', 'stock'], showing(alone))) as ProjectPreview;
  assert.deepEqual([json.faults, json.read_only], [undefined, { web: limit }]);

  const { definition } = preview();
  const targets = { ...definition.targets, api: { repository: warehouse, allowed_paths: ['api'] } };
  const both = preview({ definition: { ...definition, targets }, read_only: { api: limit } });
  includes(await output(['projects', 'stock'], showing(both)), [
    row('  web', warehouse, 'main', '環境 nodejs'),
    row('  api', warehouse, '既定のブランチ', '相談や調査だけに使えます'),
    row('依頼', `create -project stock -target 名前 -preview ${seal} -title '…'`),
    'コードを変える依頼には -target が必要です',
  ]);
  includes(await output(['projects', 'stock'], showing(preview())), [
    'コードを読む場合だけ -target web を付けます',
  ]);
});

test('a target names the environments that a request can select, even if its definition has no list', async () => {
  const { definition } = preview();
  const targets = { api: { repository: warehouse, checks: [['node', '--test']] } };
  const open = preview({ definition: { ...definition, targets } });
  const permitted = { ...open, environments: { api: ['go', 'web'] } };
  includes(await output(['projects', 'stock'], showing(permitted)), [
    row('  api', warehouse, '既定のブランチ', '環境 go、web（先頭を優先）'),
  ]);
  includes(await output(['projects', 'stock'], showing(open)), [
    row('  api', warehouse, '既定のブランチ', '環境は許可されたものから選定'),
  ]);

  // The operator has not registered the other one that the definition lists.
  const narrowed = preview({ environments: { web: ['nodejs'] } });
  const text = await output(['projects', 'stock'], showing(narrowed));
  includes(text, [row('  web', warehouse, 'main', '環境 nodejs（先頭を優先）')]);
  const json = JSON.parse(await output(['-json', 'projects', 'stock'], showing(narrowed))) as ProjectPreview;
  assert.deepEqual(json.environments, { web: ['nodejs'] });
});

test('without its guidance, a project is explained but no request is suggested', async () => {
  const fault = { code: 'unreachable' as const, message: '規約の Git に接続できません' };
  const shown = preview({ context: undefined, context_fault: fault });
  const text = await output(['projects', 'stock'], showing(shown));
  includes(text, [
    row('規約', 'sacty-v1', '使えません', fault.message),
    row('  web', warehouse),
    'ほかのプロジェクトは使えます',
  ]);
  assert.ok(!text.includes('create -project'));
});

test('the composition of the guidance has its own option', async () => {
  const asked: string[][] = [];
  const methods: Partial<Service> = {
    projectContext: async (project, context) => {
      asked.push([project, context]);
      return guidance;
    },
  };
  const text = await output(['projects', 'stock', '-context'], methods);
  includes(text, [
    row('新しい依頼で使う規約', guidance.digest),
    row('  版', 'Sacty v2 に付属（eeeeeeeeeeee）'),
    `${row(`層 ${url}//guide`, '適用先は全工程')}\n${row('  Git の版', `refs/heads/main → ${commit}`)}\n`,
    row('  サブモジュール', 'guide/skills', `https://github.com/example/skills.git@${commit}`),
    row('注意', 'file-6', '警告 6'),
  ]);
  assert.ok(!text.includes('ほか') && !text.includes('private') && !text.includes('決定はありません'));
  const json = await output(['-json', 'projects', 'stock', '-context'], methods);
  assert.deepEqual(JSON.parse(json), guidance);
  assert.deepEqual(asked, [
    ['stock', 'stock'],
    ['stock', 'stock'],
  ]);
});

test('a mistake or a fault gives its reason and shows nothing else', async () => {
  for (const args of [['-context'], ['../stock'], ['stock', 'other'], [''], ['-target', 'web']]) {
    const started = start(['projects', ...args]);
    await refused(
      started.done,
      /projects NAME -context|プロジェクト名|余分な引数|指定できません/,
      args.join(' '),
    );
    assert.equal(started.output, '');
  }
  const unreachable = new ApplicationError('external', 'Git に接続できません');
  const started = start(['projects', 'stock'], { previewProject: () => Promise.reject(unreachable) });
  await refused(started.done, /^Git に接続できません$/);
  assert.deepEqual([started.output, started.closed], ['', 1]);
});
