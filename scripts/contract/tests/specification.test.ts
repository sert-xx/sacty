import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { parseYaml } from '@sacty/config/load/yaml';
import type { Node } from '@sacty/config/load/yaml';
import { ManagerOperation, PublicationRejection } from '@sacty/contracts/backend';
import { maxChecks, namePattern } from '@sacty/contracts/config';
import { maxPlaces, ObservedReason, Phase, RepairBase, SampleStatus, version } from '@sacty/contracts/job';
import type { PullReviewInput, Spec } from '@sacty/contracts/job';
import { Stage } from '@sacty/contracts/policy';
import { maxReportedModels, reportedModel, TokenKind, UsageStatus } from '@sacty/contracts/usage';
import type { ModelUsage, UsageDetails } from '@sacty/contracts/usage';
import { apiMethods } from '@sacty/domain/services';
import { validateRequest, validateResult, validateSource, validateSpec } from '@sacty/domain/job';
import { errorStatus, protocolHeader, protocolVersion, rejectionStatus } from '@sacty/execution/http/messages';

// 独自の Manager を作る人は、公開仕様と文書だけを頼りにする。実装とのずれをここで見つける。

const root = path.resolve(import.meta.dirname, '../../..');
const read = (name: string): string => readFileSync(path.join(root, name), 'utf8');
const specification = parseYaml(read('api/manager-v2.yaml'));

function at(node: Node, ...names: string[]): Node {
  let current = node;
  for (const name of names) {
    const next: Node | undefined = current.kind === 'map' ? current.fields.get(name) : undefined;
    assert.ok(next !== undefined, `公開仕様の ${names.join(' > ')} に ${name} がありません`);
    current = next;
  }
  return current;
}

function scalar(node: Node): string | number | boolean | null {
  assert.ok(node.kind === 'scalar');
  return node.value;
}

function sortedItems(node: Node): string[] {
  assert.ok(node.kind === 'list');
  return node.items.map((item) => String(scalar(item))).sort();
}

function names(node: Node): string[] {
  assert.ok(node.kind === 'map');
  return [...node.fields.keys()].sort();
}

const schema = (...names: string[]): Node => at(specification, 'components', 'schemas', ...names);
const request = (...names: string[]): Node =>
  schema('Dispatch', 'properties', 'request', 'properties', ...names);
const observed = (...names: string[]): Node =>
  schema('Observed', 'properties', 'status', 'properties', ...names);

test('公開仕様の操作、版、エラーは実装と一致する', () => {
  const paths = at(specification, 'paths');
  assert.ok(paths.kind === 'map');
  const operations = Object.values(ManagerOperation).map((name) => `/v2/${name}`);
  assert.deepEqual([...paths.fields.keys()].sort(), operations.sort());

  const protocol = at(specification, 'components', 'parameters', 'Protocol');
  assert.equal(String(scalar(at(protocol, 'name'))).toLowerCase(), protocolHeader);
  assert.equal(scalar(at(protocol, 'schema', 'const')), protocolVersion);
  assert.equal(scalar(request('version', 'const')), version);

  const responses: [string, Record<string, number>][] = [
    ['Failure', errorStatus],
    ['PublishFailure', { ...errorStatus, ...rejectionStatus }],
  ];
  for (const [name, statuses] of responses) {
    const failure = at(specification, 'components', 'responses', name);
    const body = at(failure, 'content', 'application/json', 'schema');
    assert.deepEqual(sortedItems(at(body, 'properties', 'error', 'enum')), Object.keys(statuses).sort());
    const groups = String(scalar(at(failure, 'description'))).split(' / ');
    for (const [code, expected] of Object.entries(statuses)) {
      const described = groups.some((group) => group.startsWith(`${expected} `) && group.includes(code));
      assert.ok(described, `${name} ${expected} ${code}`);
    }
  }
});

// 通信の版は変わらないので、独自の Manager の運用者は、仕様書の版と文書だけで追加に気付く。
test('今の仕様書の版で加わった項目と、切り替えるときの注意を、文書が示す', () => {
  const release = String(scalar(at(specification, 'info', 'version')));
  const [, rest = ''] = read('docs/manager.md').split(`\n### 仕様書 ${release} の変更\n`);
  const [section = ''] = rest.split(/^#{2,3} /m);
  const protocol = `X-Kouba-Protocol: ${protocolVersion}`;
  for (const text of [
    '`request.input.services`',
    '`result.service_calls`',
    '`POST /v2/operate`',
    '`422 not_dispatched`',
    '`request.input.inspect_pull`',
    '`result.analysis`',
    '`evidence_id`',
    '`previous.append`',
    '`request.input.pull_review`',
    `\`${protocol}\``,
    '`400 invalid`',
    '「未完了」',
  ]) {
    assert.ok(section.includes(text), `${release}: ${text}`);
  }
});

test('サービスの許可と実行記録に宛先の上書きや認証値を含めない', () => {
  const grants = request('input', 'properties', 'services', 'items');
  const calls = observed('result', 'properties', 'service_calls', 'items');
  for (const [item, keys] of [
    [grants, ['name', 'project', 'url', 'write']],
    [calls, ['method', 'name', 'status']],
  ] as const) {
    assert.deepEqual(names(at(item, 'properties')), keys);
    assert.deepEqual(sortedItems(at(item, 'required')), keys);
    assert.equal(scalar(at(item, 'additionalProperties')), false);
  }
  assert.deepEqual(sortedItems(at(calls, 'properties', 'method', 'enum')), [...apiMethods].sort());
});

test('再レビューで現行の根拠を指す ID は任意とし、従来の判断も受け付ける', () => {
  const decision = observed('result', 'properties', 'analysis', 'properties', 'decisions', 'items');
  assert.deepEqual(sortedItems(at(decision, 'required')), ['id', 'state', 'why']);
  assert.equal(scalar(at(decision, 'properties', 'evidence_id', 'type')), 'string');
});

test('公開していないと証明できた理由は、公開の操作だけが返し、文書で説明する', () => {
  const paths = at(specification, 'paths');
  for (const name of Object.values(ManagerOperation)) {
    const reference = scalar(at(paths, `/v2/${name}`, 'post', 'responses', 'default', '$ref'));
    const response = name === 'publish' ? 'PublishFailure' : 'Failure';
    assert.equal(reference, `#/components/responses/${response}`, name);
  }
  const guide = read('docs/manager.md');
  for (const code of Object.values(PublicationRejection)) {
    assert.ok(guide.includes(`\`{"error":"${code}"}\` | \`${rejectionStatus[code]} ${code}\``), code);
  }
});

test('公開仕様の選択肢は実装と一致する', () => {
  const choices: [Node, Record<string, string>][] = [
    [schema('Stage', 'examples'), Stage],
    [observed('phase', 'enum'), Phase],
    [observed('observed_reason', 'enum'), ObservedReason],
    [schema('Sample', 'properties', 'status', 'enum'), SampleStatus],
    [request('input', 'properties', 'repair_bases', 'items', 'enum'), RepairBase],
  ];
  for (const [node, known] of choices) assert.deepEqual(sortedItems(node), Object.values(known).sort());
});

test('公開仕様の上限と下限は、実装が受け付ける範囲と一致する', () => {
  const limit = (name: string): number => Number(scalar(schema('Spec', 'properties', 'ttl_seconds', name)));
  const spec: Omit<Spec, 'ttl_seconds'> = {
    runtime: 'a'.repeat(32),
    id: 'b'.repeat(32),
    image: 'worker:test',
    stage: 'verify',
  };
  const check = (seconds: number): void => validateSpec({ ...spec, ttl_seconds: seconds });
  for (const seconds of [limit('minimum'), limit('maximum')]) assert.doesNotThrow(() => check(seconds));
  for (const seconds of [limit('minimum') - 1, limit('maximum') + 1]) assert.throws(() => check(seconds));

  assert.equal(scalar(request('checks', 'maxItems')), maxChecks);
  assert.equal(scalar(request('input', 'properties', 'places', 'maxItems')), maxPlaces);
  assert.equal(scalar(schema('Choice', 'properties', 'places', 'maxItems')), maxPlaces);
  // 最後の検証が終われば完了になるので、進捗はそれより少ない。
  assert.equal(scalar(observed('passed_checks', 'maximum')), maxChecks - 1);
});

test('空のファイルは空文字で表し、null は公開仕様でも実装でも不正になる', () => {
  assert.equal(scalar(schema('File', 'properties', 'data', 'type')), 'string');
  const source = (data: string | null) => ({ commit: 'c'.repeat(40), files: { 'empty.txt': { data } } });
  assert.doesNotThrow(() => validateSource(source(''), false));
  assert.throws(() => validateSource(source(null), false));
});

test('スキルのファイルとして公開仕様が認めるパスは、実装が受け付けるものと一致する', () => {
  const pattern = new RegExp(
    String(scalar(schema('Source', 'properties', 'pack', 'propertyNames', 'pattern'))),
  );
  const file = { data: '' };
  const send = (name: string): void => {
    const pack = { 'skills/audit/SKILL.md': file, [name]: file };
    validateSource({ commit: 'c'.repeat(40), files: {}, pack }, false);
  };
  for (const name of ['skills/audit/table.csv', 'skills/audit/scripts/run.mjs']) {
    assert.match(name, pattern);
    assert.doesNotThrow(() => send(name), name);
  }
  for (const name of ['table.csv', 'skills/README.md', 'skills/_audit/SKILL.md', 'src/skills/audit/SKILL.md']) {
    assert.doesNotMatch(name, pattern);
    assert.throws(() => send(name), Error, name);
  }
});

test('未実施の報告と、選べない時の回答の上限は、公開仕様と実装で一致する', () => {
  const usage = { input_tokens: 0, output_tokens: 0 };
  const limit = (node: Node, name: string): number => Number(scalar(at(node, name)));
  const longest = (node: Node): string => 'あ'.repeat(limit(node, 'maxLength'));

  const report = observed('result', 'properties', 'unmet');
  const names = ['feature', 'reason', 'done', 'remaining'];
  assert.deepEqual(sortedItems(schema('Unmet', 'required')), [...names].sort());
  const item: Record<string, string> = Object.fromEntries(
    names.map((name) => [name, longest(schema('Unmet', 'properties', name))]),
  );
  const accept = (unmet: object[]): void => validateResult({ usage, unmet }, 'respond', { holdsUnmet: true });
  const items = Array.from({ length: limit(report, 'maxItems') }, () => item);
  assert.doesNotThrow(() => accept(items));
  assert.throws(() => accept([...items, item]));
  for (const name of names) assert.throws(() => accept([{ ...item, [name]: `${item[name]}あ` }]), Error, name);

  const missing = schema('Choice', 'properties', 'missing');
  const reason = longest(schema('Choice', 'properties', 'reason'));
  const entry = longest(at(missing, 'items'));
  const choose = (entries: string[]): void =>
    validateResult({ usage, choice: { name: '', reason, missing: entries } }, 'choose');
  const entries = Array.from({ length: limit(missing, 'maxItems') }, () => entry);
  assert.doesNotThrow(() => choose(entries));
  assert.throws(() => choose([...entries, entry]));
  assert.throws(() => choose([`${entry}あ`]));
});

test('公開した版の見直しに渡す資料の項目と上限は、公開仕様と実装で一致する', () => {
  const review = request('input', 'properties', 'pull_review');
  const states: Record<PullReviewInput['ci'], true> = {
    none: true,
    pending: true,
    success: true,
    failure: true,
    unknown: true,
  };
  const sent: Required<PullReviewInput> = {
    head: 'c'.repeat(40),
    ci: 'failure',
    comments: ['在庫が負の値になります'],
  };
  const properties = at(review, 'properties');
  assert.deepEqual(names(properties), Object.keys(sent).sort());
  assert.deepEqual(sortedItems(at(review, 'required')), Object.keys(sent).sort());
  assert.equal(scalar(at(review, 'additionalProperties')), false);
  assert.equal(scalar(at(properties, 'head', '$ref')), '#/components/schemas/Sha');
  assert.deepEqual(sortedItems(at(properties, 'ci', 'enum')), Object.keys(states).sort());

  const send = (pull_review: object): void =>
    validateRequest({
      version,
      id: 'a'.repeat(32),
      stage: 'review',
      timeout_seconds: 60,
      files: {},
      context: { rules: [], skills: {} },
      agent: { provider: 'claude' },
      credential: { mode: 'api-key', value: 'synthetic' },
      input: {
        title: '在庫の表示',
        request: '',
        criteria: ['負数を表示しない'],
        lens: 'acceptance',
        patch: '+在庫\n',
        evidence: [{ command: ['test'], exit: 0, output: '', truncated: false, duration_ms: 0 }],
        pull_review,
      },
    });
  for (const ci of Object.keys(states)) assert.doesNotThrow(() => send({ ...sent, ci }), ci);
  assert.throws(() => send({ ...sent, approved: true }));

  // 公開仕様の文字数はコードポイントで数えるので、サロゲートペアで確かめる。
  const comments = at(properties, 'comments');
  const longest = '𠮷'.repeat(Number(scalar(at(comments, 'items', 'maxLength'))));
  const all = Array.from({ length: Number(scalar(at(comments, 'maxItems'))) }, () => longest);
  for (const accepted of [[], all]) assert.doesNotThrow(() => send({ ...sent, comments: accepted }));
  for (const refused of [[...all, '確認'], [`${longest}い`]]) {
    assert.throws(() => send({ ...sent, comments: refused }));
  }
  const pattern = new RegExp(String(scalar(at(comments, 'items', 'pattern'))), 'u');
  assert.match(longest, pattern);
  for (const blank of ['', ' \n\u3000']) {
    assert.doesNotMatch(blank, pattern);
    assert.throws(() => send({ ...sent, comments: [blank] }));
  }

  assert.ok(read('docs/manager.md').includes('| `request.input.pull_review` |'));
});

test('使用量の内訳の項目と上限は、公開仕様と実装で一致する', () => {
  assert.equal(scalar(request('usage_details', 'const')), true);
  const model = schema('ModelUsage', 'properties');
  assert.deepEqual(names(at(model, 'tokens', 'properties')), Object.values(TokenKind).sort());
  assert.equal(scalar(at(model, 'model', 'pattern')), reportedModel.source);
  const details = schema('UsageDetails', 'properties');
  assert.deepEqual(sortedItems(at(details, 'status', 'enum')), Object.values(UsageStatus).sort());
  assert.equal(scalar(at(details, 'models', 'maxItems')), maxReportedModels);

  // 公開仕様にある項目をすべて使った結果を、実装が受け付ける。
  const used: Required<ModelUsage> = {
    model: 'model-1',
    tokens: { input: 1, cache_read: 1, cache_write_short: 1, cache_write_long: 1, output: 1 },
    cache_write: 1,
    reasoning: 1,
    single_request: true,
  };
  const complete: Required<UsageDetails> = { status: 'reported', models: [used], reported_usd: 1 };
  const usage = { input_tokens: 1, output_tokens: 1, reported_usd: 1, details: complete };
  assert.deepEqual(names(model), Object.keys(used).sort());
  assert.deepEqual(names(details), Object.keys(complete).sort());
  assert.deepEqual(names(observed('result', 'properties', 'usage', 'properties')), Object.keys(usage).sort());
  const problem = { code: 'cli', message: '異常終了' };
  assert.doesNotThrow(() => validateResult({ problem, usage }, 'plan'));

  const guide = read('docs/manager.md');
  for (const name of ['request.usage_details', 'result.usage.details']) {
    assert.ok(guide.includes(`| \`${name}\` |`), name);
  }
});

for (const name of ['docs/manager.md', 'docs/runtime.md']) {
  test(`${name} のリンク先と、案内するコマンドがある`, () => {
    const text = read(name);
    const links = [...text.matchAll(/\]\((?!https?:)([^)#]+)/g)].map(([, link]) => link);
    assert.ok(links.length > 0);
    for (const link of links) assert.ok(existsSync(path.join(root, 'docs', link)), link);

    const makefile = read('Makefile');
    const targets = [...text.matchAll(/(?:^|`)make ([\w-]+)/gm)].map(([, target]) => target);
    assert.ok(targets.length > 0);
    for (const target of targets) assert.ok(makefile.includes(`\n${target}:`), `make ${target}`);

    const scripts = text.match(/\bscripts\/[\w./-]+\.(?:sh|ts)\b/g) ?? [];
    assert.ok(scripts.length > 0);
    for (const script of scripts) assert.ok(existsSync(path.join(root, script)), script);
  });
}

test('複数対象の取得契約が固定の版、個別の取得範囲と共通ホストを保つ', () => {
  assert.equal(scalar(schema('Source', 'properties', 'together', '$ref')), '#/components/schemas/Together');
  assert.deepEqual(sortedItems(schema('Together', 'required')), ['others', 'root']);
  assert.deepEqual(sortedItems(schema('Companion', 'required')), ['commit', 'folder', 'github']);
  assert.deepEqual(names(schema('Companion', 'properties')), ['commit', 'folder', 'github', 'paths']);
  const pattern = new RegExp(String(scalar(schema('Together', 'properties', 'root', 'pattern'))));
  const additional = new RegExp(String(scalar(schema('Companion', 'properties', 'folder', 'pattern'))));
  for (const name of ['client', 'API1', '../web', 'a'.repeat(64), '_invalid']) {
    assert.equal(pattern.test(name), namePattern.test(name));
    assert.equal(additional.test(name), namePattern.test(name));
  }
  const source = { files: null, github: 'example/api', commit: 'a'.repeat(40) };
  const part = { github: 'example/web', folder: 'web', commit: 'b'.repeat(40), paths: ['src'] };
  const combined = (change: object) => ({
    ...source,
    together: { root: 'api', others: [{ ...part, ...change }] },
  });
  assert.doesNotThrow(() => validateSource(combined({}), true));
  for (const change of [{ commit: 'main' }, { github: 'git.example.org/example/web' }, { folder: 'API' }])
    assert.throws(() => validateSource(combined(change), true));
});
