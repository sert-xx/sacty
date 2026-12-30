import { posix } from 'node:path';

import { safeSource } from '@sacty/system/worktree/paths';

import { readsCliFile } from '../cli-rules.js';
import { featureFiles } from './features.js';
import { manifestFile } from './manifest.js';

export const rulesFile = 'rules.md';
export const skillFile = 'SKILL.md';

const folders: ReadonlySet<string> = new Set(['agents', 'rules', 'skills']);
const settings: ReadonlySet<string> = new Set([manifestFile, ...featureFiles.map(({ path }) => path)]);
const rulePattern = /^rules\/[^/]+\.md$/;
/** Such as ".gitkeep" in an empty folder. */
const hiddenPattern = /\/\./;

export interface SkillFolder {
  /** Its own name. The groups around it are not part of it. */
  name: string;
  /** Relative to the layer, such as "skills/group/name". */
  path: string;
  /** Everything below it, relative to it. */
  files: string[];
}

/** Where the guidance of one layer is, judged by its paths alone. */
export interface Layout {
  /** In the order in which they apply. */
  rules: string[];
  /** Rules without an effect, because a single file takes precedence. */
  shadowedRules: string[];
  /** Other files next to the rules. */
  strayRules: string[];
  /** By name. */
  skills: SkillFolder[];
  /** Further folders with the same name. */
  duplicates: { name: string; path: string; first: string }[];
  /** Folders with a name that the format does not search, and a skill outside of any folder. */
  misplacedSkills: string[];
  /** Folders whose SKILL.md is written in another case, which some disks treat as the same name. */
  misnamedSkills: string[];
  /** The outermost folders with files, but without a skill in or around them. */
  plainFolders: string[];
}

/** Whether a file, a folder or a submodule at this path can matter. */
export function usesPath(path: string): boolean {
  const [first, ...rest] = path.split('/');
  // The marker of a submodule only describes the checkout.
  if (rest.includes('.git')) return false;
  return folders.has(first) || path === rulesFile || settings.has(path);
}

/** Selects the files with content that is needed. No other file may be opened. */
export function filesToOpen(paths: Iterable<string>): Set<string> {
  const used = [...paths].filter(usesPath);
  const { rules, skills } = layoutOf(used);
  return new Set([
    ...used.filter((path) => settings.has(path) || readsCliFile(path)),
    ...rules,
    ...skills.flatMap((folder) => splitFiles(folder).delivered.map((file) => `${folder.path}/${file}`)),
  ]);
}

/** Skills lose their groups, so that a reference such as "../name/SKILL.md" works. */
export function packPath(skill: string, file: string): string {
  return `skills/${skill}/${file}`;
}

/** Separates files with names that no worker may receive, such as those of keys. */
export function splitFiles({ name, files }: SkillFolder): { delivered: string[]; withheld: string[] } {
  const accepted = (file: string): boolean => safeSource(packPath(name, file));
  return { delivered: files.filter(accepted), withheld: files.filter((file) => !accepted(file)) };
}

export function layoutOf(paths: Iterable<string>): Layout {
  const used = [...paths].filter(usesPath);
  const single = used.includes(rulesFile);
  const several = used.filter((path) => rulePattern.test(path)).sort();
  const stray = used.filter(
    (path) => path.startsWith('rules/') && !rulePattern.test(path) && !posix.basename(path).startsWith('.'),
  );
  return {
    rules: single ? [rulesFile] : several,
    shadowedRules: single ? several : [],
    strayRules: single ? [] : stray,
    ...findSkills(used.filter((path) => path.startsWith('skills/'))),
  };
}

/** Whether the file is meant to define a skill, whatever the case of its name. */
export function marksSkill(path: string): boolean {
  return posix.basename(path).toLowerCase() === skillFile.toLowerCase();
}

type FoundSkills = Omit<Layout, 'rules' | 'shadowedRules' | 'strayRules'>;

function findSkills(paths: readonly string[]): FoundSkills {
  const suffix = `/${skillFile}`;
  const marks = paths.filter((path) => path.endsWith(suffix));
  const roots = new Set(marks.map((path) => path.slice(0, -suffix.length)));
  const marked = new Set(paths.filter(marksSkill).map((path) => posix.dirname(path)));
  const groups = new Set([...marked].flatMap(withParents));
  const found = new Map<string, string[]>();
  const misplaced = new Set<string>();
  const misnamed = new Set<string>();
  const plain = new Set<string>();
  for (const path of paths) {
    const { folder, matches } = search(path, (place) => roots.has(place));
    if (matches) {
      const files = found.get(folder) ?? [];
      files.push(path.slice(folder.length + 1));
      found.set(folder, files);
      continue;
    }
    // Each file has at most one reason, and each reason names the outermost folder once.
    const other = search(path, (place) => marked.has(place));
    const outside = search(path, (place) => !groups.has(place));
    if (other.matches) misnamed.add(other.folder);
    else if (marksSkill(path)) misplaced.add(folder);
    else if (outside.matches && !hiddenPattern.test(path)) plain.add(outside.folder);
  }

  const skills = new Map<string, SkillFolder>();
  const duplicates: Layout['duplicates'] = [];
  for (const path of [...found.keys()].sort(byFolder)) {
    const name = posix.basename(path);
    const first = skills.get(name);
    if (first === undefined) skills.set(name, { name, path, files: found.get(path) ?? [] });
    else duplicates.push({ name, path, first: first.path });
  }
  return {
    skills: [...skills.values()].sort((a, b) => (a.name < b.name ? -1 : 1)),
    duplicates,
    misplacedSkills: [...misplaced],
    misnamedSkills: [...misnamed],
    plainFolders: [...plain],
  };
}

/**
 * Finds the outermost matching folder around a path. Whatever is below a skill
 * belongs to it, even another SKILL.md. Otherwise, returns the place where the
 * search ends.
 */
function search(path: string, accepts: (folder: string) => boolean): { folder: string; matches: boolean } {
  let end = path.indexOf('/');
  while ((end = path.indexOf('/', end + 1)) > 0) {
    const folder = path.slice(0, end);
    if (!/^[\w.-]+$/.test(posix.basename(folder))) return { folder, matches: false };
    if (accepts(folder)) return { folder, matches: true };
  }
  return { folder: path, matches: false };
}

/** "a/b" leads to "a" and "a/b". */
function withParents(folder: string): string[] {
  const parts = folder.split('/');
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

/** The order of a walk through the folders: "a/x" comes before "a-b/x". */
function byFolder(a: string, b: string): number {
  const key = (path: string): string => path.replaceAll('/', '\0');
  return key(a) < key(b) ? -1 : 1;
}
