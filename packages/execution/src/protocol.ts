import { PublicationError, PublicationRejection } from '@sacty/contracts/backend';
import type { Backend as BackendConfig } from '@sacty/contracts/config';
import { maxRequest, maxResponse } from '@sacty/contracts/job';
import type { Command, Manifest, Request, Source, Spec, Status } from '@sacty/contracts/job';
import { canonicalJson, parseJson } from '@sacty/contracts/json';
import {
  validateManifest,
  validateRequest,
  validateSource,
  validateSpec,
  validateStatus,
} from '@sacty/domain/job';

import { outputText } from './cli.js';
import type { CallResult } from './cli.js';
import { commandError, ExecutionError, TransferLimitError } from './errors.js';

/** The entry points of the worker image. */
export const runtimeCommand = '/usr/local/bin/sacty-runtime';
export const publisherCommand = '/usr/local/bin/sacty-github';

/** Marks a resource with the environment it belongs to. */
export const attemptLabel = 'sacty-v2/attempt';

const commitPattern = /^[0-9a-f]{40}$/;

/** Runs one operation of the runtime command inside the environment. */
export type Send = (
  operation: 'status' | 'start' | 'runtime-exchange',
  input?: Uint8Array,
) => Promise<CallResult>;

export type LoadCommand = Command & { source: Source };

// The process has started, but its socket does not accept connections yet.
const notListening = /worker exchange unavailable|container not found/;

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function checkSpec(config: BackendConfig, spec: Spec): void {
  validateSpec(spec);
  if ((spec.runtime !== undefined) !== (config.workspace === 'task')) {
    throw new ExecutionError('configuration', '環境の共有方法が構成と一致しません');
  }
  if (spec.image !== config.image) {
    throw new ExecutionError('configuration', '実行イメージが構成と一致しません');
  }
}

export function checkRequest(spec: Spec, request: Request): void {
  if (
    (request.workspace !== undefined) !== (spec.runtime !== undefined) ||
    request.id !== spec.id ||
    request.stage !== spec.stage ||
    request.timeout_seconds > spec.ttl_seconds
  ) {
    throw new ExecutionError('invalid');
  }
  validateRequest(request);
}

export function runtimeArgs(spec: Spec, seconds: number, remote: 'github' | 'github-stdin'): string[] {
  if (spec.runtime === undefined) return ['serve', spec.id, spec.stage, String(seconds)];
  return ['runtime', spec.runtime, spec.remote === true ? remote : 'local', String(seconds)];
}

export function encodeMessage(value: unknown, maxBytes = maxRequest): Buffer {
  const data = Buffer.from(canonicalJson(value));
  if (data.length > maxBytes) throw new TransferLimitError();
  return data;
}

/**
 * Reads the outcome of the publisher command. A CLI that has lost its connection
 * can end with the same exit code, so a rejection only counts with exactly the
 * output that the command writes for it.
 */
export function publishedHead(result: CallResult): string {
  const output = outputText(result);
  if (result.code === 0 && commitPattern.test(output)) return output;
  const rejection = Object.values(PublicationRejection).find(
    (code) => output === canonicalJson({ error: code }),
  );
  if (result.code === 1 && rejection !== undefined) throw new PublicationError(rejection);
  throw new ExecutionError('unavailable');
}

export function parseStatus(data: Uint8Array, id: string): Status {
  return checkStatus(decode(data), id);
}

/** Reads the state of an attempt. With a request, submits that request first. */
export async function exchangeStatus(spec: Spec, send: Send, request?: Request): Promise<Status> {
  const { stdout, stderr, code } = await sendStatus(spec, send, request);
  if (code !== 0) {
    if (request === undefined && notListening.test(stderr)) {
      return { id: spec.id, phase: 'starting' };
    }
    throw commandError(stderr);
  }
  if (spec.runtime === undefined) return parseStatus(stdout, spec.id);
  const { status, manifest, error } = parseReply(stdout);
  if (error !== undefined) throw replyError(error);
  if (manifest !== undefined) throw new ExecutionError('invalid');
  return checkStatus(status, spec.id);
}

function sendStatus(spec: Spec, send: Send, request?: Request): Promise<CallResult> {
  if (spec.runtime !== undefined) {
    const command: Command = { runtime: spec.runtime, attempt: spec.id };
    if (request !== undefined) command.request = request;
    return send('runtime-exchange', encodeMessage(command));
  }
  return request === undefined ? send('status') : send('start', encodeMessage(request));
}

export function loadCommand(spec: Spec, source: Source): LoadCommand {
  if (spec.runtime === undefined) throw new ExecutionError('invalid');
  try {
    validateSource(source, spec.remote ?? false);
  } catch {
    throw new ExecutionError('invalid');
  }
  return { runtime: spec.runtime, attempt: spec.id, source };
}

/**
 * Loads the base of a workspace. Repeating it returns the same manifest. The
 * credential is only obtained if the runtime still has to fetch the source.
 */
export async function loadSource(
  command: LoadCommand,
  send: Send,
  bootstrap?: () => Promise<string>,
): Promise<Manifest> {
  let reply = await sendSource(command, send);
  if (reply.error === 'need_bootstrap' && bootstrap !== undefined) {
    reply = await sendSource({ ...command, bootstrap: await bootstrap() }, send);
  }
  const { manifest, status, error } = reply;
  if (error !== undefined) throw replyError(error);
  if (status !== undefined) throw new ExecutionError('invalid');
  try {
    validateManifest(manifest, command.source);
    return manifest;
  } catch {
    throw new ExecutionError('invalid');
  }
}

async function sendSource(command: LoadCommand, send: Send): Promise<RawReply> {
  const { stdout, stderr, code } = await send('runtime-exchange', encodeMessage(command));
  if (code !== 0) throw commandError(stderr);
  return parseReply(stdout);
}

/** The fields of a reply before their values have been checked. */
interface RawReply {
  manifest?: unknown;
  status?: unknown;
  error?: unknown;
}

function parseReply(data: Uint8Array): RawReply {
  const reply = decode(data);
  const known = ['manifest', 'status', 'error'];
  if (!isObject(reply) || !Object.keys(reply).every((key) => known.includes(key))) {
    throw new ExecutionError('invalid');
  }
  return reply;
}

function replyError(code: unknown): ExecutionError {
  switch (code) {
    case 'conflict':
    case 'source':
      return new ExecutionError(code);
    case 'credential':
      return new ExecutionError('access');
    default:
      return new ExecutionError('invalid');
  }
}

function checkStatus(value: unknown, id: string): Status {
  try {
    validateStatus(value, id);
    return value;
  } catch {
    throw new ExecutionError('invalid');
  }
}

function decode(data: Uint8Array): unknown {
  if (data.length > maxResponse) throw new ExecutionError('invalid');
  try {
    return parseJson(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data));
  } catch {
    throw new ExecutionError('invalid');
  }
}
