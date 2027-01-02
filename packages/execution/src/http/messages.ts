import { NotDispatched } from '@sacty/contracts/operations';
import { isHash, isInvocation } from '@sacty/domain/operations';
import type { Invocation } from '@sacty/contracts/operations';
import {
  maxManagerRequest,
  PublicationError,
  PublicationRejection,
  ServiceSetupError,
} from '@sacty/contracts/backend';
import type {
  ManagerErrorCode,
  ManagerReply,
  PreviousPublication,
  Publication,
} from '@sacty/contracts/backend';
import type { Request, Source, Spec } from '@sacty/contracts/job';
import { canonicalJson } from '@sacty/contracts/json';
import {
  validateManifest,
  validateRequest,
  validateSource,
  validateSpec,
  validateStatus,
  validCommit,
  validId,
} from '@sacty/domain/job';
import { maxPatch } from '@sacty/system/worktree/limits';

import { ExecutionError, TransferLimitError } from '../errors.js';
import { checkRequest, isObject } from '../protocol.js';
import { decodeJson } from './transport.js';

export const protocolHeader = 'x-kouba-protocol';
export const protocolVersion = '2';

/** The HTTP status that a manager sends with each error. */
export const errorStatus: Readonly<Record<ManagerErrorCode, number>> = {
  invalid: 400,
  access: 403,
  missing: 404,
  conflict: 409,
  configuration: 422,
  image: 422,
  source: 422,
  unavailable: 503,
};

/** Only for publish. A client that does not know them has to treat the outcome as unknown. */
export const rejectionStatus: Readonly<Record<PublicationRejection, number>> = {
  unwritten: 422,
  refused: 422,
  collision: 409,
};

export type RuntimeSpec = Spec & { runtime: string };

/** One operation with exactly the fields of its request body. */
export type ManagerCall =
  | { operation: 'operate'; body: { invocation: Invocation } }
  | { operation: 'ensure' | 'inspect' | 'remove'; body: { spec: RuntimeSpec } }
  | { operation: 'load'; body: { spec: RuntimeSpec; source: Source } }
  | { operation: 'submit'; body: { spec: RuntimeSpec; request: Request } }
  | { operation: 'publish'; body: { publication: Publication } };

const maxDescription = 128 * 1024;

/** Its errors explain to the sender what is wrong. They never leave a manager. */
export function createCall(operation: string, body: unknown): ManagerCall {
  switch (operation) {
    case 'ensure':
    case 'inspect':
    case 'remove': {
      const { spec } = fields(body, ['spec']);
      return { operation, body: { spec: runtimeSpec(spec) } };
    }
    case 'load': {
      const { spec, source } = fields(body, ['spec', 'source']);
      const bound = boundSpec(spec);
      validateSource(source, bound.remote ?? false);
      return { operation, body: { spec: bound, source } };
    }
    case 'submit': {
      const { spec, request } = fields(body, ['spec', 'request']);
      const bound = boundSpec(spec);
      validateRequest(request);
      checkRequest(bound, request);
      return { operation, body: { spec: bound, request } };
    }
    case 'operate': {
      const { invocation } = fields(body, ['invocation']);
      if (!isInvocation(invocation) || Buffer.byteLength(canonicalJson(invocation)) > maxDescription)
        throw new ExecutionError('invalid');
      return { operation, body: { invocation } };
    }
    case 'publish': {
      const { publication } = fields(body, ['publication']);
      return { operation, body: { publication: approvedPublication(publication) } };
    }
    default:
      throw new ExecutionError('invalid');
  }
}

export function encodeCall(call: ManagerCall, maxBytes = maxManagerRequest): string {
  const text = canonicalJson(call.body);
  if (Buffer.byteLength(text) > maxBytes) throw new TransferLimitError();
  return text;
}

export function decodeCall(operation: string, data: Uint8Array): ManagerCall {
  return checked(() => createCall(operation, decodeJson(data)));
}

/** Both sides use it, so neither relies on the other to match a reply with its call. */
export function checkReply(call: ManagerCall, reply: unknown): ManagerReply {
  return checked(() => {
    switch (call.operation) {
      case 'ensure':
      case 'remove':
        fields(reply, []);
        return {};
      case 'inspect':
      case 'submit': {
        const { status } = fields(reply, ['status']);
        const { id, instance } = call.body.spec;
        validateStatus(status, id);
        const observed = ['ready', 'running', 'finished'].includes(status.phase);
        if (observed && (status.instance === undefined || status.instance !== (instance ?? status.instance))) {
          throw new ExecutionError('conflict');
        }
        return { status };
      }
      case 'load': {
        const { manifest } = fields(reply, ['manifest']);
        validateManifest(manifest, call.body.source);
        return { manifest };
      }
      case 'operate': {
        const { proof } = fields(reply, ['proof']);
        if (
          !isObject(proof) ||
          !isHash(proof.operation) ||
          typeof proof.outcome !== 'string' ||
          Object.keys(proof).some(
            (k) =>
              !['operation', 'outcome', 'value', 'version', 'edition', 'body_hash', 'text_hash'].includes(k) ||
              typeof proof[k] !== 'string',
          ) ||
          Buffer.byteLength(canonicalJson(proof)) > 65536
        )
          throw new ExecutionError('invalid');
        return { proof: proof as Record<string, string> };
      }
      case 'publish': {
        const { head } = fields(reply, ['head']);
        return { head: text(head, validCommit) };
      }
    }
  });
}

export function decodeReply(call: ManagerCall, status: number, data: Uint8Array): ManagerReply {
  const reply = checked(() => decodeJson(data));
  if (status === 200) return checkReply(call, reply);
  if (status < 400) throw new ExecutionError('invalid');
  const { error } = fields(reply, ['error']);
  if (status === 422 && error === 'not_dispatched') {
    if (call.operation === 'operate') throw new NotDispatched();
    if (call.operation === 'submit' && call.body.request.input.services) throw new ServiceSetupError();
  }
  const rejection = Object.values(PublicationRejection).find((code) => code === error);
  if (rejection !== undefined && call.operation === 'publish' && status === rejectionStatus[rejection]) {
    throw new PublicationError(rejection);
  }
  throw new ExecutionError(errorCode(error));
}

function runtimeSpec(value: unknown): RuntimeSpec {
  validateSpec(value);
  const { runtime } = value;
  if (runtime === undefined) throw new ExecutionError('invalid');
  return { ...value, runtime };
}

/** Work is only sent to an environment whose identity has been observed. */
function boundSpec(value: unknown): RuntimeSpec {
  const spec = runtimeSpec(value);
  if (spec.instance === undefined) throw new ExecutionError('invalid');
  return spec;
}

function approvedPublication(value: unknown): Publication {
  if (!isObject(value)) throw new ExecutionError('invalid');
  const { previous, ...content } = value;
  const raw = fields(content, ['id', 'github', 'branch', 'base', 'issue', 'title', 'message', 'patch', 'body']);
  return {
    id: text(raw.id, validId),
    github: text(raw.github, filled),
    branch: text(raw.branch, filled),
    base: text(raw.base, validCommit),
    issue: integer(raw.issue, 0),
    title: text(raw.title, filled),
    message: text(raw.message, filled),
    patch: text(raw.patch, filled, maxPatch),
    body: text(raw.body, () => true, maxDescription),
    // Without it a new draft is requested, so a malformed one must never be dropped.
    ...(previous !== undefined && { previous: previousPublication(previous) }),
  };
}

function previousPublication(value: unknown): PreviousPublication {
  if (!isObject(value)) throw new ExecutionError('invalid');
  const { append, ...rest } = value;
  const { head, number } = fields(rest, ['head', 'number']);
  const earlier = { head: text(head, validCommit), number: integer(number, 1) };
  if (append === undefined) return earlier;
  const { ref, comparison } = fields(append, ['ref', 'comparison']);
  return { ...earlier, append: { ref: text(ref, filled), comparison: text(comparison, validCommit) } };
}

function integer(value: unknown, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new ExecutionError('invalid');
  }
  return value;
}

function filled(value: string): boolean {
  return value !== '';
}

function text(value: unknown, valid: (value: string) => boolean, maxBytes = maxManagerRequest): string {
  if (typeof value !== 'string' || !valid(value) || Buffer.byteLength(value) > maxBytes) {
    throw new ExecutionError('invalid');
  }
  return value;
}

function errorCode(error: unknown): ManagerErrorCode {
  const known = Object.entries(errorStatus).some(([code]) => code === error);
  return known ? (error as ManagerErrorCode) : 'invalid';
}

/** An unknown field is an error. Dropping it would hide a newer contract. */
function fields<Name extends string>(value: unknown, names: readonly Name[]): Record<Name, unknown> {
  if (
    !isObject(value) ||
    Object.keys(value).length !== names.length ||
    !names.every((name) => Object.hasOwn(value, name))
  ) {
    throw new ExecutionError('invalid');
  }
  return value as Record<Name, unknown>;
}

/** Replaces the errors of a validation, which can describe private content. */
function checked<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    throw error instanceof ExecutionError ? error : new ExecutionError('invalid');
  }
}
