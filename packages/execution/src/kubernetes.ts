import { setTimeout as sleep } from 'node:timers/promises';

import type { Backend, Publication, PublicationInput, WorkspaceBackend } from '@sacty/contracts/backend';
import { defaultMemoryMiB } from '@sacty/contracts/config';
import type { Backend as BackendConfig } from '@sacty/contracts/config';
import type { Manifest, Request, Source, Spec, Status } from '@sacty/contracts/job';

import { requireOutput, systemRunner, withDeadline } from './cli.js';
import type { CallOptions, CallResult, Runner } from './cli.js';
import { gitToken } from './credentials.js';
import { commandError, ExecutionError, hasCode } from './errors.js';
import {
  bind,
  list,
  managedBy,
  managerLabel,
  matches,
  matchesApiProxy,
  parsePod,
  podManifest,
  publisherStage,
  publisherTarget,
  stageLabel,
  taskTarget,
} from './pod.js';
import type { Pod, Target } from './pod.js';
import {
  checkRequest,
  checkSpec,
  encodeMessage,
  exchangeStatus,
  isObject,
  loadCommand,
  loadSource,
  publishedHead,
  publisherCommand,
  runtimeCommand,
} from './protocol.js';
import { prepareServices, withProxy, type Connections } from './services.js';
import type { Send } from './protocol.js';

const idPattern = /^[0-9a-f]{32}$/;

const waitingErrors = new Map<string, 'image' | 'configuration'>([
  ['ImagePullBackOff', 'image'],
  ['InvalidImageName', 'image'],
  ['ErrImageNeverPull', 'image'],
  ['CreateContainerConfigError', 'configuration'],
  ['CreateContainerError', 'configuration'],
]);

export class KubernetesBackend implements Backend {
  readonly load?: WorkspaceBackend['load'];
  readonly #config: BackendConfig;
  readonly #context: string;
  readonly #namespace: string;
  readonly #run: Runner;

  readonly #services: Connections | undefined;
  constructor(config: BackendConfig, run: Runner = systemRunner, services?: Connections) {
    this.#services = services;
    const { kube_context: context, namespace } = config;
    // Without an explicit context, kubectl would use whichever is current.
    if (!context || !namespace) {
      throw new ExecutionError('configuration', 'namespace と明示的な kube_context が必要です');
    }
    this.#config = config;
    this.#context = context;
    this.#namespace = namespace;
    this.#run = run;
    if (config.workspace === 'task') {
      this.load = (spec, source, signal) => this.#load(taskTarget(spec), source, signal);
    }
  }

  async ensure(spec: Spec, signal?: AbortSignal): Promise<void> {
    await this.#ensure(taskTarget(spec), signal);
  }

  inspect(spec: Spec, signal?: AbortSignal): Promise<Status> {
    return this.#inspect(taskTarget(spec), signal);
  }

  async submit(spec: Spec, request: Request, signal?: AbortSignal): Promise<Status> {
    checkRequest(spec, request);
    const target = taskTarget(spec);
    const pod = await this.#findRunning(target, signal);
    await prepareServices(request, this.#services, async (container, input) => {
      const current = await this.#findRunning(target, signal);
      if (current.uid !== pod.uid || (container === 'api-proxy' && !matchesApiProxy(target, current)))
        throw new ExecutionError('conflict');
      await requireOutput(this.#exec(target, [runtimeCommand, 'api-setup'], { input, signal }, container));
    });
    return this.#exchange(target, pod, request, signal);
  }

  async remove(spec: Spec, signal?: AbortSignal): Promise<void> {
    const pod = await this.#find(taskTarget(spec), signal);
    if (pod !== undefined) await this.#delete(pod, signal);
  }

  /**
   * Publishes from a new Pod that has neither a checkout nor an agent. Only one
   * exec channel receives the credential. The Pod specification never holds it.
   */
  async publish(publication: Publication, signal?: AbortSignal): Promise<string> {
    const target = publisherTarget(this.#config.image, publication.id);
    // The Pod ends itself soon after this deadline.
    const limit = withDeadline(signal, 170_000);
    // An interrupted publisher is never reused. Wait until it is gone.
    await this.#collect(target, limit);
    let head: string;
    try {
      head = await this.#publish(target, publication, limit);
    } catch (error) {
      await this.#collect(target, AbortSignal.timeout(15_000)).catch(() => undefined);
      throw error;
    }
    // A failure is reported, because publishing again returns the same commit.
    await this.#collect(target, AbortSignal.timeout(15_000));
    return head;
  }

  /** Removes finished publishers that an interrupted manager left behind. */
  async reapPublishers(signal?: AbortSignal): Promise<void> {
    const args = [
      'get',
      'pods',
      '-l',
      `${managerLabel}=${managedBy},${stageLabel}=${publisherStage}`,
      '--field-selector=status.phase!=Running,status.phase!=Pending',
      '-o',
      'json',
    ];
    const found = parseOutput(await requireOutput(this.#kubectl(args, { signal })));
    if (!isObject(found)) throw new ExecutionError('invalid');
    for (const pod of list(found['items']).map(parsePod)) {
      if (pod.phase !== 'Failed' && pod.phase !== 'Succeeded') continue;
      if (pod.uid === '' || !idPattern.test(pod.attempt)) continue;
      const target = publisherTarget(this.#config.image, pod.attempt);
      if (pod.name !== target.name) continue;
      try {
        await this.#collect(bind(target, pod.uid), signal);
      } catch (error) {
        // It belongs to another image, or a new publication has replaced it.
        if (!hasCode(error, 'conflict')) throw error;
      }
    }
  }

  async #publish(target: Target, publication: Publication, signal: AbortSignal): Promise<string> {
    await this.#ensure(target, signal);
    const bound = bind(target, await this.#waitUntilReady(target, signal));
    const input: PublicationInput = {
      ...publication,
      bootstrap: await gitToken(this.#run, signal, publication.github),
    };
    // Obtaining the credential can take long enough for the Pod to change.
    await this.#findRunning(bound, signal);
    const command = ['timeout', '120', publisherCommand, '--github-stdin'];
    return publishedHead(await this.#exec(target, command, { input: encodeMessage(input), signal }));
  }

  async #waitUntilReady(target: Target, signal: AbortSignal): Promise<string> {
    for (;;) {
      const { phase, instance } = await this.#inspect(target, signal);
      if (phase === 'ready' && instance !== undefined) return instance;
      if (phase !== 'starting') throw new ExecutionError('unavailable');
      await pause(350, signal);
    }
  }

  async #collect(target: Target, signal?: AbortSignal): Promise<void> {
    const pod = await this.#find(target, signal);
    if (pod === undefined) return;
    await this.#delete(pod, signal);
    const bound = bind(target, pod.uid);
    while ((await this.#find(bound, signal)) !== undefined) await pause(250, signal);
  }

  async #ensure(target: Target, signal?: AbortSignal): Promise<void> {
    if ((await this.#find(target, signal)) !== undefined) return;
    // An observed environment is never replaced. Its base and results are gone.
    if (target.spec.instance !== undefined) throw new ExecutionError('missing');
    const memory = this.#config.memory_mib ?? defaultMemoryMiB;
    const input = JSON.stringify(podManifest(target, this.#namespace, memory, withProxy(this.#services)));
    const { stderr, code } = await this.#kubectl(['create', '-f', '-'], { input, signal });
    if (code === 0) return;
    if (!stderr.includes('AlreadyExists')) throw commandError(stderr);
    if ((await this.#find(target, signal)) === undefined) throw new ExecutionError('missing');
  }

  async #inspect(target: Target, signal?: AbortSignal): Promise<Status> {
    const { id } = target.spec;
    const pod = await this.#find(target, signal);
    if (pod === undefined) return { id, phase: 'missing' };
    if (pod.deleting) return { id, phase: 'lost' };
    if (pod.outOfMemory) return { id, phase: 'lost', observed_reason: 'oom' };
    switch (pod.phase) {
      case 'Running':
        return this.#exchange(target, pod, undefined, signal);
      case 'Pending':
      case '':
        for (const reason of pod.waiting) {
          const code = waitingErrors.get(reason);
          if (code !== undefined) throw new ExecutionError(code);
        }
        return { id, phase: 'starting' };
      default:
        return { id, phase: 'lost' };
    }
  }

  async #load(target: Target, source: Source, signal?: AbortSignal): Promise<Manifest> {
    const command = loadCommand(target.spec, source);
    const pod = await this.#findRunning(target, signal);
    const send = this.#sender(target, signal);
    if (target.spec.remote !== true) return loadSource(command, send);
    return loadSource(command, send, async () => {
      const token = await gitToken(this.#run, signal, source.github);
      // Obtaining the credential can take long enough for the Pod to change.
      await this.#findRunning(bind(target, pod.uid), signal);
      return Buffer.from(token).toString('base64');
    });
  }

  async #exchange(
    target: Target,
    pod: Pod,
    request: Request | undefined,
    signal: AbortSignal | undefined,
  ): Promise<Status> {
    const { spec } = target;
    const status = await exchangeStatus(spec, this.#sender(target, signal), request);
    return spec.runtime === undefined ? status : { ...status, instance: pod.uid };
  }

  /** Any difference from the expected Pod is a conflict, never a match. */
  async #find(target: Target, signal?: AbortSignal): Promise<Pod | undefined> {
    checkSpec(this.#config, target.spec);
    const args = ['get', 'pod', target.name, '--ignore-not-found=true', '-o', 'json'];
    const output = await requireOutput(this.#kubectl(args, { signal }));
    if (output === '') return undefined;
    const pod = parsePod(parseOutput(output));
    if (!matches(target, pod)) throw new ExecutionError('conflict');
    return pod;
  }

  async #findRunning(target: Target, signal?: AbortSignal): Promise<Pod> {
    const pod = await this.#find(target, signal);
    if (pod === undefined) throw new ExecutionError('missing');
    if (pod.phase !== 'Running' || pod.deleting) throw new ExecutionError('unavailable');
    return pod;
  }

  /** The precondition protects a different Pod that reuses the name. */
  async #delete(pod: Pod, signal?: AbortSignal): Promise<void> {
    const input = JSON.stringify({
      apiVersion: 'v1',
      kind: 'DeleteOptions',
      preconditions: { uid: pod.uid },
      gracePeriodSeconds: 1,
    });
    const uri = `/api/v1/namespaces/${this.#namespace}/pods/${pod.name}`;
    const args = ['delete', '--raw', uri, '-f', '-'];
    const { stderr, code } = await this.#kubectl(args, { input, signal });
    if (code !== 0 && !stderr.includes('NotFound')) throw commandError(stderr);
  }

  #sender(target: Target, signal?: AbortSignal): Send {
    return (operation, input) => this.#exec(target, [runtimeCommand, operation], { input, signal });
  }

  #exec(
    target: Target,
    command: readonly string[],
    options: CallOptions,
    container = 'worker',
  ): Promise<CallResult> {
    const interactive = options.input === undefined ? [] : ['-i'];
    const args = ['exec', ...interactive, target.name, '-c', container, '--', ...command];
    return this.#kubectl(args, options);
  }

  #kubectl(args: readonly string[], options: CallOptions): Promise<CallResult> {
    const scope = ['--context', this.#context, '--namespace', this.#namespace];
    return this.#run('kubectl', [...scope, '--request-timeout=140s', ...args], options);
  }
}

function parseOutput(output: string): unknown {
  try {
    return JSON.parse(output);
  } catch {
    throw new ExecutionError('invalid');
  }
}

async function pause(milliseconds: number, signal: AbortSignal | undefined): Promise<void> {
  try {
    await sleep(milliseconds, undefined, signal === undefined ? {} : { signal });
  } catch {
    throw new ExecutionError('unavailable');
  }
}
