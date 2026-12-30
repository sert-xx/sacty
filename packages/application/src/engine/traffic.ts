import type { Manifest, Request, Source } from '@sacty/contracts/job';
import { canonicalJson } from '@sacty/contracts/json';
import type { Traffic } from '@sacty/contracts/task';

/** The size of a value in bytes, as it is encoded for an execution. */
export function payloadSize(value: unknown): number {
  return Buffer.byteLength(canonicalJson(value));
}

/** Counts the base of a shared environment, which the files describe from then on. */
export function countLoad(traffic: Traffic, source: Source, manifest: Manifest): void {
  const sizes = Object.values(manifest.entries).map(({ bytes }) => bytes);
  countFiles(traffic, sizes);
  traffic.sent_bytes += payloadSize(source);
  traffic.received_bytes += payloadSize(manifest);
}

/**
 * Counts a request when it is first recorded, because repeating it sends no new
 * content. Without a shared environment, it carries the files of the base.
 */
export function countRequest(traffic: Traffic, request: Request): void {
  traffic.sent_bytes += payloadSize({ ...request, credential: undefined });
  if (request.workspace !== undefined) return;
  countFiles(
    traffic,
    Object.values(request.files).map(({ data }) => Buffer.byteLength(data, 'base64')),
  );
}

function countFiles(traffic: Traffic, sizes: readonly number[]): void {
  traffic.loads += 1;
  traffic.files = sizes.length;
  traffic.source_bytes = sizes.reduce((total, size) => total + size, 0);
}
