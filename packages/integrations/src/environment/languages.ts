import { posix } from 'node:path';

const languages: ReadonlyMap<string, string> = new Map([
  ['.ts', 'TypeScript'],
  ['.tsx', 'TypeScript'],
  ['.js', 'JavaScript'],
  ['.jsx', 'JavaScript'],
  ['.mjs', 'JavaScript'],
  ['.cjs', 'JavaScript'],
  ['.go', 'Go'],
  ['.rs', 'Rust'],
  ['.py', 'Python'],
  ['.rb', 'Ruby'],
  ['.java', 'Java'],
  ['.kt', 'Kotlin'],
  ['.cs', 'C#'],
  ['.php', 'PHP'],
  ['.swift', 'Swift'],
  ['.c', 'C'],
  ['.cpp', 'C++'],
]);

/** Languages without an entry do not tell which tool a project uses for them. */
const tools: ReadonlyMap<string, string> = new Map([
  ['TypeScript', 'node'],
  ['JavaScript', 'node'],
  ['Go', 'go'],
  ['Rust', 'rust'],
  ['Python', 'python'],
  ['Ruby', 'ruby'],
  ['Java', 'java'],
  ['Kotlin', 'java'],
  ['C#', 'dotnet'],
  ['PHP', 'php'],
  ['Swift', 'swift'],
]);

export function languageOf(name: string): string | undefined {
  return languages.get(posix.extname(name));
}

/**
 * The tool that a source file needs. The settings of a tool do not count: they
 * are often written in JavaScript in a project that is not.
 */
export function sourceTool(name: string): string | undefined {
  const base = posix.basename(name);
  if (base.startsWith('.') || base.includes('.config.')) return undefined;
  return tools.get(languageOf(name) ?? '');
}
