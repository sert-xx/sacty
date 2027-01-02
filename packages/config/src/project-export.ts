import { namePattern } from '@sacty/contracts/config';
import { parseJson } from '@sacty/contracts/json';
import { ContextFormat } from '@sacty/contracts/project';
import type { ContextLocation } from '@sacty/contracts/project';
import { short } from '@sacty/domain/policy';
import { isObject } from '@sacty/domain/policy/shape';
import { safePath } from '@sacty/system/worktree';
import { stringify } from 'yaml';

import { readDefinition } from './definition.js';
import { parseGitUrl } from './git-url.js';
import type { GitUrl } from './git-url.js';
import { checkRevision } from './load/location.js';

/** What a person has to decide, because v2 would otherwise use more or less than v1 did. */
export interface OpenItem {
  code: 'name' | 'context' | 'target' | 'organization' | 'environment';
  /** Contains neither a value that failed a check nor a path on the host. */
  message: string;
  /** There is no project file until this has been decided. */
  blocks?: true;
}

export interface ExportDraft {
  /** The texts of the definition files. Without the project file, v2 uses none of the targets. */
  files: { project?: string; repositories: string };
  open: OpenItem[];
  notes: string[];
  /** Only counts, because the content is of no use here and can be confidential. */
  omitted: { tickets: number; composes: number; deployment_watch: boolean };
  /** The URLs in both files, which the operator has to permit. Parents of the guidance are not known here. */
  repositories: string[];
}

export interface RegistrationDraft {
  name: string;
  url: string;
  /** One line of YAML for the `projects` of the registration file. */
  line: string;
}

interface Target {
  /** Stands for the URL in a message, because that may have failed the check. */
  place: string;
  scope: 'org' | 'repo';
  /** For an organization, the URL of an imaginary repository in it. Undefined if v2 cannot use it. */
  url: GitUrl | undefined;
  owner: string;
  name: string;
  /** Whether v1 fixed the image. Its name says nothing about an environment of v2. */
  image: boolean;
}

type Repository = Target & { url: GitUrl };

type Guidance = { location: ContextLocation; note: string } | { location?: never; problem: string };

const exportVersion = 5;
/** The same limit in both versions. */
const maxName = 80;

// The only forms that v1 saves for a target. Its reader repairs others, which is not repeated here.
const orgPattern = /^https:\/\/[^/]+\/([a-z0-9][\w.-]*)$/i;
const repoPattern = /^https:\/\/[^/]+\/([a-z0-9][\w.-]*)\/([\w.-]+)$/i;
const localPattern = /^(?:[~./]|file:)/i;

const again = 'v1.31.0 の画面でエクスポートし直したファイルを、そのまま渡してください';

/**
 * Only a note, because nobody has to decide anything if the operator always runs
 * a check, and the settings of the operator are not read here.
 */
const checksNote =
  '案に検証（checks）は入れていません。エクスポートに指定がないためです。コードを変える依頼には 1 件以上必要なので、PR にする前に、運用設定の environments を運用者に確かめてください。必ず実行する検証（checks）が登録された作業環境を使うなら、書かなくても依頼できます。選べる検証（selectable_checks）だけなら、対象のテストに合うものを選び、repositories.yaml のそれぞれの対象の checks に書いてください。environments を省いた標準の構成でも、選ぶまで開発は依頼できません。選び方は docs/convert-v1.md にあります';

/**
 * Drafts the definition of a project from the text that v1 exports. It has no
 * side effects. Anything that is not such an export is refused as a whole, and
 * neither an error nor the draft repeats a value that was not checked.
 */
export function draftFromExport(text: string): ExportDraft {
  const { name, context, targets, omitted } = readExport(text);
  return draftProject(name, context, targets, omitted);
}

/** Project rows also contain credentials and settings that must never enter a draft. */
export function draftNewContext(name: string, targets: unknown): ExportDraft {
  return draftProject(name, undefined, readTargets(listOf(targets, '対象（targets）')), {
    tickets: 0,
    composes: 0,
    deployment_watch: false,
  });
}

function draftProject(
  name: string,
  context: unknown,
  targets: Target[],
  omitted: ExportDraft['omitted'],
): ExportDraft {
  const open: OpenItem[] = [];
  const named = short(name, maxName);
  if (!named) {
    open.push({
      code: 'name',
      message: `プロジェクト名を v2 で使えません。改行や制御文字のない${maxName}文字以内の表示名を決め、v1.31.0 の画面で直してからエクスポートし直してください`,
      blocks: true,
    });
  }
  const guidance = placeGuidance(context);
  if (guidance.location === undefined) {
    open.push({ code: 'context', message: guidance.problem, blocks: true });
  }
  const { entries, notes, open: undecided } = placeTargets(targets);

  const files: ExportDraft['files'] = {
    ...(named && guidance.location !== undefined && { project: projectText(name, guidance.location) }),
    repositories: yaml({
      repositories: new Map(entries.map(([key, { url }]) => [key, { repository: url.url }])),
    }),
  };
  confirm(files);
  const repo = guidance.location?.repo;
  return {
    files,
    open: [...open, ...undecided],
    notes: [
      // First, because a draft without open decisions looks ready for development.
      ...(targets.length === 0 ? [] : [checksNote]),
      ...(guidance.location === undefined ? [] : [guidance.note]),
      ...notes,
    ],
    omitted,
    repositories: distinct([...(repo === undefined ? [] : [repo]), ...entries.map(([, { url }]) => url.url)]),
  };
}

/** Neither opens the registration file nor tells whether the name is already taken there. */
export function draftRegistration(name: string, url: string): RegistrationDraft {
  if (!namePattern.test(name)) {
    throw new Error('登録名は英数字で始め、英数字と . _ - だけを63文字以内で使ってください');
  }
  const { url: checked } = parseGitUrl(url);
  return { name, url: checked, line: yaml({ [name]: checked }).trimEnd() };
}

function readExport(text: string) {
  const file = parseJson(text);
  if (!isObject(file) || file.sacty !== 'project') {
    throw new Error(`v1.31.0 でエクスポートしたプロジェクトではありません。${again}`);
  }
  // Before the fields, because other versions have different ones.
  if (file.version !== exportVersion) {
    throw new Error(`使えるのは版 ${exportVersion} のファイルだけです。${again}`);
  }
  const { project } = fieldsOf(file, 'ファイル', ['sacty', 'version', 'project']);
  const place = 'プロジェクトの定義（project）';
  const written = fieldsOf(project, place, [
    'name',
    'targets',
    'context',
    'tickets',
    'sharedComposes',
    'deploymentWatch',
  ]);
  return {
    name: textOf(written.name, 'プロジェクト名（name）'),
    context: written.context,
    targets: readTargets(listOf(written.targets, '対象（targets）')),
    omitted: {
      tickets: listOf(written.tickets, 'チケットの取り込み先（tickets）').length,
      composes: listOf(written.sharedComposes, '共用の Compose（sharedComposes）').length,
      deployment_watch: Object.hasOwn(written, 'deploymentWatch'),
    },
  };
}

function readTargets(items: readonly unknown[]): Target[] {
  const seen = new Set<string>();
  return items.map((item, index) => {
    const place = `${index + 1} 件目の対象`;
    const target = readTarget(item, place);
    if (target.url !== undefined) {
      const key = `${target.scope} ${target.url.key.toLowerCase()}`;
      // v1 cannot save this, so somebody has edited the file.
      if (seen.has(key)) throw new Error(`${place}は、前の対象と同じです。${again}`);
      seen.add(key);
    }
    return target;
  });
}

function readTarget(item: unknown, place: string): Target {
  const { scope, target, image } = fieldsOf(item, place, ['scope', 'target', 'image']);
  if (scope !== 'org' && scope !== 'repo') throw unreadable(place);
  const text = textOf(target, place);
  if (image !== undefined) textOf(image, `${place}のイメージ`);
  const match = (scope === 'org' ? orgPattern : repoPattern).exec(text);
  const [, owner = '', name = ''] = match ?? [];
  return {
    place,
    scope,
    url: match === null ? undefined : usableUrl(scope === 'org' ? `${text}/x` : text),
    owner,
    name: name.replace(/\.git$/, ''),
    image: image !== undefined,
  };
}

function usableUrl(text: string): GitUrl | undefined {
  try {
    return parseGitUrl(text);
  } catch {
    return undefined;
  }
}

function placeGuidance(context: unknown): Guidance {
  const format = ContextFormat.sactyV1;
  if (context === undefined) {
    return {
      location: { format, path: '.' },
      note: 'v1.31.0 では規約を指定していません。登録する Git の直下に規約があれば、v2 はそれを使います。使わないなら、規約のない Git を登録してください',
    };
  }
  const place = '規約の場所（context）';
  const written = fieldsOf(context, place, ['repo', 'ref', 'path']);
  const repo = textOf(written.repo, place);
  const ref = written.ref === undefined ? undefined : textOf(written.ref, place);
  const path = written.path === undefined ? '.' : textOf(written.path, place);
  if (localPattern.test(repo)) {
    return {
      problem:
        '規約が手元のフォルダーにあります。規約を Git に置いて context.repo に URL を書くか、運用者が運用設定の git_access.guidance で場所を指定するかを決めてください。決めずに登録すると、組織の規約と禁止が効かないことがあります',
    };
  }
  try {
    const { url } = parseGitUrl(repo);
    if (ref !== undefined) checkRevision(ref, 'context.ref', 'ブランチ名またはタグ名');
    if (path !== '.' && !safePath(path)) throw new Error('context.path を v2 で使える相対パスに変えてください');
    return {
      // The URL stays even if the same repository is registered, because the
      // guidance could be on another branch than the default one.
      location: { format, repo: url, ...(ref !== undefined && { ref }), path },
      note: '規約の親やサブモジュールが別の Git にあれば、その URL の許可も必要です。足りないものは projects 名前 で分かります',
    };
  } catch (error) {
    // These rules never repeat what they refuse.
    const reason = error instanceof Error ? error.message : '場所を確認してください';
    return { problem: `規約の場所を v2 で使えません。${reason}` };
  }
}

function placeTargets(targets: readonly Target[]) {
  const open: OpenItem[] = [];
  const notes: string[] = [];
  const usable = targets.filter((target): target is Repository => {
    return target.scope === 'repo' && target.url !== undefined;
  });
  const names = nameTargets(usable);
  const entries: [string, Repository][] = [];
  for (const [index, target] of usable.entries()) {
    const name = names[index];
    if (name !== undefined) entries.push([name, target]);
    else {
      const message = `${target.url.url} は、ほかの対象と区別できる名前を付けられないため、案に入れていません。名前を決めて repositories.yaml に加えてください`;
      open.push({ code: 'target', message: message + environmentToo(target, targets) });
    }
  }
  for (const target of targets) {
    if (target.scope === 'org') {
      const shown = target.url === undefined ? `${target.place}（Org）` : target.url.url.replace(/\/x$/, '');
      const message = `${shown} の下のリポジトリは、案に入れていません。依頼に使うものを 1 件ずつ repositories.yaml に加えてください。v2 の作業対象に Org 全体は指定できません`;
      open.push({ code: 'organization', message: message + environmentToo(target, targets) });
    } else if (target.url === undefined) {
      const message = `${target.place}の URL を v2 で使えないため、案に入れていません。v1.31.0 の画面で確かめ、必要なら、認証情報を含まない URL を repositories.yaml に加えてください`;
      open.push({ code: 'target', message: message + environmentToo(target, targets) });
    }
  }

  const fixed = entries.filter(([, target]) => imageFixed(target, targets)).map(([name]) => name);
  if (fixed.length > 0) {
    open.push({
      code: 'environment',
      message: `${fixed.join('、')} は、v1.31.0 で使うイメージを指定していました。対応する作業環境を決め、repositories.yaml のそれぞれの対象に environments を書いてください。書かなければ、運用者が登録した作業環境のうち、検証の条件に合うものがすべて候補になります`,
    });
  }
  if (entries.length > 0) {
    notes.push(
      '作業対象の名前は、リポジトリの名前から付けました。依頼で指定する名前なので、必要なら変えてください',
    );
  }
  const elsewhere = entries.filter(([, { url }]) => url.github === undefined).map(([name]) => name);
  if (elsewhere.length > 0) {
    notes.push(
      `${elsewhere.join('、')} は github.com の外にあります。GitHub Enterprise Server は運用者が git_access.github_hosts でホストを登録します。それ以外は手元の複製を git_access.checkouts に割り当て、パッチで受け取ります`,
    );
  }
  return { entries, notes, open };
}

/** The name of the repository, or together with its owner. Undefined if that is not a clear name either. */
function nameTargets(targets: readonly Repository[]): (string | undefined)[] {
  const once = (names: readonly string[], name: string) => names.indexOf(name) === names.lastIndexOf(name);
  const plain = targets.map(({ name }) => name);
  const names = targets.map(({ owner, name }) => {
    return namePattern.test(name) && once(plain, name) ? name : `${owner}-${name}`;
  });
  return names.map((name) => (namePattern.test(name) && once(names, name) ? name : undefined));
}

/** In v1, the image of an organization also applies to a repository that names none. */
function imageFixed(target: Target, targets: readonly Target[]): boolean {
  if (target.image) return true;
  const owner = ownerKey(target);
  return (
    owner !== undefined &&
    targets.some((other) => other.scope === 'org' && other.image && ownerKey(other) === owner)
  );
}

function ownerKey({ url }: Target): string | undefined {
  return url?.key.slice(0, url.key.lastIndexOf('/')).toLowerCase();
}

function environmentToo(target: Target, targets: readonly Target[]): string {
  if (!imageFixed(target, targets)) return '';
  return '。v1.31.0 ではイメージも指定していたので、加えるときに作業環境（environments）も決めてください';
}

function projectText(name: string, context: ContextLocation): string {
  return yaml({ version: 1, name, context });
}

function yaml(value: unknown): string {
  return stringify(value, { lineWidth: 0 });
}

/** The reader for requests has the last word on what a definition may contain. */
function confirm({ project, repositories }: ExportDraft['files']): void {
  const encoder = new TextEncoder();
  const placeholder = projectText('draft', { format: ContextFormat.sactyV1, path: '.' });
  const { definition } = readDefinition('draft', {
    project: encoder.encode(project ?? placeholder),
    repositories: encoder.encode(repositories),
  });
  if (definition === undefined || definition.faults !== undefined) {
    throw new Error('設定案が v2 の定義の検査を通りませんでした。案は使わず、定義を手で書いてください');
  }
}

/** Two URLs can name one repository, which needs only one permission. */
function distinct(urls: readonly string[]): string[] {
  return [...new Map(urls.map((url) => [parseGitUrl(url).key, url])).values()];
}

/** A field name can hold a pasted secret as well, so only the place is told. */
function fieldsOf(value: unknown, place: string, names: readonly string[]): Record<string, unknown> {
  if (!isObject(value)) throw unreadable(place);
  if (!Object.keys(value).every((name) => names.includes(name))) {
    throw new Error(`${place}に、v1.31.0 がエクスポートしない項目があります。名前と値は表示しません。${again}`);
  }
  return value;
}

function textOf(value: unknown, place: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw unreadable(place);
  return value;
}

function listOf(value: unknown, place: string): readonly unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw unreadable(place);
  return value;
}

function unreadable(place: string): Error {
  return new Error(`${place}を読み取れません。${again}`);
}
