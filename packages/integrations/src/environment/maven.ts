export interface PomFacts {
  /** The Java release that the code is compiled for. Any later JDK can do that. */
  release?: string;
  /**
   * The JDKs that may run the build, whatever it compiles for. There is one entry
   * for each rule, without a value if nobody can tell what it allows or whether it
   * applies.
   */
  allowed: (string | undefined)[];
}

const releasePattern =
  /<(?:java\.version|maven\.compiler\.(?:release|source)|release)>\s{0,20}([\d.]{1,20})\s{0,20}</;
const numberPattern = /^\d{1,6}(?:\.\d{1,6}){0,2}$/;
const warningPattern = /<level>\s{0,20}WARN\s{0,20}</;
/** Settings of a plugin that can keep its rules from having an effect. */
const switchPattern =
  /<skip>(?!\s{0,20}false\s{0,20}<)|<fail>(?!\s{0,20}true\s{0,20}<)|<phase>\s{0,20}none\s{0,20}</;
const skipPattern = /<enforcer\.skip>(?!\s{0,20}false\s{0,20}<)/;
const maxProperty = 60;

/**
 * Reads what a Maven definition says about Java, without a full XML parser. A
 * rule in an unusual place or form is reported as not understood.
 */
export function readPom(text: string): PomFacts {
  const pom = without(text, '<!--', '-->');
  const release = releasePattern.exec(pom)?.[1];

  // Whether a profile is active depends on the machine and the command.
  const always = without(pom, '<profiles>', '</profiles>');
  const direct = without(always, '<pluginManagement>', '</pluginManagement>');
  // What is only managed has an effect once the plugin is used.
  const managed = rulesIn(direct).length === 0 && direct.includes('>maven-enforcer-plugin<');
  const plugins = skipPattern.test(pom) ? [] : (managed ? always : direct).split('<plugin>');
  const active = plugins.filter((plugin) => !switchPattern.test(plugin)).flatMap(rulesIn);
  const allowed = active.map((rule) => allowedVersions(rule, pom));
  return {
    ...(release !== undefined && { release }),
    allowed: rulesIn(pom).length > active.length ? [...allowed, undefined] : allowed,
  };
}

/** The rules that stop a build. One that only warns allows every version. */
function rulesIn(text: string): string[] {
  const [, ...parts] = text.split('<requireJavaVersion');
  return parts
    .map((part) => part.split('</requireJavaVersion>', 1)[0])
    .filter((rule) => !warningPattern.test(rule));
}

/** The range of a rule as comparisons, or undefined if any part of it is not understood. */
function allowedVersions(rule: string, pom: string): string | undefined {
  const [, written = ''] = /<version>([^<]{1,100})</.exec(rule) ?? [];
  const range = written.replace(/\$\{([\w.-]{1,60})\}/g, (text, name: string) => property(name, pom) ?? text);
  const sets = range
    .replace(/\s/g, '')
    .split(/(?<=[\])]),/)
    .map(comparisons);
  return sets.includes(undefined) ? undefined : sets.join(' || ');
}

/** The value of a property, unless the file has several and only Maven can tell which one applies. */
function property(name: string, pom: string): string | undefined {
  const [, ...parts] = pom.split(`<${name}>`);
  const values = new Set(parts.map((part) => part.split('<', 1)[0].trim()));
  const [value = ''] = values;
  return values.size === 1 && value.length <= maxProperty ? value : undefined;
}

/**
 * One set of versions such as "[21,22)". In contrast to a comparison such as
 * "<=21", a bound here is a single version: "(,21]" does not include 21.0.1.
 */
function comparisons(set: string): string | undefined {
  // Without brackets, this rule accepts every later version too.
  if (numberPattern.test(set)) return `>=${modern(set)}`;
  const [, exact] = /^\[([\d.]+)\]$/.exec(set) ?? [];
  if (exact !== undefined) return numberPattern.test(exact) ? `=${complete(exact)}` : undefined;

  const [, open, from = '', to = '', close] = /^([[(])([\d.]*),([\d.]*)([\])])$/.exec(set) ?? [];
  const bounds = [from, to].filter((bound) => bound !== '');
  if (bounds.length === 0 || !bounds.every((bound) => numberPattern.test(bound))) return undefined;
  const lower = open === '[' ? `>=${modern(from)}` : `>${complete(from)}`;
  const upper = close === ')' ? `<${modern(to)}` : `<=${complete(to)}`;
  return [from === '' ? '' : lower, to === '' ? '' : upper].filter((text) => text !== '').join(' ');
}

/** Java 8 and earlier are also written as 1.8. */
function modern(version: string): string {
  return version.replace(/^1\.(?=\d)/, '');
}

/** All three numbers, because fewer of them stand for a whole line of releases elsewhere. */
function complete(version: string): string {
  return [...modern(version).split('.'), '0', '0'].slice(0, 3).join('.');
}

/** Removes every section from its start to its end. One that does not end takes the rest with it. */
function without(text: string, start: string, end: string): string {
  const [head, ...parts] = text.split(start);
  const rest = parts.map((part) => {
    const at = part.indexOf(end);
    return at < 0 ? '' : part.slice(at + end.length);
  });
  return [head, ...rest].join('');
}
