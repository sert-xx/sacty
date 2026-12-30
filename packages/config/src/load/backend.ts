import { isAbsolute, normalize } from 'node:path';

import { namePattern } from '@sacty/contracts/config';
import type { Backend } from '@sacty/contracts/config';
import { short } from '@sacty/domain/policy';

import { checkUrl, validRef } from '../secrets.js';
import { resolvePath } from './location.js';

/** The fields of a backend before their values have been checked. */
export type BackendFields = Omit<Backend, 'kind' | 'workspace'> & { kind: string; workspace?: string };

const imagePattern = /^[a-zA-Z0-9][a-zA-Z0-9/._:@-]{0,299}$/;
const namespacePattern = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const sidecarPattern = /^http:\/\/(?:127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})$/;
const maxMemoryMiB = 0xffff_ffff;

export function validImage(image: string): boolean {
  return imagePattern.test(image);
}

/**
 * Accepts a literal loopback address with a port only. That needs no name
 * lookup, and leaves no path that a proxy or a redirect could use.
 */
export function sidecar(url: string): boolean {
  const port = sidecarPattern.exec(url)?.[1];
  return port !== undefined && Number(port) <= 65_535;
}

/** Every kind has its own fields. A misplaced one is an error. */
export function validateBackend(backend: BackendFields): asserts backend is Backend {
  const { kind, memory_mib: memory, workspace } = backend;
  if (!['docker', 'kubernetes', 'manager', 'http'].includes(kind)) {
    throw new Error('実行先は docker、kubernetes、manager、http のいずれかです');
  }
  if (memory !== undefined) {
    const container = kind === 'docker' || kind === 'kubernetes';
    if (!container || !Number.isInteger(memory) || memory < 128 || memory > maxMemoryMiB) {
      throw new Error('memory_mib は Docker または Kubernetes の実行先に 128 MiB 以上で指定してください');
    }
  }
  if (workspace && (workspace !== 'task' || kind === 'http')) {
    throw new Error('workspace: task は Docker、Kubernetes または Manager で指定できます');
  }
  if (!validImage(backend.image)) throw new Error('コンテナイメージ名が不正です');
  if (kind !== 'http' && (backend.secret || (backend.base_url && kind !== 'manager'))) {
    throw new Error('HTTP 専用の設定があります');
  }
  if (kind !== 'manager' && backend.socket) throw new Error('socket は Manager 専用です');
  if (kind !== 'kubernetes' && (backend.kube_context || backend.namespace)) {
    throw new Error('kube_context と namespace は Kubernetes 専用です');
  }
  if (kind !== 'docker' && backend.network) throw new Error('network は Docker 専用です');
  checkConnection(backend);
}

function checkConnection(backend: BackendFields): void {
  const { base_url: url = '', kube_context: cluster = '', namespace = '', network, secret = '' } = backend;
  switch (backend.kind) {
    case 'manager':
      checkManager(backend);
      return;
    case 'docker':
      if (network && (!namePattern.test(network) || network === 'host')) {
        throw new Error('接続する Docker ネットワーク名が不正です');
      }
      return;
    case 'kubernetes':
      if (!namespacePattern.test(namespace) || !short(cluster, 256) || cluster.startsWith('-')) {
        throw new Error('namespace と明示的な kube_context が必要です');
      }
      return;
    case 'http':
      if (!validRef(secret) || !checkUrl(url)) {
        throw new Error('HTTP 実行先の base_url と secret を確認してください');
      }
  }
}

function checkManager({ base_url: url = '', socket = '', workspace }: BackendFields): void {
  // The address of a Unix socket has 104 bytes on macOS, including the end.
  if (Buffer.byteLength(socket) >= 104) {
    throw new Error(
      '管理先の socket の絶対パスが長すぎます。専用ディレクトリを含めて 103 バイト以内にしてください',
    );
  }
  const local = isAbsolute(socket) && normalize(socket) === socket && socket.endsWith('.sock');
  const connected = socket === '' ? sidecar(url) : local && url === '';
  if (workspace !== 'task' || !connected) {
    throw new Error(
      '管理先には workspace: task と専用の socket または同居するループバックの base_url を指定してください',
    );
  }
}

export function resolveBackend(fields: BackendFields, baseDir: string): Backend {
  const backend: BackendFields = { ...fields };
  if (backend.socket) backend.socket = resolvePath(baseDir, backend.socket);
  validateBackend(backend);
  return backend;
}
