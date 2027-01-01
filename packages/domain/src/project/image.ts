import type { Backend, Environment } from '@sacty/contracts/config';
import type { EnvironmentImage, ImageLabel, Pinned, Task } from '@sacty/contracts/task';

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

/**
 * What a person can tell an image by, with the whole digest. It leaves out the
 * registry and the path, and gives nothing for a reference that it cannot read.
 */
export function labelImage(image: string): ImageLabel {
  if (imageId.test(image)) return { digest: image.slice('sha256:'.length) };
  const [reference, content] = image.split('@sha256:');
  // Whatever else stands before such a sign could be a login.
  if (reference.includes('@') || (content !== undefined && !registryDigest.test(image))) return {};
  const [name, tag] = reference.slice(reference.lastIndexOf('/') + 1).split(':');
  return {
    ...(name !== '' && { name }),
    ...(tag !== undefined && tag !== '' && { tag }),
    ...(content !== undefined && { digest: content }),
  };
}

/** Whether the current stage runs in the image of the backend instead of that of an environment. */
export function usesBaseImage({ environment, stage }: Pick<Task, 'environment' | 'stage'>): boolean {
  return environment === undefined || stage === 'choose';
}

/**
 * The fixed settings with the image that really runs. Use them to run something
 * and to judge what ran. The stored ones keep the registered reference, because
 * the settings in force are compared with it. A task without a fixed base image
 * runs under that reference.
 */
export function runningSettings(
  task: Pick<Task, 'base_image' | 'environment' | 'stage'>,
  pinned: Pinned,
): Pinned {
  const { base_image: base } = task;
  if (base === undefined || !usesBaseImage(task)) return pinned;
  return { ...pinned, backend: { ...pinned.backend, image: base.id } };
}

/** Results from these images are simulated and have to be marked as such. */
export function demoImage(image: string): boolean {
  return image.includes('sacty-v2-demo') || image.includes('sacty-v2-contract');
}
