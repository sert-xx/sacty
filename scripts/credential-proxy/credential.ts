/** Host-side provisioning. An agent may name a service but can never supply a vault reference. */
import { systemSecret, type Secrets, validRef } from '@sacty/config/secrets';
import { registered } from './contract.js';

export async function provision(
  refs: ReadonlyMap<string, string>,
  name: string,
  deliver: (input: Uint8Array) => Promise<void>,
  resolve: Secrets = systemSecret,
): Promise<void> {
  const ref = refs.get(name);
  if (!registered(name) || !ref || !validRef(ref)) throw new Error('接続名に対応する認証設定がありません');
  let buffer: Buffer | undefined;
  try {
    const value = await resolve(ref);
    if (!/^[!-~]+$/.test(value) || value.length > 64 * 1024) throw new Error();
    buffer = Buffer.from(value);
    await deliver(buffer);
  } catch {
    // A failed unlock or pipe must not print a CLI message, the reference, or the value.
    throw new Error('認証情報の取得または受け渡しに失敗しました。ログイン状態を確認してください。');
  } finally {
    buffer?.fill(0);
  }
}
