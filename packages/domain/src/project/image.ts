import type { Backend, Environment } from '@sacty/contracts/config';
import type { EnvironmentImage } from '@sacty/contracts/task';

const imageId = /^sha256:[0-9a-f]{64}$/;
const registryDigest = /^[^@]+@sha256:[0-9a-f]{64}$/;

/** Explains why a backend cannot use an environment. Undefined if it can. */
export function incompatibility(
  { kind }: Pick<Backend, 'kind'>,
  { image }: Pick<Environment, 'image'>,
): string | undefined {
  // Only the local Docker can tell which content a tag names now.
  if (kind === 'docker' || registryDigest.test(image)) return undefined;
  return 'リモート実行先の作業環境にはレジストリの @sha256 ダイジェストを指定してください';
}

/** Whether the ID always means the same content, so that evidence can be reused. */
export function isImmutable({ id }: Pick<EnvironmentImage, 'id'>): boolean {
  return imageId.test(id) || registryDigest.test(id);
}

/** Results from these images are simulated and have to be marked as such. */
export function demoImage(image: string): boolean {
  return image.includes('sacty-v2-demo') || image.includes('sacty-v2-contract');
}
