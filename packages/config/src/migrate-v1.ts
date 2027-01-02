import { namePattern } from '@sacty/contracts/config';
import { parseGitUrl } from './git-url.js';
import { parseYaml } from './load/yaml.js';
import { draftRegistration } from './project-export.js';

const legacy = new Set([
  'image',
  'providers',
  'default_agent',
  'step_agents',
  'guardian_agent',
  'audit_agent',
  'agent_fallback',
  'budget',
  'agents',
  'image_build',
  'images',
  'onepassword',
  'gateway',
  'update_check',
  'run_timeout',
  'web',
]);

/** Never serialize provider settings, secret references or unrelated YAML into the registry. */
export function configGeneration(source: string): 'v1' | 'v2' {
  const root = parseYaml(source);
  if (root.kind !== 'map') throw new Error();
  if (root.fields.size === 1 && root.fields.get('projects')?.kind === 'map') return 'v2';
  if ([...root.fields.keys()].some((key) => !legacy.has(key))) throw new Error();
  return 'v1';
}

export interface LegacyRow {
  id: string;
  definition: string;
}
export interface Mapping {
  name: string;
  url: string;
}

function registrationName(name: string, id: string, ids: Set<string>) {
  return namePattern.test(name) && !ids.has(name) ? name : id;
}

export function missingContexts(rows: LegacyRow[], overrides: ReadonlyMap<string, Mapping>) {
  const ids = new Set(rows.map((row) => row.id));
  return rows.flatMap(({ id, definition }) => {
    if (overrides.has(id) || !namePattern.test(id)) return [];
    let data: unknown;
    try {
      data = JSON.parse(definition);
    } catch {
      return [];
    }
    if (!data || typeof data !== 'object' || !('name' in data) || typeof data.name !== 'string') return [];
    const context = 'context' in data ? data.context : undefined;
    if (
      context !== undefined &&
      context !== null &&
      (typeof context !== 'object' || Object.keys(context).length > 0)
    )
      return [];
    return [
      {
        id,
        name: registrationName(data.name, id, ids),
        display: data.name,
        targets: 'targets' in data ? data.targets : [],
      },
    ];
  });
}

export function migrationPlan(rows: LegacyRow[], overrides: ReadonlyMap<string, Mapping>) {
  if (!rows.length) throw new Error('v1 のプロジェクトがありません。空の登録では置き換えません。');
  const ids = new Set(rows.map((row) => row.id));
  const summary: string[] = [];
  const names = new Set<string>(),
    sources = new Set<string>(),
    matched = new Set<string>();
  const lines = ['projects:'],
    problems: string[] = [];
  for (const row of rows) {
    if (typeof row.id !== 'string' || !namePattern.test(row.id))
      throw new Error('v1 のプロジェクト ID を確認してください。');
    const custom = overrides.get(row.id);
    if (custom) matched.add(row.id);
    let proposal: Mapping;
    try {
      const data: unknown = JSON.parse(row.definition);
      if (!data || typeof data !== 'object' || !('name' in data) || typeof data.name !== 'string')
        throw new Error();
      const context = 'context' in data ? data.context : undefined;
      const repo = context && typeof context === 'object' && 'repo' in context ? context.repo : undefined;
      if (
        context &&
        typeof context === 'object' &&
        (('ref' in context && context.ref) || ('path' in context && context.path && context.path !== '.'))
      ) {
        if (custom) {
          summary.push(
            row.id +
              ' の ref / path は登録ファイルには移りません。移行先の sacty.project.yaml で規約の取得元を確認してください。',
          );
        } else {
          problems.push(
            row.id + ' は ref または path を使用しています。規約の位置を移植した Git を指定してください。',
          );
          continue;
        }
      }
      if (!custom && typeof repo !== 'string') {
        problems.push(row.id + ' にコンテキストの Git がありません。');
        continue;
      }
      proposal = custom ?? {
        name: registrationName(data.name, row.id, ids),
        url: typeof repo === 'string' ? repo : '',
      };
    } catch {
      throw new Error('v1 のプロジェクト定義を読み取れません。');
    }
    try {
      const checked = draftRegistration(proposal.name, proposal.url);
      const key = parseGitUrl(checked.url).key;
      if (checked.name !== row.id && ids.has(checked.name)) {
        problems.push(row.id + ' の登録名は別のプロジェクトの旧 ID です。');
        continue;
      }
      if (names.has(checked.name) || sources.has(key)) {
        problems.push(row.id + ' の登録名または定義の Git が重複しています。');
        continue;
      }
      summary.push(row.id + ' → ' + checked.name + ' → ' + checked.url);
      names.add(checked.name);
      sources.add(key);
      lines.push('  ' + checked.line);
    } catch {
      problems.push(row.id + ' の登録名または Git URL を v2 で使用できません。');
    }
  }
  if (matched.size !== overrides.size) throw new Error('--map の ID が v1 のプロジェクトと一致しません。');
  if (problems.length)
    throw new Error(
      [...summary, ...problems].join('\n') + '\n--map ID 登録名 定義のGitURL で指定してください。',
    );
  const yaml = lines.join('\n') + '\n';
  if (Buffer.byteLength(yaml) > 512 * 1024) throw new Error('登録ファイルの上限を超えます。');
  return { yaml, summary };
}
