import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import * as ts from 'typescript/ast';
import { API } from 'typescript/sync';

interface Manifest {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface Import {
  /** root からの位置。 */
  file: string;
  specifier: string;
  /** 配布物に入る src からの参照。 */
  shipped: boolean;
}

interface Workspace {
  /** apps/cli のような、root からの位置。 */
  id: string;
  manifest: Manifest;
  imports: Import[];
}

// 内側の層が依存してよい領域。外側の層は、package.json の宣言と循環の有無だけで守る。
const inner = new Map<string, readonly string[]>([
  ['@sacty/contracts', []],
  ['@sacty/domain', ['@sacty/contracts']],
  ['@sacty/application', ['@sacty/contracts', '@sacty/domain']],
]);

/** 領域の境界に反する参照と宣言を、利用者が直せる文で返す。 */
export async function findViolations(root: string): Promise<string[]> {
  const workspaces = await readWorkspaces(root);
  const tools = Object.keys((await readManifest(root)).devDependencies ?? {});
  const ids = new Map(workspaces.map(({ id, manifest }) => [manifest.name, id]));
  return [
    ...workspaces.flatMap((workspace) => checkImports(workspace, tools)),
    ...workspaces.flatMap((workspace) => checkDependencies(workspace, ids)),
    ...findCycles(workspaces),
  ];
}

async function readManifest(directory: string): Promise<Manifest> {
  return JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8')) as Manifest;
}

async function readWorkspaces(root: string): Promise<Workspace[]> {
  using api = new API();
  const workspaces: Workspace[] = [];
  for (const group of ['apps', 'packages']) {
    if (!existsSync(path.join(root, group))) continue;
    for (const name of (await readdir(path.join(root, group))).sort()) {
      const id = path.join(group, name);
      if (!existsSync(path.join(root, id, 'package.json'))) continue;
      const manifest = await readManifest(path.join(root, id));
      workspaces.push({ id, manifest, imports: await readImports(api, root, id) });
    }
  }
  return workspaces;
}

async function readImports(api: API, root: string, id: string): Promise<Import[]> {
  const imports: Import[] = [];
  for (const section of ['src', 'tests', 'scripts']) {
    const directory = path.join(root, id, section);
    if (!existsSync(directory)) continue;
    for (const name of (await readdir(directory, { recursive: true })).sort()) {
      if (!/\.tsx?$/.test(name)) continue;
      const file = path.join(id, section, name);
      using parsed = api.createSourceFile(file, await readFile(path.join(root, file), 'utf8'));
      for (const entry of parsed.sourceFile.imports) {
        if (ts.isStringLiteralLikeNode(entry))
          imports.push({ file, specifier: entry.text, shipped: section === 'src' });
      }
    }
  }
  return imports;
}

/** 試験だけが使う依存も含む。依存の向きは、どちらにも同じく求める。 */
function declared({ dependencies, devDependencies }: Manifest): string[] {
  return Object.keys({ ...dependencies, ...devDependencies });
}

function checkImports({ id, manifest, imports }: Workspace, tools: readonly string[]): string[] {
  const shipped = new Set(Object.keys(manifest.dependencies ?? {}));
  const available = new Set([...declared(manifest), ...tools]);
  const used = new Set<string>();
  const found: string[] = [];
  for (const item of imports) {
    if (item.specifier.startsWith('.')) {
      const target = path.join(path.dirname(item.file), item.specifier);
      // One metadata import for the release number. This does not allow importing root code.
      if (item.file === path.join('apps', 'cli', 'src', 'usage.ts') && target === 'package.json') continue;
      if (!target.startsWith(id + path.sep)) {
        found.push(`${item.file}: ${item.specifier} は、ほかの領域を相対パスで参照しています`);
      }
      continue;
    }
    // @/ は apps/web の内部だけで通じる別名。
    if (isBuiltin(item.specifier) || item.specifier.startsWith('@/')) continue;
    const name = packageName(item.specifier);
    if (name === manifest.name) continue;
    if (item.shipped) used.add(name);
    if (!(item.shipped ? shipped : available).has(name)) {
      found.push(`${item.file}: ${name} が ${id}/package.json の依存に宣言されていません`);
    }
  }
  // apps/web には、枠組みだけが読み込み src に現れない依存がある。
  if (id !== path.join('apps', 'web')) {
    for (const name of shipped) {
      if (!used.has(name)) found.push(`${id}/package.json: ${name} は src で使われていません`);
    }
  }
  return found;
}

function packageName(specifier: string): string {
  return specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');
}

function checkDependencies({ id, manifest }: Workspace, ids: ReadonlyMap<string, string>): string[] {
  const allowed = inner.get(manifest.name);
  const found: string[] = [];
  for (const name of declared(manifest)) {
    const target = ids.get(name);
    if (target === undefined) continue;
    if (target.startsWith('apps' + path.sep)) {
      found.push(`${id}/package.json: app の ${name} には依存できません`);
    } else if (allowed !== undefined && !allowed.includes(name)) {
      found.push(`${id}/package.json: 内側の層から ${name} には依存できません`);
    }
  }
  return found;
}

function findCycles(workspaces: readonly Workspace[]): string[] {
  const edges = new Map(workspaces.map(({ manifest }) => [manifest.name, declared(manifest)]));
  const done = new Set<string>();
  const found: string[] = [];
  const visit = (name: string, trail: readonly string[]): void => {
    const start = trail.indexOf(name);
    if (start !== -1) {
      found.push(`依存が循環しています: ${[...trail.slice(start), name].join(' → ')}`);
      return;
    }
    if (done.has(name)) return;
    for (const next of edges.get(name) ?? []) visit(next, [...trail, name]);
    done.add(name);
  };
  for (const name of edges.keys()) visit(name, []);
  return found;
}
