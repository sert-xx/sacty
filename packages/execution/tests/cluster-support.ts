import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Backend as BackendConfig } from '@sacty/contracts/config';
import { digest, newId } from '@sacty/contracts/digest';
import type { Phase, Result, Spec, Status } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';
import { run } from '@sacty/system/process';

import { outputText, systemRunner } from '../src/cli.js';
import { hasCode } from '../src/errors.js';
import type { Connections } from '../src/services.js';
import { KubernetesBackend } from '../src/kubernetes.js';
import { commit } from './support.js';

const cleanupMs = 100_000;
const contextPattern = /^kind-(sacty-[a-z0-9][a-z0-9-]*)$/;

interface KubeConfig {
  contexts: { name: string; context: { cluster: string } }[] | null;
  clusters: { name: string; cluster: { server: string } }[] | null;
}

interface Nodes {
  items: { spec: { providerID?: string } }[];
}

/** A namespace of its own in a disposable cluster. */
export interface Cluster {
  context: string;
  namespace: string;
  /** Returns the output. Fails with the diagnostics of kubectl. */
  kubectl: (...args: string[]) => Promise<string>;
  create: (manifest: object) => Promise<string>;
}

export interface Lab {
  backend: KubernetesBackend;
  config: BackendConfig;
  spec: Spec;
  /** Fails at once if the Pod is gone, unless the caller waits for that. */
  until: (target: Spec, phase: Phase, signal?: AbortSignal) => Promise<Status>;
  finished: (target: Spec) => Promise<Result>;
}

async function fileId(path: string): Promise<string | undefined> {
  try {
    const { dev, ino } = await stat(path);
    return `${dev}:${ino}`;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * Decides before any program starts, and returns the name of the kind cluster.
 * The default kubeconfig can lead to clusters of other people. It is refused
 * under every path, and its content is never read.
 */
export async function checkTarget(context: string, kubeconfig = '', home = homedir()): Promise<string> {
  const name = contextPattern.exec(context)?.[1];
  assert.ok(name !== undefined, 'SACTY_TEST_KUBE_CONTEXT has to be a kind-sacty-* context');
  const single = isAbsolute(kubeconfig) && !kubeconfig.includes(delimiter);
  assert.ok(single, 'KUBECONFIG has to be the absolute path of one file');
  const [own, standard] = await Promise.all([fileId(kubeconfig), fileId(join(home, '.kube', 'config'))]);
  assert.ok(own !== undefined, 'the file of KUBECONFIG does not exist');
  assert.ok(own !== standard, 'KUBECONFIG must not be the default kubeconfig');
  return name;
}

/** Takes the output of "kubectl config view". Further entries belong to a shared file. */
export function checkKubeconfig(view: string, context: string): void {
  const { contexts, clusters } = JSON.parse(view) as KubeConfig;
  const accepted =
    contexts?.length === 1 &&
    contexts[0].name === context &&
    contexts[0].context.cluster === context &&
    clusters?.length === 1 &&
    clusters[0].name === context &&
    new URL(clusters[0].cluster.server).hostname === '127.0.0.1';
  assert.ok(accepted, 'KUBECONFIG has to contain only the context of the test, on 127.0.0.1');
}

/** Takes the output of "kubectl get nodes". A name alone does not make a kind cluster. */
export function checkNodes(view: string, name: string): void {
  const { items } = JSON.parse(view) as Nodes;
  const own = items.filter(({ spec: { providerID = '' } }) => {
    return providerID.startsWith('kind://') && providerID.split('/')[3] === name;
  });
  assert.ok(own.length > 0 && own.length === items.length, `the nodes are not those of kind cluster ${name}`);
}

/** Creates nothing unless every check of the target has passed. */
export async function openCluster(t: TestContext, context: string): Promise<Cluster> {
  const call = async (args: readonly string[], input?: string, signal = t.signal): Promise<string> => {
    const result = await systemRunner('kubectl', args, { input, signal });
    assert.equal(result.code, 0, result.stderr);
    return outputText(result);
  };
  const name = await checkTarget(context, process.env.KUBECONFIG);
  // This only reads the file, and kubectl hides the credentials in it.
  checkKubeconfig(await call(['config', 'view', '-o', 'json']), context);
  const { stdout } = await run('kind', ['get', 'clusters'], { signal: t.signal, timeoutMs: 30_000 });
  assert.ok(stdout.toString().split('\n').includes(name), `kind has no cluster ${name}`);
  checkNodes(await call(['--context', context, 'get', 'nodes', '-o', 'json']), name);

  const namespace = `sacty-v2-test-${newId()}`;
  const scope = ['--context', context, '--namespace', namespace];
  const cluster: Cluster = {
    context,
    namespace,
    kubectl: (...args) => call([...scope, ...args]),
    create: (manifest) => call([...scope, 'create', '-f', '-'], JSON.stringify(manifest)),
  };
  t.after(() => {
    const removal = ['delete', 'namespace', namespace, '--ignore-not-found', '--timeout=90s'];
    return call([...scope, ...removal], undefined, AbortSignal.timeout(cleanupMs));
  });
  await cluster.create({
    apiVersion: 'v1',
    kind: 'List',
    items: [
      { apiVersion: 'v1', kind: 'Namespace', metadata: { name: namespace } },
      // No test needs a network. Versions of kind before 0.24 ignore this policy.
      {
        apiVersion: 'networking.k8s.io/v1',
        kind: 'NetworkPolicy',
        metadata: { name: 'offline' },
        spec: { podSelector: {}, policyTypes: ['Ingress', 'Egress'] },
      },
    ],
  });
  // The cluster refuses every Pod until it has added this account.
  await cluster.kubectl('wait', '--for=create', 'serviceaccount/default', '--timeout=30s');
  return cluster;
}

/** Creates nothing yet. The removal is registered first, and also waits for the end of the Pod. */
export function lab(
  t: TestContext,
  { context, namespace }: Cluster,
  settings: Pick<BackendConfig, 'image' | 'workspace'>,
  changes: Partial<Spec> = {},
  connections?: Connections,
): Lab {
  const config: BackendConfig = { kind: 'kubernetes', namespace, kube_context: context, ...settings };
  const backend = new KubernetesBackend(config, undefined, connections);
  const spec: Spec = {
    id: newId(),
    image: config.image,
    stage: 'verify',
    ttl_seconds: 120,
    ...(config.workspace === 'task' && { runtime: newId() }),
    ...changes,
  };

  const until = async (target: Spec, phase: Phase, signal = t.signal): Promise<Status> => {
    const ending = phase === 'lost' || phase === 'missing';
    for (;;) {
      const status = await observe(backend, target, ending, signal);
      if (status?.phase === phase) return status;
      const gone = status?.phase === 'lost' || status?.phase === 'missing';
      assert.ok(!gone || ending, `${status?.phase} while waiting for ${phase}`);
      await sleep(200, undefined, { signal });
    }
  };
  const finished = async (target: Spec): Promise<Result> => {
    const { result } = await until(target, 'finished');
    assert.ok(result);
    return result;
  };
  t.after(async () => {
    const signal = AbortSignal.timeout(cleanupMs);
    await backend.remove(spec, signal);
    await until(spec, 'missing', signal);
  });
  return { backend, config, spec, until, finished };
}

async function observe(
  backend: KubernetesBackend,
  target: Spec,
  ending: boolean,
  signal: AbortSignal,
): Promise<Status | undefined> {
  try {
    return await backend.inspect(target, signal);
  } catch (error) {
    // For a moment, the cluster still calls a Pod running whose container has ended.
    if (ending && hasCode(error, 'unavailable')) return undefined;
    throw error;
  }
}

/** Starts a shared environment. Returns its observed identity and the digest of its base. */
export async function open(
  { backend, spec, until }: Lab,
  files: Files,
): Promise<{ observed: Spec; base: string }> {
  await backend.ensure(spec);
  const { instance } = await until(spec, 'ready');
  assert.match(instance ?? '', /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  const observed: Spec = { ...spec, instance };
  assert.ok(backend.load);
  return { observed, base: digest(await backend.load(observed, { commit, files })) };
}

/** Ends the first process of a Pod. The cluster keeps the Pod as a finished one. */
export async function stop({ context, namespace }: Cluster, pod: string, signal: AbortSignal): Promise<void> {
  const scope = ['--context', context, '--namespace', namespace];
  const program = ['node', '-e', `process.kill(1, 'SIGTERM')`];
  // The call can end together with the container, so its exit code tells nothing.
  await systemRunner('kubectl', [...scope, 'exec', pod, '-c', 'worker', '--', ...program], { signal });
}
