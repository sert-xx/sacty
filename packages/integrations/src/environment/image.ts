import type { Images } from '@sacty/application/ports';
import { parseJson } from '@sacty/contracts/json';
import { incompatibility } from '@sacty/domain/project';
import { ProcessError, run } from '@sacty/system/process';

interface Description {
  Id: string;
  Os: string;
  Architecture: string;
}

const imageId = /^sha256:[0-9a-f]{64}$/;
const timeoutMs = 60_000;

const missingImage =
  'ローカルの Docker に指定イメージがありません。ほかのイメージでは代用しません。運用者が、登録した名前のイメージを取得または構築してから再試行してください。登録した名前が違うなら、運用設定を直して再起動し、新しく依頼してください';
const unavailable =
  'ローカルの Docker でイメージを確認できません。Docker の導入、起動状態、権限を確認してください';

// The other variables of this process may hold secrets.
const inherited = [
  'HOME',
  'PATH',
  'TMPDIR',
  'USER',
  'XDG_CONFIG_HOME',
  'XDG_RUNTIME_DIR',
  'DOCKER_CONFIG',
  'DOCKER_CONTEXT',
  'DOCKER_HOST',
  'DOCKER_CERT_PATH',
  'DOCKER_TLS_VERIFY',
];

/**
 * Never pulls, tags or builds, so a missing image stays a decision of the
 * operator. Only Docker is asked. Any other backend gets the registry digest
 * from the settings, and this host needs no access to that registry.
 */
export const resolveImage: Images['resolve'] = async (backend, environment, signal) => {
  const problem = incompatibility(backend, environment);
  if (problem !== undefined) throw new Error(problem);
  const reference = environment.image;
  if (backend.kind !== 'docker') return { reference, id: reference };
  const { Id, Os, Architecture } = await inspectLocal(reference, signal);
  return { reference, id: Id, platform: `${Os}/${Architecture}` };
};

async function inspectLocal(reference: string, signal: AbortSignal | undefined): Promise<Description> {
  const args = ['image', 'inspect', '--format', '{{json .}}', reference];
  const options = { cwd: '/', env: dockerEnvironment(), timeoutMs, signal };
  const { stdout, stderr, code } = await run('docker', args, options).catch((error: unknown) => {
    throw inspectionError(error);
  });
  if (code !== 0) {
    throw new Error(isMissing(stderr.toString('utf8'), reference) ? missingImage : unavailable);
  }
  return parseDescription(stdout.toString('utf8'));
}

function dockerEnvironment(): NodeJS.ProcessEnv {
  // The diagnostics are matched in English.
  const env: NodeJS.ProcessEnv = { LC_ALL: 'C' };
  for (const name of inherited) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** A cancellation says nothing about the image, so it stays recognizable. */
function inspectionError(error: unknown): unknown {
  if (error instanceof ProcessError) {
    if (error.reason === 'cancelled') return error;
    if (error.reason === 'timeout') {
      return new Error('ローカルの Docker イメージの確認が時間切れになりました', { cause: error });
    }
  }
  return new Error(unavailable, { cause: error });
}

/** Any other failure of Docker does not mean that the image is absent. */
function isMissing(stderr: string, reference: string): boolean {
  const message = stderr.trim();
  return ['No such image', 'No such object'].some((text) => message.endsWith(`${text}: ${reference}`));
}

function parseDescription(output: string): Description {
  let value: unknown;
  try {
    value = parseJson(output);
  } catch {
    value = undefined;
  }
  if (!isDescription(value)) throw new Error('ローカルの Docker イメージ情報を確認できません');
  return value;
}

function isDescription(value: unknown): value is Description {
  if (typeof value !== 'object' || value === null) return false;
  const { Id, Os, Architecture } = value as Partial<Record<keyof Description, unknown>>;
  return (
    typeof Id === 'string' &&
    imageId.test(Id) &&
    typeof Os === 'string' &&
    Os !== '' &&
    typeof Architecture === 'string' &&
    Architecture !== ''
  );
}
