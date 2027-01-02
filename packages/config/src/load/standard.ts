import type { Backend, Environment } from '@sacty/contracts/config';
import { defaultBaseEnvironment } from '@sacty/contracts/project';

/** The name of the only backend if the settings list none. */
export const standardBackend = 'local';

/** What the Dockerfiles in docker/ and docker/images/ install unless a build changes it. */
const versions = {
  go: '1.26',
  java: '21',
  maven: '3.9',
  node: '26.15.1',
  playwright: '1.66.1',
  python: '3.13',
} as const;

function nodeChecks(): string[][] {
  return [
    ['node', '--test'],
    ['npm', 'test'],
  ];
}

/**
 * What registered projects can use if the settings say nothing about it: the
 * Docker of this host with the images that scripts/images.sh builds. Listing an
 * image neither builds nor pulls it. A missing one is reported before any work.
 *
 * Nothing runs by itself here. A definition selects from the checks. Every image
 * contains Node.js, so the ones for another language also suit a project that
 * needs both. The one for Java contains the standard plugins of Maven and one
 * version of JUnit 5. A project that needs more has to use a derived image.
 */
export function standardExecution(): {
  backends: Record<string, Backend>;
  environments: Record<string, Environment>;
} {
  const { go, java, maven, node, playwright, python } = versions;
  const base = `${defaultBaseEnvironment}:dev`;
  return {
    backends: {
      [standardBackend]: { kind: 'docker', workspace: 'task', image: base },
    },
    // The order is the preference, and a tool that is not listed counts as absent.
    environments: {
      nodejs: {
        description: 'Node.js と npm。ネイティブ拡張も構築できる',
        image: 'sacty-nodejs:dev',
        // Its Python only serves native builds. It has no pip, so it is not listed.
        tools: { node, make: '' },
        selectable_checks: nodeChecks(),
      },
      // Smaller, but no survey can tell that a project builds native addons.
      // It is therefore only used if a definition prefers it.
      [defaultBaseEnvironment]: {
        description: 'Node.js と npm だけ。コンパイラはない',
        image: base,
        tools: { node },
        selectable_checks: nodeChecks(),
      },
      'nodejs-playwright': {
        description: 'Node.js と、ブラウザを操作する Playwright と Chromium',
        image: 'sacty-nodejs-playwright:dev',
        tools: { node, make: '', playwright },
        // Without the wrapper, a check does not find the browser of the image.
        selectable_checks: [...nodeChecks(), ['sacty-playwright', 'npm', 'test']],
      },
      go: {
        description: 'Go と C のコンパイラ。Node.js と npm も使える',
        image: 'sacty-go:dev',
        tools: { go, make: '', node },
        selectable_checks: [['go', 'test', './...'], ['go', 'vet', './...'], ...nodeChecks()],
      },
      python: {
        description: 'Python と pip。Node.js と npm も使える',
        image: 'sacty-python:dev',
        tools: { python, node },
        selectable_checks: [['python3', '-m', 'unittest'], ...nodeChecks()],
      },
      java: {
        description: 'JDK と Maven。依存は標準のプラグインと JUnit 5 だけ。Node.js と npm も使える',
        image: 'sacty-java:dev',
        tools: { java, maven, node },
        // A derived image with more dependencies passes the same check.
        selectable_checks: [['mvn', '--batch-mode', '--offline', 'test'], ...nodeChecks()],
      },
    },
  };
}
