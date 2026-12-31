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
    agents: { lead: { provider: 'codex' } },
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
  assert.ok(text.endsWith(`${row('AI の送信先', 'Codex（OpenAI、API キー）')}\n`), text);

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

  const empty = { config: { projects: {}, agents: {}, providers: {} } as unknown as Config, revision: 0 };
  const nothing = await output(['projects'], { current: async () => empty });
  includes(nothing, ['config.yaml', 'Git の URL']);
  assert.ok(!nothing.includes('AI の送信先'));
});

test('the list names the repository that receives a draft from a project of the settings', async () => {
  const github = 'example/shop';
  const config = {
    projects: {
      shop: { path: '/srv/private/shop', github },
      tool: { path: '/srv/private/tool' },
      // It only runs the demo, whose answers are never published.
      trial: { path: '/srv/private/trial', github: 'example/trial', backends: ['demo'] },
    },
    providers: { codex: { auth: { mode: 'api-key', secret: 'env:PRIVATE_KEY' } } },
    agents: { lead: { provider: 'codex' } },
    backends: {
      local: { kind: 'docker', image: 'worker:test' },
      demo: { kind: 'docker', image: 'sacty-v2-demo:dev' },
    },
  } as unknown as Config;
  const methods = { current: async () => ({ config, revision: 0 }) };
  const [shop, tool, trial] = (await output(['projects'], methods)).split('\n');
  assert.deepEqual(
    [shop, tool, trial],
    [
      `shop   ${row('運用設定で定義', '検証後にドラフト PR を自動で作成', github)}`,
      'tool   運用設定で定義',
      'trial  運用設定で定義',
    ],
  );
  assert.deepEqual(JSON.parse(await output(['-json', 'projects'], methods)), [
    { name: 'shop', registered: false, github, pr_first: true },
    { name: 'tool', registered: false },
    { name: 'trial', registered: false },
  ]);
});

test('whoever can receive the code is named beside the suggested request', async () => {
  const codex = { provider: 'codex', auth: 'subscription' } as const;
  // Only the preview knows what its digest covers, so nothing else is asked.
  const one = await output(['projects', 'stock'], showing(preview({ recipients: [codex] })));
  assert.ok(one.endsWith(`\n${row('AI の送信先', 'Codex（OpenAI、定額契約）')}\n`), one);
  assert.ok(!one.includes('引き継ぐ'));

  // The operator has chosen who runs this one, so it must not read like OpenAI itself.
  const compatible = { provider: 'codex', auth: 'openai-compatible' } as const;
  const gateway = await output(['projects', 'stock'], showing(preview({ recipients: [compatible] })));
  includes(gateway, [row('AI の送信先', 'Codex（運用者が指定した OpenAI 互換の接続先）')]);

  const both = preview({ recipients: [codex, { provider: 'claude', auth: 'bedrock' }] });
  const text = await output(['projects', 'stock'], showing(both));
  const lines = [
    row('AI の送信先', 'まず Codex（OpenAI、定額契約）'),
    '  使えないと分かった工程は、自動で Claude Code（Amazon Bedrock）に引き継ぐことがあります。依頼やコードは両方に渡り得ます。',
  ];
  assert.ok(text.endsWith(`\n${lines.join('\n')}\n`), text);
  const json = JSON.parse(await output(['-json', 'projects', 'stock'], showing(both))) as ProjectPreview;
  assert.deepEqual(json.recipients, both.recipients);

  for (const recipients of [[], undefined]) {
    const none = await output(['projects', 'stock'], showing(preview({ recipients })));
    assert.ok(!none.includes('AI の送信先'));
  }
});

test('a preview explains the project and leads to a request for exactly this content', async () => {
  const text = await output(['projects', 'stock'], showing(preview({ warnings: ['対象は使いません'] })));
  includes(text, [
    `在庫管理（stock）\n${row('定義の Git の版', `${url}@bbbbbbbbbbbb`)}\n`,
    row('作業対象', '1 件'),
    row('  web', warehouse, 'main', '環境 nodejs、nodejs-playwright（先頭を優先）'),
    // A limit on changes alone does not limit what is fetched.
    `${row('取得範囲 リポジトリ全体', '変更範囲 src、test', '検証 node --test')}\n`,
    row('コードを変えない依頼の作業環境', 'sacty-base'),
    row('規約', 'sacty-v1', '2 層（番号の順に重ねる）'),
    row('  層 1', 'sacty-default', 'Sacty v2 に付属（eeeeeeeeeeee）'),
    row('  層 2', `${url}//guide`, 'bbbbbbbbbbbb'),
    row('採用', '規約 1 件', 'スキル 1 件（count）'),
    // One line for each kind. The sources and reasons are in the full list.
    `${row('保護', '1 件', 'count')}\n${row('不採用', '1 件', 'count')}\n${row('規約の注意', '7 件')}\n`,
    row('禁止の設定', 'Claude Code 1 件'),
    row('Codex では実行できません', 'rules', '再現できない禁止があります'),
    `${row('使えない機能', '1 件', 'MCP stock')}\n${row('規約の全件', 'projects stock -context')}\n`,
    // The only target needs no name.
    `${row('注意', '対象は使いません')}\n${row('確認値', seal)}\n${row('依頼', `create -project stock -preview ${seal} -title '…'`)}`,
  ]);
  assert.ok(!text.includes('private') && !text.includes('本文') && !text.includes('要対応'));
});

test('a target whose change becomes a draft by itself is named before the request', async () => {
  const drafting = preview({ pr_first: { web: 'example/warehouse' } });
  const text = await output(['projects', 'stock'], showing(drafting));
  includes(text, [
    `${row('PR 方式の作業対象', '検証後、差分の承認を待たずにドラフト PR を自動で作成')}\n${row('  web', 'example/warehouse')}\n`,
  ]);
  assert.ok(text.indexOf('PR 方式') < text.indexOf(row('依頼', 'create')));
  assert.ok(!(await output(['projects', 'stock'], showing(preview()))).includes('PR 方式'));
});

test('what stops a request is shown beside it, with the action before the reasons', async () => {
  const message = '実装を始められません。規約の Git で禁止を見直してください';
  const stops = [{ message, reasons: ['a.rules: 理由 1。', 'ほか 2 件。'] }];
  const text = await output(['projects', 'stock'], showing(preview({ stops, warnings: ['対象は使いません'] })));
  includes(text, [
    [
      row('注意', '対象は使いません'),
      row('要対応', message),
      row('  理由', 'a.rules: 理由 1。'),
      row('  理由', 'ほか 2 件。'),
      row('確認値', seal),
    ].join('\n'),
  ]);
  const json = await output(['-json', 'projects', 'stock'], showing(preview({ stops })));
  assert.deepEqual((JSON.parse(json) as ProjectPreview).stops, stops);
});

test('the request names a backend only if the skills in use need one', async () => {
  const text = await output(['projects', 'stock'], showing(preview({ pack_backends: ['shared', 'spare'] })));
  includes(text, [
    row('依頼', `create -project stock -backend shared -preview ${seal} -title '…'`),
    '補助ファイルがあるため、使える実行先は shared、spare だけです。',
  ]);
  const free = await output(['projects', 'stock'], showing(preview()));
  assert.ok(!free.includes('-backend') && !free.includes('補助ファイル'));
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
  const text = await output(['projects', 'stock', '-context'], { projectContext: async () => context });
  includes(text, [
    `${row('保護', 'count', '保護した層 team')}\n`,
    row('保護した名前', 'approval', '保護した層 team', '使うスキルがなく、後の層の定義も使いません'),
    row('不採用', 'draft', 'base/draft', '後の層が除外（team）'),
  ]);
  assert.ok(!text.includes(row('不採用', 'approval')));
  includes(await output(['projects', 'stock'], showing(preview({ context }))), [
    row('保護した名前', '1 件', 'approval'),
    `${row('不採用', '1 件', 'draft')}\n`,
  ]);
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

test('a target tells what is fetched apart from what may be changed', async () => {
  const { definition } = preview();
  const targets = {
    web: { repository: warehouse, source_paths: ['src', 'test'], allowed_paths: ['src'] },
    // Without its own list, the change follows what is fetched.
    api: { repository: warehouse, source_paths: ['api'] },
    docs: { repository: warehouse, source_paths: ['docs'] },
  };
  const limit = { code: 'forbidden' as const, message: '使える作業環境がありません' };
  const shown = preview({ definition: { ...definition, targets }, read_only: { docs: limit } });
  includes(await output(['projects', 'stock'], showing(shown)), [
    `${row('取得範囲 src、test', '変更範囲 src')}\n`,
    `${row('取得範囲 api', '変更範囲 api')}\n`,
    // A question reads the code as well.
    `${row('相談や調査だけに使えます', '取得範囲 docs')}\n`,
  ]);
});

test('only a target that is read from a copy of the service says so', async () => {
  const { definition } = preview();
  const targets = {
    web: { repository: warehouse, branch: 'main' },
    api: { repository: warehouse, branch: 'main' },
    docs: { repository: warehouse },
    old: { repository: warehouse },
  };
  const limit = { code: 'forbidden' as const, message: '使える作業環境がありません' };
  const fault = { code: 'forbidden' as const, message: '許可されていません' };
  // An earlier service does not send the names.
  const earlier = preview({
    definition: { ...definition, targets },
    read_only: { docs: limit },
    faults: { old: fault },
  });
  const shown: ProjectPreview = { ...earlier, local: ['web', 'docs', 'old'] };
  const place = '取得元 サービス側のローカル Git';
  const text = await output(['projects', 'stock'], showing(shown));
  includes(text, [
    row('  web', warehouse, 'main', place, '環境は許可されたものから選定'),
    row('  api', warehouse, 'main', '環境は許可されたものから選定'),
    // A question reads the same copy.
    row('  docs', warehouse, '既定のブランチ', place, '相談や調査だけに使えます'),
    `${row('  old', '使えません', fault.message)}\n`,
  ]);
  assert.equal(text.split(place).length - 1, 2);

  const json = JSON.parse(await output(['-json', 'projects', 'stock'], showing(shown))) as ProjectPreview;
  assert.deepEqual(json.local, ['web', 'docs', 'old']);

  // Without a name that fits, the same targets lose that cell and nothing else.
  for (const local of [undefined, [], ['other']]) {
    const silent = local === undefined ? earlier : { ...earlier, local };
    const plain = await output(['projects', 'stock'], showing(silent));
    assert.equal(plain, text.split(row('', place)).join(''));
    // The guidance has a source as well, which tells nothing about a target.
    assert.deepEqual(
      plain.split('\n').filter((line) => line.includes('取得元')),
      [row('禁止の設定', 'Claude Code 1 件', '内容は規約の取得元で確認')],
    );
  }
  const without = JSON.parse(await output(['-json', 'projects', 'stock'], showing(earlier))) as ProjectPreview;
  assert.ok(!('local' in without));
});

test('a long list of paths tells that it is cut and where all of it is', async () => {
  const { definition } = preview();
  const paths = Array.from({ length: 17 }, (_, i) => `packages/part-${i}/src`);
  const web = { repository: warehouse, source_paths: paths, allowed_paths: ['packages/part-0/src'] };
  const shown = preview({ definition: { ...definition, targets: { web } } });
  const all = row('範囲の全件', '-json projects stock の definition.targets');
  const text = await output(['projects', 'stock'], showing(shown));
  assert.match(text, /取得範囲 packages\/part-0\/src、.*…（全 17 件）\u3000変更範囲 packages\/part-0\/src\n/);
  includes(text, [`\n${all}\n`]);
  const json = JSON.parse(await output(['-json', 'projects', 'stock'], showing(shown))) as ProjectPreview;
  assert.deepEqual(json.definition.targets.web.source_paths, paths);

  // Neither a short list nor a target that shows no paths needs the hint.
  const fault = { code: 'forbidden' as const, message: '使えません' };
  for (const other of [preview(), { ...shown, faults: { web: fault } }]) {
    const plain = await output(['projects', 'stock'], showing(other));
    assert.ok(!plain.includes('範囲の全件') && !plain.includes('（全 '), plain);
  }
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
    row('不採用', 'count', 'child', '前の層が名前を保護しているため不採用（base）'),
    row('規約の注意', 'file-6', '警告 6'),
    row('使えない機能', 'MCP stock', 'mcp.yaml'),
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
