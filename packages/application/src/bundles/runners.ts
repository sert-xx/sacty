import type { Bundle } from '@sacty/contracts/bundles';
import { digest } from '@sacty/contracts/digest';
import type { Task } from '@sacty/contracts/task';
import type { Config } from '@sacty/contracts/config';
import type { Combination } from '@sacty/contracts/project';
import { resolveEnvironment } from '@sacty/domain/project';
import { isImmutable } from '@sacty/domain/project/image';
import { ApplicationError, callPort } from '../errors.js';
import type { Dependencies } from '../service.js';

type Runners = NonNullable<Bundle['runners']>;
type Runner = Runners[string];

/** A repository may choose argv already allowed for that image. It cannot add a program. */
export function authorized(config: Config, backend: string, test: Combination) {
  const { environment, problem } = resolveEnvironment(config, test.environment, backend);
  if (!environment) throw new ApplicationError('scope', test.environment + ' — ' + problem);
  const { checks = [], selectable_checks = [] } = environment;
  const allowed = new Set([...checks, ...selectable_checks].map((cmd) => digest(cmd)));
  if (
    test.checks.some((cmd) => !allowed.has(digest(cmd))) ||
    checks.some((cmd) => !test.checks.some((chosen) => digest(chosen) === digest(cmd)))
  ) {
    throw new ApplicationError('scope', test.environment + ' の必須検査と選択可能なコマンドを確認してください');
  }
  return { environment, registration: digest([test, environment.image, checks]) };
}

export async function prepareRunner(
  deps: Pick<Dependencies, 'settings' | 'images'>,
  root: Task,
  test: Combination,
  signal?: AbortSignal,
): Promise<Runner> {
  const { config } = await deps.settings(signal);
  const backend = config.backends?.[root.input.backend];
  if (!backend || (root.remote_source && backend.workspace !== 'task'))
    throw new ApplicationError('scope', '複数の取得先を使うにはタスク単位の Runtime を指定してください');
  const { environment, registration } = authorized(config, root.input.backend, test);
  const resolved = await callPort(
    () => deps.images.resolve(backend, { image: environment.image }, signal),
    signal,
  );
  if (!isImmutable(resolved) || resolved.reference !== environment.image)
    throw new ApplicationError('scope', '組み合わせ検証のイメージを固定できません');
  return { reference: resolved.reference, image: resolved.id, registration };
}

export async function prepareRunners(
  deps: Pick<Dependencies, 'settings' | 'images'>,
  root: Task,
  signal?: AbortSignal,
): Promise<Runners> {
  const entries = new Map<string, Runner>();
  for (const [name, test] of Object.entries(root.bundle?.combinations ?? {})) {
    try {
      entries.set(name, await prepareRunner(deps, root, test, signal));
    } catch (error) {
      signal?.throwIfAborted();
      if (test.required) throw error;
    }
  }
  return Object.fromEntries(entries);
}
