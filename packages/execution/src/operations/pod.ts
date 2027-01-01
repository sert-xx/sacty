import { setTimeout as delay } from 'node:timers/promises';
import { newId } from '@sacty/contracts/digest';
import { parseJson } from '@sacty/contracts/json';
import type { Location } from '@sacty/contracts/operations';
import { requireOutput, type Runner, type CallOptions } from '../cli.js';
import { runtimeCommand } from '../protocol.js';
import { lifetime, proxyPath, type Visit } from './environment.js';

export function operationPod({ backend, registration }: Location, name: string) {
  const containers = (registration.route === 'disabled' ? ['worker'] : ['worker', 'proxy']).map((role) => {
    const external = role === 'proxy' && registration.route === 'external';
    return {
      name: role,
      image: external ? registration.proxy_image : backend.image,
      imagePullPolicy: 'IfNotPresent',
      command: external ? [proxyPath] : ['sleep'],
      args: external ? [] : [String(lifetime)],
      securityContext: {
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: true,
        capabilities: { drop: ['ALL'] },
      },
      resources: { requests: { cpu: '50m', memory: '64Mi' }, limits: { cpu: '1', memory: '512Mi' } },
      volumeMounts: [{ name: role, mountPath: '/tmp' }],
    };
  });
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      name,
      namespace: backend.namespace,
      labels: { 'sacty-v2/stage': 'operation', 'app.kubernetes.io/managed-by': 'sacty-v2' },
    },
    spec: {
      restartPolicy: 'Never',
      activeDeadlineSeconds: lifetime,
      terminationGracePeriodSeconds: 2,
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      securityContext: {
        runAsNonRoot: true,
        runAsUser: 1000,
        runAsGroup: 1000,
        fsGroup: 1000,
        seccompProfile: { type: 'RuntimeDefault' },
      },
      volumes: containers.map(({ name }) => ({ name, emptyDir: { medium: 'Memory', sizeLimit: '32Mi' } })),
      containers,
    },
  };
}
type Manifest = ReturnType<typeof operationPod>;
type Observed = {
  metadata: { uid: string; name: string; deletionTimestamp?: string; annotations?: Record<string, string> };
  spec: Manifest['spec'] & {
    hostNetwork?: boolean;
    hostPID?: boolean;
    shareProcessNamespace?: boolean;
    initContainers?: unknown[];
    ephemeralContainers?: unknown[];
  };
  status?: { containerStatuses?: { ready: boolean; name: string; restartCount: number }[] };
};
export function checkPod(expected: Manifest, value: unknown, uid: string) {
  const pod = value as Observed;
  const { spec, status, metadata } = pod;
  const ready = status?.containerStatuses ?? [];
  const same = (a: string[] | undefined, b: string[]) => JSON.stringify(a ?? []) === JSON.stringify(b);
  if (
    !uid ||
    metadata.uid !== uid ||
    metadata.name !== expected.metadata.name ||
    metadata.deletionTimestamp ||
    spec.hostNetwork ||
    spec.hostPID ||
    spec.shareProcessNamespace ||
    spec.initContainers?.length ||
    spec.ephemeralContainers?.length ||
    spec.automountServiceAccountToken !== false ||
    spec.restartPolicy !== 'Never' ||
    spec.containers.length !== expected.spec.containers.length ||
    !expected.spec.containers.every((required) => {
      const actual = spec.containers.find((c) => c.name === required.name);
      return (
        actual?.image === required.image &&
        !!actual &&
        same(actual.command, required.command) &&
        same(actual.args, required.args) &&
        actual.securityContext?.allowPrivilegeEscalation === false &&
        actual.securityContext.readOnlyRootFilesystem &&
        actual.volumeMounts?.length === 1 &&
        actual.volumeMounts[0]?.name === required.name &&
        actual.volumeMounts[0]?.mountPath === '/tmp' &&
        ready.some((c) => c.ready && c.name === required.name && c.restartCount === 0)
      );
    })
  )
    throw new Error('操作用 Pod の構成か起動状態が違います');
}

export async function inPod(location: Location, visit: Visit, run: Runner, signal?: AbortSignal) {
  const { kube_context = '', namespace = '' } = location.backend;
  const kubectl = (args: string[], options: CallOptions = { signal }) =>
    run(
      'kubectl',
      ['--context', kube_context, '--namespace', namespace, '--request-timeout=140s', ...args],
      options,
    );
  const name = 'sacty-op-' + newId();
  const manifest = operationPod(location, name);
  const warn = () =>
    process.emitWarning('操作用 Pod ' + name + ' の削除を確認できません。自動停止後に残存を確認してください', {
      code: 'SACTY_OPERATION_CLEANUP',
    });
  const remove = async (uid: string) => {
    const input = JSON.stringify({
      apiVersion: 'v1',
      kind: 'DeleteOptions',
      preconditions: { uid },
      gracePeriodSeconds: 1,
    });
    const result = await kubectl(
      ['delete', '--raw', '/api/v1/namespaces/' + namespace + '/pods/' + name, '-f', '-'],
      { input },
    ).catch(() => undefined);
    if (!result || (result.code !== 0 && !result.stderr.includes('NotFound'))) warn();
  };
  const marker = newId();
  const ownership = 'sacty-v2/operation-id';
  const body = { ...manifest, metadata: { ...manifest.metadata, annotations: { [ownership]: marker } } };
  const create = async () => {
    try {
      const created = parseJson(
        await requireOutput(
          kubectl(['create', '-f', '-', '-o', 'json'], { input: JSON.stringify(body), signal }),
        ),
      ) as Observed;
      if (
        !created.metadata.uid ||
        created.metadata.name !== name ||
        created.metadata.annotations?.[ownership] !== marker
      )
        throw new Error();
      return created.metadata.uid;
    } catch (err) {
      // A lost create response is not evidence of absence. Never delete by name alone.
      const current = await kubectl(['get', 'pod', name, '-o', 'json'], {})
        .then((r) => (r.code === 0 ? (parseJson(r.stdout.toString('utf8')) as Observed) : undefined))
        .catch(() => undefined);
      const meta = current?.metadata;
      if (meta?.uid && meta.name === name && meta.annotations?.[ownership] === marker) await remove(meta.uid);
      else warn();
      throw err;
    }
  };
  const uid = await create();
  try {
    const deadline = Date.now() + 50000;
    for (;;) {
      const pod = parseJson(await requireOutput(kubectl(['get', 'pod', name, '-o', 'json']))) as Observed;
      if (pod.metadata.uid !== uid || Date.now() >= deadline) throw new Error('操作用 Pod を起動できません');
      const status = pod.status?.containerStatuses ?? [];
      if (status.length === manifest.spec.containers.length && status.every((c) => c.ready)) {
        checkPod(manifest, pod, uid);
        break;
      }
      await delay(500, undefined, { signal });
    }
    return await visit(async (role, opts) => {
      const actual = parseJson(await requireOutput(kubectl(['get', 'pod', name, '-o', 'json'])));
      checkPod(manifest, actual, uid);
      return kubectl(
        [
          'exec',
          '-i',
          name,
          '-c',
          role,
          '--',
          runtimeCommand,
          role === 'proxy' ? 'operation-proxy' : 'operate',
        ],
        opts,
      );
    });
  } finally {
    await remove(uid);
  }
}
