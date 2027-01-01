import assert from 'node:assert/strict';

import type { Config, Project } from '@sacty/contracts/config';

import { parseConfig } from '../../src/load.js';

/** The base is fixed, so that no result depends on the location of the checkout. */
export const base = '/srv/settings';

export const sample = `version: 1
defaults:
  backend: local
projects:
  example:
    path: ./example
    checks: [[node, --test]]
providers:
  codex:
    auth: {mode: subscription}
backends:
  local: {kind: docker, image: worker:test}
`;

/** Replaces one part, and fails if a test no longer changes what it means to. */
export function edit(text: string, from: string, to: string): string {
  assert.ok(text.includes(from), `missing: ${from}`);
  return text.replace(from, () => to);
}

export function parse(text: string): Config {
  return parseConfig(text, base);
}

/** Adds fields to the only project of the sample. */
export function withProject(fields: string, text = sample): string {
  return edit(text, '    path: ./example\n', `    path: ./example\n    ${fields}\n`);
}

export function withDefaults(fields: string, text = sample): string {
  return edit(text, 'defaults:\n', `defaults:\n  ${fields}\n`);
}

export function example(text: string): Project {
  const { example: project } = parse(text).projects;
  assert.ok(project);
  return project;
}

export function rejects(text: string, expected: RegExp): void {
  assert.throws(() => parse(text), expected, text);
}
