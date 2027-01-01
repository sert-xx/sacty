import type { Spec } from '@sacty/contracts/job';

import type { CallOptions, CallResult, Program, Runner } from '../src/cli.js';

export const image = 'sacty-v2-demo:dev';
export const attemptId = '1'.repeat(32);
export const runtimeId = '2'.repeat(32);
export const token = 'synthetic-token';
export const commit = 'a'.repeat(40);

export const attempt: Spec = { id: attemptId, image, stage: 'verify', ttl_seconds: 90 };
export const workspace: Spec = { ...attempt, runtime: runtimeId };

export interface Call extends CallOptions {
  program: Program;
  args: readonly string[];
  /** The program and its arguments, separated by spaces. */
  line: string;
}

type Reply = Partial<Omit<CallResult, 'stdout'>> & { stdout?: string };

/** Answers every call without starting a program and records it. */
export function fakeRunner(answer: (call: Call) => Reply | Promise<Reply>): { run: Runner; calls: Call[] } {
  const calls: Call[] = [];
  const run: Runner = async (program, args, options = {}) => {
    const call: Call = { ...options, program, args, line: [program, ...args].join(' ') };
    calls.push(call);
    const { stdout = '', stderr = '', code = 0 } = await answer(call);
    options.onStdout?.(Buffer.from(stdout));
    return { stdout: Buffer.from(stdout), stderr, code };
  };
  return { run, calls };
}

export function inputText({ input }: Call): string {
  return input === undefined ? '' : Buffer.from(input).toString();
}

export function inputJson(call: Call): unknown {
  return JSON.parse(inputText(call));
}
