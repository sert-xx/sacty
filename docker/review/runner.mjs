// A tool-free reviewer can read only the supplied snapshot. No model output is executed.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';

export const hash = (x) => createHash('sha256').update(x).digest('hex');
export const digest = (value) => hash(JSON.stringify(value));
export const string = { type: 'string' };
export const choice = (...values) => ({ type: 'string', enum: values });
export const list = (items) => ({ type: 'array', items });
export const record = (properties) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

// Do not trust a provider, cached run or adapter to have honoured its output schema.
export function valid(schema, data) {
  if (schema.type === 'object')
    return (
      data !== null &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      Object.keys(data).length === schema.required.length &&
      schema.required.every((key) => Object.hasOwn(data, key) && valid(schema.properties[key], data[key]))
    );
  if (schema.type === 'array') return Array.isArray(data) && data.every((v) => valid(schema.items, v));
  if (schema.type === 'integer') return Number.isSafeInteger(data) && data > 0;
  return typeof data === 'string' && (!schema.enum || schema.enum.includes(data));
}

const providerErrors = [
  'usage_limit_reached',
  'rate_limit',
  'unauthorized',
  'model_not_found',
  'not logged in',
  'unexpected argument',
];
const safeCodes = new Set([
  ...providerErrors,
  'invalid_response',
  'unexpected_execution',
  'timeout',
  'codex_stdin',
  'codex_failed',
  'interrupted',
  'codex_not_found',
  'output_limit',
]);
export const failureCode = (e) => (safeCodes.has(e?.message) ? e.message : 'call_failed');

// The npm launcher may itself start a native process. Stop both and wait for the
// close event before releasing a slot or removing its scratch directory.
function execute(args, dir, env, prompt, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const grouped = !!signal && process.platform !== 'win32';
    const proc = spawn('codex', [...args, '--', '-'], { cwd: dir, env, detached: grouped });
    let problem = '',
      bytes = 0;
    const output = [],
      diagnostics = [];
    function stop(reason) {
      if (problem) return;
      problem = reason;
      if (!proc.pid) return;
      try {
        if (grouped) process.kill(-proc.pid, 'SIGKILL');
        else proc.kill('SIGKILL');
      } catch (err) {
        if (err.code !== 'ESRCH') proc.kill('SIGKILL');
      }
    }
    const abort = () => stop('interrupted');
    const timer = setTimeout(() => stop('timeout'), 180000);
    signal?.addEventListener('abort', abort, { once: true });
    for (const [stream, parts] of [
      [proc.stdout, output],
      [proc.stderr, diagnostics],
    ]) {
      stream.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > 8 * 1024 * 1024) stop('output_limit');
        else parts.push(chunk);
      });
      stream.on('error', () => stop('codex_failed'));
    }
    proc.on('error', (err) => {
      problem ||= err.code === 'ENOENT' ? 'codex_not_found' : 'codex_failed';
    });
    proc.once('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      const out = Buffer.concat(output).toString('utf8');
      if (!problem && code === 0) return resolve(out);
      // Never log or propagate the CLI stream, prompt or environment.
      const text = (out + Buffer.concat(diagnostics).toString('utf8')).toLowerCase();
      reject(new Error(problem || providerErrors.find((k) => text.includes(k)) || 'codex_failed'));
    });
    proc.stdin.on('error', () => stop('codex_stdin'));
    proc.stdin.end(prompt);
  });
}

export async function codex({ prompt, schema, model }, { signal } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sacty-review-'));
  const start = performance.now();
  try {
    writeFileSync(join(dir, 'schema.json'), JSON.stringify(schema), { mode: 0o600 });
    const args = [
      'exec',
      '--ephemeral',
      '--skip-git-repo-check',
      '--ignore-user-config',
      '--ignore-rules',
      '--sandbox',
      'read-only',
      '--json',
      '--color',
      'never',
      '-c',
      'approval_policy="never"',
      '-c',
      'model_reasoning_effort="medium"',
      '-c',
      'web_search="disabled"',
      '-c',
      'project_doc_max_bytes=0',
      // Disabling multi_agent below still leaves some models with tools that start agents.
      '-c',
      'agents.enabled=false',
      '-c',
      'tools.experimental_request_user_input.enabled=false',
      '-m',
      model,
      '--output-schema',
      'schema.json',
      '--output-last-message',
      'answer.json',
    ];
    for (const feature of [
      'apps',
      'plugins',
      'hooks',
      'memories',
      'multi_agent',
      'goals',
      'image_generation',
      'shell_tool',
      'unified_exec',
      'shell_snapshot',
    ])
      args.push('--disable', feature);
    const env = { LANG: 'en_US.UTF-8' };
    for (const key of ['HOME', 'PATH', 'USER', 'TMPDIR', 'CODEX_HOME', 'CODEX_API_KEY'])
      if (process.env[key]) env[key] = process.env[key];
    const log = await execute(args, dir, env, prompt, signal);
    let events, answer;
    try {
      events = log
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      answer = JSON.parse(readFileSync(join(dir, 'answer.json'), 'utf8'));
    } catch {
      throw new Error('invalid_response');
    }
    const done = events.filter((e) => e.type === 'turn.completed');
    if (
      done.length !== 1 ||
      events.some(
        (e) =>
          e.type === 'turn.failed' ||
          (e.type === 'item.completed' &&
            !['agent_message', 'reasoning', 'plan', 'todo_list'].includes(e.item?.type)),
      )
    )
      throw new Error('unexpected_execution');
    const usage = done[0].usage;
    if (!valid(schema, answer) || !usage?.input_tokens || !usage?.output_tokens)
      throw new Error('invalid_response');
    return {
      answer,
      model,
      effort: 'medium',
      usage,
      ms: Math.round(performance.now() - start),
      input: digest({ prompt, schema, model }),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Preserve dispatch order. A fatal error stops new assignments, then all running
// slots must close their subprocesses and remove scratch files before we reject.
export async function pool(items, parallel, work) {
  if (!Number.isSafeInteger(parallel) || parallel < 1) throw new Error('invalid_parallelism');
  let next = 0,
    failure;
  const values = [];
  async function lane() {
    while (!failure && next < items.length) {
      const i = next++;
      try {
        values[i] = await work(items[i], i);
      } catch (error) {
        failure ??= { error };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, lane));
  if (failure) throw failure.error;
  return values;
}
