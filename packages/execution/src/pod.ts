import type { Spec } from '@sacty/contracts/job';
import { lifetime, name, owner } from '@sacty/domain/job';

import { attemptLabel, isObject, runtimeArgs, runtimeCommand } from './protocol.js';

export const stageLabel = 'sacty-v2/stage';
export const managerLabel = 'app.kubernetes.io/managed-by';
export const managedBy = 'sacty-v2';
export const publisherStage = 'publisher';

/** The Pod that hosts an attempt, a workspace or one publication. */
export interface Target {
  spec: Spec;
  name: string;
  stage: string;
  /** Seconds until the cluster ends the Pod by itself. */
  lifetime: number;
}

export function taskTarget(spec: Spec): Target {
  const stage = spec.runtime === undefined ? spec.stage : 'workspace';
  return { spec, name: name(spec), stage, lifetime: lifetime(spec) };
}

/** The name is fixed, so that a retry finds what an interrupted call left. */
export function publisherTarget(image: string, id: string): Target {
  const spec: Spec = { image, stage: 'implement', id, runtime: id, ttl_seconds: 180 };
  return { spec, name: name(spec, true), stage: publisherStage, lifetime: lifetime(spec, true) };
}

/** Only accepts the Pod that has been observed, not a successor of that name. */
export function bind(target: Target, uid: string): Target {
  return { ...target, spec: { ...target.spec, instance: uid } };
}

function podArgs({ spec, lifetime: seconds }: Target): string[] {
  return runtimeArgs(spec, seconds, 'github-stdin');
}

/**
 * A single Pod that is never restarted leaves every retry to the controller.
 * A Job would be a second authority that can start another copy.
 */
export function podManifest(target: Target, namespace: string, memoryMiB: number): object {
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      name: target.name,
      namespace,
      labels: {
        [attemptLabel]: owner(target.spec),
        [stageLabel]: target.stage,
        [managerLabel]: managedBy,
      },
    },
    spec: {
      restartPolicy: 'Never',
      activeDeadlineSeconds: target.lifetime,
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
      volumes: [{ name: 'scratch', emptyDir: { medium: 'Memory', sizeLimit: '1Gi' } }],
      containers: [
        {
          name: 'worker',
          image: target.spec.image,
          imagePullPolicy: 'IfNotPresent',
          command: [runtimeCommand],
          args: podArgs(target),
          securityContext: {
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: true,
            capabilities: { drop: ['ALL'] },
          },
          resources: {
            requests: { cpu: '100m', memory: '128Mi' },
            limits: { cpu: '2', memory: `${memoryMiB}Mi` },
          },
          volumeMounts: [{ name: 'scratch', mountPath: '/tmp' }],
        },
      ],
    },
  };
}

/** The observed fields of a Pod. A missing or malformed text is empty. */
export interface Pod {
  uid: string;
  name: string;
  attempt: string;
  stage: string;
  restartPolicy: string;
  /** The image, command and arguments of the worker, in this order. */
  worker: string;
  phase: string;
  deleting: boolean;
  outOfMemory: boolean;
  /** Why containers have not started yet. */
  waiting: string[];
}

export function parsePod(value: unknown): Pod {
  const worker = named(read(value, 'spec', 'containers'));
  const statuses = read(value, 'status', 'containerStatuses');
  const reason = read(named(statuses), 'state', 'terminated', 'reason');
  return {
    uid: text(read(value, 'metadata', 'uid')),
    name: text(read(value, 'metadata', 'name')),
    attempt: text(read(value, 'metadata', 'labels', attemptLabel)),
    stage: text(read(value, 'metadata', 'labels', stageLabel)),
    restartPolicy: text(read(value, 'spec', 'restartPolicy')),
    worker: launch(read(worker, 'image'), read(worker, 'command'), read(worker, 'args')),
    phase: text(read(value, 'status', 'phase')),
    deleting: (read(value, 'metadata', 'deletionTimestamp') ?? null) !== null,
    outOfMemory: reason === 'OOMKilled',
    waiting: list(statuses).map((status) => text(read(status, 'state', 'waiting', 'reason'))),
  };
}

export function matches(target: Target, pod: Pod): boolean {
  const { spec } = target;
  return (
    pod.uid !== '' &&
    (spec.instance === undefined || spec.instance === pod.uid) &&
    pod.name === target.name &&
    pod.attempt === owner(spec) &&
    pod.stage === target.stage &&
    pod.restartPolicy === 'Never' &&
    pod.worker === launch(spec.image, [runtimeCommand], podArgs(target))
  );
}

function launch(image: unknown, command: unknown, args: unknown): string {
  return JSON.stringify([image, command, args]);
}

function read(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) current = isObject(current) ? current[key] : undefined;
  return current;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function named(items: unknown): unknown {
  return list(items).find((item) => read(item, 'name') === 'worker');
}
