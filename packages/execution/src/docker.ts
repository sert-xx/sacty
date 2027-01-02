import type { Backend, WorkspaceBackend } from '@sacty/contracts/backend';
import { defaultMemoryMiB } from '@sacty/contracts/config';
import type { Backend as BackendConfig } from '@sacty/contracts/config';
import type { Manifest, Request, Source, Spec, Status } from '@sacty/contracts/job';
import { lifetime, name, owner } from '@sacty/domain/job';

import { outputText, requireOutput, systemRunner, withDeadline } from './cli.js';
import type { CallOptions, CallResult, Runner } from './cli.js';
import { apiSidecar } from './docker-services.js';
import { prepareServices, withProxy, type Connections } from './services.js';
import { containerId, withCredential } from './credentials.js';
import { authMount, needsVolumeSource, startWithAuthSource } from './docker-auth.js';
import { commandError, ExecutionError, hasCode } from './errors.js';
import {
  attemptLabel,
  checkRequest,
  checkSpec,
  exchangeStatus,
  loadCommand,
  loadSource,
  runtimeArgs,
  runtimeCommand,
} from './protocol.js';
import type { Send } from './protocol.js';

interface Container {
  id: string;
  state: string;
}

type Call = (args: readonly string[], options?: CallOptions) => Promise<CallResult>;

const inspectFormat = [
  '{{.Id}}',
  `{{index .Config.Labels "${attemptLabel}"}}`,
  '{{.State.Status}}',
  '{{.Config.Image}}',
  '{{json .Config.Entrypoint}}',
  '{{json .Config.Cmd}}',
].join('|');

function containerArgs(spec: Spec): string[] {
  return runtimeArgs(spec, lifetime(spec), 'github');
}

export function createArgs(config: BackendConfig, spec: Spec, source?: string): string[] {
  const offline = spec.stage === 'verify' && spec.runtime === undefined;
  // An empty setting counts as omitted. It must not reopen the network.
  const network = config.network || (offline ? 'none' : undefined);
  return [
    ...(source ? ['run', '--detach'] : ['container', 'create']),
    '--pull=never',
    '--name',
    name(spec),
    '--label',
    `${attemptLabel}=${owner(spec)}`,
    '--user',
    '1000:1000',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,exec,nosuid,nodev,size=1g,mode=1777',
    '--security-opt',
    'no-new-privileges',
    '--cap-drop',
    'ALL',
    '--pids-limit',
    '256',
    '--memory',
    `${config.memory_mib ?? defaultMemoryMiB}m`,
    '--cpus',
    '2',
    '--log-driver',
    'none',
    '--init',
    '--entrypoint',
    runtimeCommand,
    ...(network === undefined ? [] : ['--network', network]),
    ...(spec.runtime === undefined ? [] : ['--rm']),
    ...(spec.remote === true ? (source ? ['--volumes-from', `${source}:ro`] : ['--mount', authMount]) : []),
    spec.image,
    ...containerArgs(spec),
  ];
}

export class DockerBackend implements Backend {
  readonly load?: WorkspaceBackend['load'];
  readonly #config: BackendConfig;
  readonly #run: Runner;

  readonly #services: Connections | undefined;
  constructor(config: BackendConfig, run: Runner = systemRunner, services?: Connections) {
    this.#services = services;
    this.#config = config;
    this.#run = run;
    if (config.workspace === 'task') {
      this.load = (spec, source, signal) => this.#load(spec, source, signal);
    }
  }

  async ensure(spec: Spec, signal?: AbortSignal): Promise<void> {
    const container = (await this.#find(spec, signal)) ?? (await this.#create(spec, signal));
    if (container.state === 'running') return;
    if (container.state !== 'created') {
      throw new ExecutionError('unavailable', '停止済みのコンテナは再利用できません');
    }
    await requireOutput(this.#docker(['container', 'start', container.id], { signal }));
  }

  async inspect(spec: Spec, signal?: AbortSignal): Promise<Status> {
    const container = await this.#find(spec, signal);
    if (container === undefined) return this.#loss(spec, 'missing', spec.instance, signal);
    switch (container.state) {
      case 'created':
      case 'restarting':
        return { id: spec.id, phase: 'starting' };
      case 'running':
        return this.#exchange(spec, container, undefined, signal);
      default:
        return this.#loss(spec, 'lost', container.id, signal);
    }
  }

  async submit(spec: Spec, request: Request, signal?: AbortSignal): Promise<Status> {
    checkRequest(spec, request);
    const container = await this.#findRunning(spec, signal);
    await prepareServices(request, this.#services, async (target, input) => {
      const id =
        target === 'worker'
          ? container.id
          : await apiSidecar(this.#docker, spec, container.id, signal, 'ensure');
      if (!id) throw new ExecutionError('unavailable');
      await requireOutput(this.#docker(['exec', '-i', id, runtimeCommand, 'api-setup'], { input, signal }));
    });
    return this.#exchange(spec, container, request, signal);
  }

  async remove(spec: Spec, signal?: AbortSignal): Promise<void> {
    const container = await this.#find(spec, signal);
    if (container === undefined) return;
    if (withProxy(this.#services)) await apiSidecar(this.#docker, spec, container.id, signal, 'remove');
    // The checked identity, never the name, which another container can reuse.
    const volumes = spec.remote === true ? ['-v'] : [];
    const args = ['container', 'rm', '-f', ...volumes, container.id];
    const { stderr, code } = await this.#docker(args, { signal });
    if (code !== 0 && !isMissing(stderr, container.id)) throw commandError(stderr);
  }

  async #load(spec: Spec, source: Source, signal?: AbortSignal): Promise<Manifest> {
    const command = loadCommand(spec, source);
    const { id } = await this.#findRunning(spec, signal);
    if (spec.remote !== true) return loadSource(command, sender(this.#docker, id, signal));
    return withCredential(
      this.#run,
      id,
      signal,
      (docker) => loadSource(command, sender(docker, id, signal)),
      source.github,
    );
  }

  readonly #docker: Call = (args, options) => this.#run('docker', args, options);

  /** Any difference from the expected container is a conflict, never a match. */
  async #find(spec: Spec, signal?: AbortSignal): Promise<Container | undefined> {
    checkSpec(this.#config, spec);
    const target = name(spec);
    const args = ['container', 'inspect', '--format', inspectFormat, target];
    const result = await this.#docker(args, { signal });
    if (result.code !== 0) {
      if (isMissing(result.stderr, target)) return undefined;
      throw commandError(result.stderr);
    }
    const fields = outputText(result).split('|');
    const [id = '', attempt, state = '', image, entrypoint, command] = fields;
    if (
      fields.length !== 6 ||
      !containerId.test(id) ||
      (spec.instance !== undefined && spec.instance !== id) ||
      attempt !== owner(spec) ||
      image !== spec.image ||
      entrypoint !== JSON.stringify([runtimeCommand]) ||
      command !== JSON.stringify(containerArgs(spec))
    ) {
      throw new ExecutionError('conflict');
    }
    return { id, state };
  }

  async #findRunning(spec: Spec, signal?: AbortSignal): Promise<Container> {
    const container = await this.#find(spec, signal);
    if (container === undefined) throw new ExecutionError('missing');
    if (container.state !== 'running') throw new ExecutionError('unavailable');
    return container;
  }

  async #create(spec: Spec, signal?: AbortSignal): Promise<Container> {
    // An observed environment is never replaced. Its base and results are gone.
    if (spec.instance !== undefined) throw new ExecutionError('missing');
    try {
      const result = await this.#docker(createArgs(this.#config, spec), { signal });
      if (spec.remote && needsVolumeSource(result)) {
        const id = await startWithAuthSource(
          this.#docker,
          spec.image,
          (source) => createArgs(this.#config, spec, source),
          signal,
        );
        return { id, state: 'running' };
      }
      if (result.code !== 0) throw commandError(result.stderr);
      const id = outputText(result);
      if (!containerId.test(id)) throw new ExecutionError('invalid');
      return { id, state: 'created' };
    } catch (error) {
      if (!hasCode(error, 'unavailable')) throw error;
      // Another caller may have created it, or only the response was lost.
      const container = await this.#find(spec, signal);
      if (container === undefined) throw error;
      return container;
    }
  }

  async #exchange(
    spec: Spec,
    { id }: Container,
    request: Request | undefined,
    signal: AbortSignal | undefined,
  ): Promise<Status> {
    const status = await exchangeStatus(spec, sender(this.#docker, id, signal), request);
    return spec.runtime === undefined ? status : { ...status, instance: id };
  }

  async #loss(
    spec: Spec,
    phase: 'missing' | 'lost',
    id: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<Status> {
    const status: Status = { id: spec.id, phase };
    if (id === undefined || !containerId.test(id)) return status;
    const limit = withDeadline(signal, 1500);
    if (await this.#ranOutOfMemory(owner(spec), phase, id, limit)) status.observed_reason = 'oom';
    return status;
  }

  /**
   * A container of a task removes itself, but the daemon may remember the event.
   * A failed observation only leaves the reason open. It never changes the phase.
   */
  async #ranOutOfMemory(
    attempt: string,
    phase: 'missing' | 'lost',
    id: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    let events = '\n';
    const observed = (): boolean => events.includes(`\n${id}|${attempt}\n`);
    try {
      if (phase === 'lost') {
        const args = ['container', 'inspect', '--format', '{{.State.OOMKilled}}', id];
        const result = await this.#docker(args, { signal });
        if (result.code === 0 && outputText(result) === 'true') return true;
      }
      const args = [
        'events',
        '--since',
        '15m',
        '--until',
        new Date().toISOString(),
        '--filter',
        'type=container',
        '--filter',
        'event=oom',
        '--filter',
        `container=${id}`,
        '--format',
        `{{.Actor.ID}}|{{index .Actor.Attributes "${attemptLabel}"}}`,
      ];
      const onStdout = (chunk: Buffer): void => {
        events += chunk.toString('latin1');
      };
      const { code } = await this.#docker(args, { signal, onStdout });
      return code === 0 && observed();
    } catch {
      // The daemon keeps the stream open while its clock is behind. A complete
      // line that arrived before the deadline is still an observation.
      return signal.aborted && observed();
    }
  }
}

function isMissing(stderr: string, target: string): boolean {
  return [`No such container: ${target}`, `No such object: ${target}`].some((text) => stderr.includes(text));
}

function sender(docker: Call, id: string, signal: AbortSignal | undefined): Send {
  return (operation, input) => {
    const interactive = input === undefined ? [] : ['-i'];
    const args = ['exec', ...interactive, id, runtimeCommand, operation];
    return docker(args, { input, signal });
  };
}
