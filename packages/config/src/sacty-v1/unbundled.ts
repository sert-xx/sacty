import type { ContextWarning } from '@sacty/contracts/task';

/** Skills that guidance in this format can expect, but that are not bundled. */
const skills = [
  'classify-provenance',
  'docker-services',
  'drawio',
  'ears-requirements',
  'git',
  'memory',
  'plan-steps',
  'review-dispatch',
  'review-execution',
] as const;

/** Also ordinary words, so that only a clear mention of the skill counts. */
const ordinary: ReadonlySet<string> = new Set(['drawio', 'git', 'memory']);

export interface Passage {
  source: string;
  text: string;
}

/** Points out references that lead nowhere, once for each missing skill. */
export function findUnbundled(
  passages: readonly Passage[],
  available: ReadonlySet<string>,
  bundledWriting: boolean,
): ContextWarning[] {
  const warnings: ContextWarning[] = [];
  const report = (pattern: RegExp, message: string): void => {
    const found = passages.find(({ text }) => pattern.test(text));
    if (found !== undefined) warnings.push({ source: found.source, message });
  };
  for (const name of skills) {
    if (available.has(name)) continue;
    const message = `スキル ${name} は同梱していません。必要なら、規約の skills/${name}/ に置いてください`;
    report(mention(name), message);
  }
  if (bundledWriting) {
    const message =
      '同梱の writing は SKILL.md だけです。writing/references/ の資料が必要なら、規約の skills/writing/ に一式を置いてください';
    report(/\bwriting\/references\//, message);
  }
  return warnings;
}

function mention(name: string): RegExp {
  const start = '(?<![\\w.-])';
  const end = '(?![\\w-]|\\.\\w)';
  const forms = [
    `(?:skills|\\.\\.)/${name}${end}`,
    `${start}${name}[\`"'」』]?\\s*(?:スキル|skill\\b)`,
    `(?:スキル|\\bskill)\\s*[\`"'「『]?${name}${end}`,
  ];
  if (!ordinary.has(name)) forms.push(`${start}${name}${end}`);
  return new RegExp(forms.join('|'), 'i');
}
