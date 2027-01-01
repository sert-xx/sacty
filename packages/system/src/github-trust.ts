import { existsSync } from 'node:fs';
import { enterpriseHost } from '@sacty/contracts/github';

/** Operator-installed public CA bundle, outside every working copy and agent home. */
export function githubTrust(host: string): NodeJS.ProcessEnv {
  if (host === 'github.com') return {};
  if (!enterpriseHost(host)) throw new Error('GitHub Enterprise Server の接続先が不正です');
  const bundle = '/etc/sacty/github/' + host + '.crt';
  return existsSync(bundle) ? { SSL_CERT_FILE: bundle, GIT_SSL_CAINFO: bundle } : {};
}
