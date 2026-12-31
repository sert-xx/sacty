import type { Spec, Status } from '@sacty/contracts/job';
import { canonicalJson } from '@sacty/contracts/json';
import { validateRequest, validateSpec } from '@sacty/domain/job';

import { deliverable, identify, obtain, type Run } from './server/attempt.js';
import { listen, type ListenOptions, type Service } from './server/listener.js';
import { decodeMessage, prefixes } from './server/message.js';

/**
 * Owns one attempt for the whole life of the process. The result stays
 * available after the submitting client has left, until the controller removes
 * the environment.
 */
export class AttemptServer implements Service {
  readonly #spec: Spec;
  readonly #run: Run;
  readonly #signal: AbortSignal;
  #status: Status;
  #started: { identity: string; done: Promise<void> } | undefined;

  constructor(spec: Spec, run: Run, signal: AbortSignal) {
    this.#spec = spec;
    this.#run = run;
    this.#signal = signal;
    this.#status = { id: spec.id, phase: 'ready' };
  }

  get status(): Status {
    return this.#status;
  }

  async answer(message: Buffer): Promise<string | undefined> {
    switch (message.toString('latin1', 0, 1)) {
      case prefixes.status:
        return canonicalJson(this.status);
      case prefixes.start:
        return canonicalJson(this.submit(decodeMessage(message.subarray(1))));
      default:
        return undefined;
    }
  }

  /** Starts the request once. Sending it again only returns the current status. */
  submit(request: unknown): Status {
    validateRequest(request);
    const { id, stage } = this.#spec;
    const identity = identify(request);
    const known = this.#started === undefined || this.#started.identity === identity;
    if (request.id !== id || request.stage !== stage || !known) throw new Error('要求が試行と一致しません');
    if (this.#started === undefined) {
      this.#status = { id, phase: 'running' };
      const attempt = obtain(request, () => this.#run(request, this.#signal));
      const done = attempt.then((result) => {
        this.#status = { id, phase: 'finished', result: deliverable(result) };
      });
      this.#started = { identity, done };
    }
    return this.#status;
  }

  async idle(): Promise<void> {
    await this.#started?.done;
  }
}

/** Hosts a single attempt. Its time is the time of the whole environment. */
export async function serveAttempt(
  spec: unknown,
  run: Run,
  options: Omit<ListenOptions, 'seconds'>,
): Promise<void> {
  validateSpec(spec);
  await listen({ ...options, seconds: spec.ttl_seconds }, (signal) => new AttemptServer(spec, run, signal));
}
