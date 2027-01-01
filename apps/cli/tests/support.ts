import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { describeFailure } from '@sacty/application/errors';
import type { Service } from '@sacty/application/service';
import type { StartOptions } from '@sacty/bootstrap/start';

import { runProgram } from '../src/program.js';
import { only } from './extra/support.js';

interface Settings {
  env?: NodeJS.ProcessEnv;
  input?: string;
  interactive?: boolean;
  signal?: AbortSignal;
  /** The service that publishes from an image. Without it, no command may ask for one. */
  publishing?: () => Promise<Partial<Service>>;
}

export interface Started {
  output: string;
  /** What a person at the terminal is told apart from the output. */
  remarks: string;
  /** The options of every opened service. */
  opened: StartOptions[];
  closed: number;
  /** Every image that was to receive the login. */
  recipients: string[];
  /** The name and the arguments of every other program. */
  launched: string[][];
  done: Promise<void>;
}

/** Every call of the service that a test does not expect fails the command. */
export function start(
  args: readonly string[],
  methods: Partial<Service> = {},
  settings: Settings = {},
): Started {
  const { env = {}, input = '', interactive = false, publishing } = settings;
  const started: Started = {
    output: '',
    remarks: '',
    opened: [],
    closed: 0,
    recipients: [],
    launched: [],
    done: Promise.resolve(),
  };
  started.done = runProgram(args, {
    env: { HOME: '/home/person', ...env },
    signal: settings.signal ?? new AbortController().signal,
    write: (text) => {
      started.output += text;
    },
    remark: (text) => {
      started.remarks += text;
    },
    read: async () => input,
    interactive,
    open: async (options) => {
      started.opened.push(options);
      return {
        service: only(methods),
        publishFrom: async (image) => {
          started.recipients.push(image);
          return only(publishing === undefined ? assert.fail('unexpected recipient') : await publishing());
        },
        close: async () => {
          started.closed++;
        },
      };
    },
    launch: async (program, rest) => {
      started.launched.push([program, ...rest]);
    },
  });
  return started;
}

export async function output(
  args: readonly string[],
  methods?: Partial<Service>,
  settings?: Settings,
): Promise<string> {
  const started = start(args, methods, settings);
  await started.done;
  return started.output;
}

/** Checks what a person would see. */
export async function refused(done: Promise<unknown>, expected: RegExp, label?: string): Promise<void> {
  await assert.rejects(
    done,
    (error) => {
      assert.match(describeFailure(error).message, expected, label);
      return true;
    },
    label,
  );
}

export function includes(text: string, parts: readonly string[]): void {
  for (const part of parts) assert.ok(text.includes(part), `missing: ${part}\n${text}`);
}

export async function directory(t: TestContext): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'sacty-cli-')));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
