import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Environment } from '@sacty/contracts/config';
import { decideEnvironment, type EnvironmentDecision } from '@sacty/domain/project';
import { versionFits } from '@sacty/domain/project/versions';

import type { SurveyedProject } from '../../src/environment.js';
import { readPom } from '../../src/environment/maven.js';
import { commitFiles } from './support.js';

const pom = (...parts: string[]): string => `<project>\n${parts.join('\n')}\n</project>\n`;
const compiled = (release: string): string =>
  `<properties><maven.compiler.release>${release}</maven.compiler.release></properties>`;
const rule = (version: string, level = ''): string =>
  `<requireJavaVersion><version>${version}</version>${level}</requireJavaVersion>`;
const enforcer = (rules: string, settings = ''): string => `<plugin>
  <artifactId>maven-enforcer-plugin</artifactId>
  <executions><execution>
    <goals><goal>enforce</goal></goals>
    <configuration>${settings}<rules>${rules}</rules></configuration>
  </execution></executions>
</plugin>`;
const build = (...plugins: string[]): string => `<build><plugins>${plugins.join('')}</plugins></build>`;
const managed = (plugin: string, ...used: string[]): string =>
  `<build><pluginManagement><plugins>${plugin}</plugins></pluginManagement><plugins>${used.join('')}</plugins></build>`;

test('the range of a rule admits the same JDKs as in Maven', () => {
  const cases: [range: string, installed: string, expected: boolean | undefined][] = [
    ['[21,22)', '17.0.14', false],
    ['[21,22)', '21.0.6', true],
    ['[21,22)', '21', true],
    ['[21,22)', '25.0.1', false],
    ['[21.0.3,22)', '21', undefined],
    ['[17,)', '25', true],
    // Without brackets, it is the oldest version.
    ['21', '25', true],
    ['21', '17', false],
    // A bound is one version, not the whole line of releases.
    ['(,21]', '21.0.6', false],
    ['(,21]', '21', undefined],
    ['(,21]', '17', true],
    ['(21,)', '21.0.6', true],
    ['(21,)', '21', undefined],
    ['[21]', '21.0.0', true],
    ['[21]', '21.0.6', false],
    ['[17,18), [21,22)', '17.0.14', true],
    ['[17,18), [21,22)', '19', false],
    ['[17,18), [21,22)', '21.0.6', true],
    ['[1.8,1.9)', '8', true],
    ['[1.8,1.9)', '1.8.0', true],
    ['[1.8,1.9)', '11', false],
  ];
  for (const [range, installed, expected] of cases) {
    const [allowed = ''] = readPom(pom(build(enforcer(rule(range))))).allowed;
    assert.equal(versionFits('java', allowed, installed), expected, `${range} / ${installed}`);
  }
});

test('a rule is only used if its range and its effect are certain', () => {
  const known = enforcer(rule('[21,22)'));
  const bounds = '<properties><jdk.min>17</jdk.min></properties>';
  const cases: Record<string, [text: string, allowed: (string | undefined)[]]> = {
    'no rule': [pom(compiled('21')), []],
    'a property': [pom(bounds, build(enforcer(rule('[${jdk.min},22)')))), ['>=17 <22']],
    'a property from elsewhere': [pom(build(enforcer(rule('[${jdk.min},22)')))), [undefined]],
    'a property with two values': [
      pom(bounds, bounds.replace('17', '21'), build(enforcer(rule('[${jdk.min},22)')))),
      [undefined],
    ],
    'an early release': [pom(build(enforcer(rule('[21-ea,22)')))), [undefined]],
    'no range': [pom(build(enforcer(rule('21,22')))), [undefined]],
    'nothing at all': [pom(build(enforcer(rule('')))), [undefined]],
    'a comment': [pom(`<!-- ${build(known)} -->`), []],
    'a warning': [pom(build(enforcer(rule('[21,22)', '<level>WARN</level>')))), []],
    'a skipped plugin': [pom(build(enforcer(rule('[21,22)'), '<skip>true</skip>'))), [undefined]],
    'another skipped plugin': [
      pom(build('<plugin><configuration><skip>true</skip></configuration></plugin>', known)),
      ['>=21 <22'],
    ],
    'a profile': [pom(`<profiles><profile>${build(known)}</profile></profiles>`), [undefined]],
    'a managed plugin': [pom(managed(known)), [undefined]],
    'a managed plugin in use': [
      pom(managed(known, '<plugin><artifactId>maven-enforcer-plugin</artifactId></plugin>')),
      ['>=21 <22'],
    ],
    'two rules': [pom(build(enforcer(rule('17') + rule('(,22)')))), ['>=17', '<22']],
  };
  for (const [name, [text, allowed]] of Object.entries(cases)) {
    assert.deepEqual(readPom(text).allowed, allowed, name);
  }
});

const environments: Record<string, Environment> = {
  'java-17': { image: 'java:17', tools: { java: '17.0.14', maven: '3.9.9' } },
  'java-21': { image: 'java:21', tools: { java: '21.0.6', maven: '3.9.9' } },
  'java-25': { image: 'java:25', tools: { java: '25.0.1', maven: '3.9.9' } },
};
const names = Object.keys(environments);
const checks = [['mvn', '--offline', 'verify']];

function decide({ report, requirements }: SurveyedProject): EnvironmentDecision {
  const options = (report.candidates ?? []).map((name) => ({ name, context: 'base' }));
  return decideEnvironment(options, environments, requirements);
}

test('the JDK that may run a build is not the release that it compiles for', async (t) => {
  const survey = await commitFiles(t, {
    'pom.xml': pom(compiled('17'), build(enforcer(rule('[21,22)')))),
    'src/main/java/Loan.java': 'final class Loan {}\n',
  });
  for (const order of [names, [...names].reverse()]) {
    const surveyed = await survey({ environments: order, allowed_paths: ['src'], checks }, environments);
    const { report, requirements } = surveyed;
    assert.deepEqual(report.candidates, ['java-21']);
    assert.equal(decide(surveyed).name, 'java-21');

    // Both conditions are shown, each with its own reason.
    const versions = requirements.required.filter(({ version }) => version !== undefined);
    const source = 'pom.xml、ビルドの実行を許す範囲';
    assert.deepEqual(versions, [
      { tool: 'java', version: '>=17', source: 'pom.xml' },
      { tool: 'java', version: '>=21 <22', source },
    ]);
    for (const [name, version] of [
      ['java-17', '17.0.14'],
      ['java-25', '25.0.1'],
    ]) {
      const reason = `道具の不足: java >=21 <22（${source}）に対して登録は ${version}`;
      assert.deepEqual(report.missing?.[name], [reason]);
    }
  }
});

test('a release alone sets no upper limit', async (t) => {
  const survey = await commitFiles(t, { 'pom.xml': pom(compiled('21')) });
  const surveyed = await survey({ environments: names, checks }, environments);
  assert.deepEqual(surveyed.report.candidates, ['java-21', 'java-25']);
  assert.equal(decide(surveyed).name, 'java-21');
});

test('a rule of the parent also holds for its modules', async (t) => {
  const survey = await commitFiles(t, {
    'pom.xml': pom(build(enforcer(rule('[21,22)')))),
    'api/pom.xml': pom(compiled('17')),
    'core/pom.xml': pom(compiled('21')),
  });
  for (const allowed_paths of [['api'], ['core'], ['api', 'core']]) {
    const { report } = await survey({ environments: names, allowed_paths, checks }, environments);
    assert.deepEqual(report.candidates, ['java-21'], allowed_paths.join());
  }
});

test('no order decides if a rule is not understood', async (t) => {
  const survey = await commitFiles(t, {
    'pom.xml': pom(compiled('21'), build(enforcer(rule('[${jdk.oldest},22)')))),
  });
  for (const order of [names, [...names].reverse()]) {
    const surveyed = await survey({ environments: order, checks }, environments);
    const fitting = order.filter((name) => name !== 'java-17');
    assert.deepEqual(surveyed.report.candidates, fitting);
    const { name, undecided = [] } = decide(surveyed);
    assert.equal(name, undefined);
    assert.deepEqual(undecided, ['pom.xml が実行を許す java の範囲を判断できません']);
    const remark = 'java（pom.xml、実行を許す範囲を判断できません）';
    assert.deepEqual(surveyed.report.unknown, Object.fromEntries(fitting.map((fit) => [fit, [remark]])));
  }
  // The only one that is left can be used, but not without the remark.
  const single = decide(await survey({ environments: ['java-25'], checks }, environments));
  assert.equal(single.name, 'java-25');
  assert.match(single.reason ?? '', /使う版を確認できません: java（pom\.xml、実行を許す範囲を判断できません）/);
});
