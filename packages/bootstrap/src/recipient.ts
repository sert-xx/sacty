import { ApplicationError } from '@sacty/application/errors';
import type { Ports } from '@sacty/application/ports';
import { validateBackend } from '@sacty/config/load';
import { systemSecret } from '@sacty/config/secrets';
import type { Publisher } from '@sacty/contracts/backend';
import type { Backend } from '@sacty/contracts/config';
import { openPublisher } from '@sacty/execution/backend';
import { outputText, type Runner, systemRunner } from '@sacty/execution/cli';
import { imageId, type LocalDocker, localDocker } from '@sacty/execution/credentials';
import { createGitHub, type GitHub } from '@sacty/integrations/github';

/** An image that a person trusts with the login of this host for one publication. */
export interface Recipient {
  /** As the person named it. */
  image: string;
  publisher: Publisher;
}

/**
 * Checks everything that can be known before a publication starts. It reads no
 * token and creates no container, so a refusal leaves nothing behind.
 */
export async function confirmRecipient(
  image: string,
  signal?: AbortSignal,
  run: Runner = systemRunner,
  github: Pick<GitHub, 'confirmLogin'> = createGitHub(),
): Promise<Recipient> {
  // The name becomes an argument of a CLI.
  validateBackend({ kind: 'docker', workspace: 'task', image });
  const docker = await requireLocal(run, signal);
  const inspected = await docker(['image', 'inspect', image, '--format', '{{.Id}}'], { signal });
  const id = outputText(inspected);
  if (inspected.code !== 0 || !imageId.test(id)) {
    throw new ApplicationError(
      'invalid',
      '-docker-gh のイメージをローカルの Docker で確認できません。Docker の起動状態とイメージ名を確認し、なければ事前に取得または構築してください',
    );
  }
  await github.confirmLogin(signal);
  // The tag could move before the login is handed over.
  const publisher = openPublisher({ kind: 'docker', workspace: 'task', image: id }, systemSecret);
  return { image, publisher };
}

/** The same ports, except that a publication hands the login to the recipient. */
export function publishTo({ image, publisher }: Recipient, ports: Ports): Ports {
  const { execution, github } = ports;
  return {
    ...ports,
    execution: {
      ...execution,
      // Only asked if the runtime fetched the source. Then the image is already fixed.
      publisher(backend) {
        requireFixed(image, backend);
        return execution.publisher(backend);
      },
    },
    github: {
      ...github,
      publish: (release, signal) =>
        github.publish({ ...release, publisher: release.publisher ?? publisher }, signal),
    },
  };
}

async function requireLocal(run: Runner, signal: AbortSignal | undefined): Promise<LocalDocker> {
  try {
    return await localDocker(run, signal);
  } catch (error) {
    signal?.throwIfAborted();
    throw new ApplicationError(
      'invalid',
      '-docker-gh はローカルの Docker でのみ使えます。Docker の導入と、DOCKER_HOST と docker context の接続先が unix:/// で始まることを確認してください',
      { cause: error },
    );
  }
}

function requireFixed(image: string, backend: Backend): void {
  if (backend.kind !== 'docker') {
    throw new ApplicationError(
      'invalid',
      'この依頼の実行先はローカルの Docker ではないため、-docker-gh を指定できません。省略すると、依頼に固定した実行先から公開します',
    );
  }
  if (backend.image !== image) {
    throw new ApplicationError(
      'invalid',
      '-docker-gh が依頼に固定したイメージと一致しません。show で作業環境を確認してください。省略すると、固定したイメージを使います',
    );
  }
}
