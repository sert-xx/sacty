import type { Credential, Result } from '@sacty/contracts/job';
import { fileData } from '@sacty/system/worktree';

import { isRecord } from '../sources/query.js';

/** Also looks into the decoded files, because their encoding hides the text. */
export function containsCredential(result: Result, credential: Credential | undefined): boolean {
  if (credential === undefined) return false;
  const text = JSON.stringify(result);
  const contents = Object.values(result.changes ?? {})
    .filter((file) => file !== null)
    .map(fileData);
  return secrets(credential).some((secret) => {
    const escaped = JSON.stringify(secret).slice(1, -1);
    const encoded = Buffer.from(secret).toString('base64');
    if (text.includes(escaped) || text.includes(encoded)) return true;
    return contents.some((data) => data.includes(secret) || data.includes(encoded));
  });
}

function secrets({ mode, value }: Credential): string[] {
  const tokens = mode === 'subscription' ? loginTokens(value) : [];
  return [value, ...tokens].filter((secret) => secret !== '');
}

/** A login can hold several tokens, and each of them is a secret of its own. */
function loginTokens(value: string): string[] {
  let login: unknown;
  try {
    login = JSON.parse(value);
  } catch {
    // The value itself is the token.
    return [];
  }
  if (!isRecord(login)) return [];
  const tokens: unknown[] = isRecord(login.tokens) ? Object.values(login.tokens) : [];
  return [...tokens, login.OPENAI_API_KEY].filter((token) => typeof token === 'string');
}
