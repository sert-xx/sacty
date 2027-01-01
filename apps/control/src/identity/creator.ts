import { digest } from '@sacty/contracts/digest';
import type { Creator } from '@sacty/contracts/task';

import { AccessError } from './request.js';

/** The holder of the token on this machine. */
export const localCreator: Readonly<Creator> = {
  id: 'local',
  name: 'ローカル利用者',
  source: 'local',
};

/** Several people can hold this token, so the name must not suggest a person. */
export const serviceCreator: Readonly<Creator> = {
  id: 'shared-token',
  name: '共有トークン',
  source: 'service',
};

// OpenID Connect limits a subject to 255 ASCII characters.
const subjectPattern = /^[\x21-\x7e](?:[\x20-\x7e]{0,253}[\x21-\x7e])?$/;
const unsafeText = /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u;
const maxName = 200;

/**
 * Identifies a person by issuer and subject. The id is a hash, so that neither
 * is shown to others. The name is for display and can change at any time.
 */
export function oidcCreator(issuer: string, subjects: readonly string[], names: readonly string[]): Creator {
  const [subject = ''] = subjects;
  const [name = ''] = names;
  if (subjects.length !== 1 || names.length > 1 || !subjectPattern.test(subject)) {
    throw unidentified();
  }
  const id = digest({ issuer, subject });
  return { id, name: displayName(name) || `利用者 ${id.slice(0, 8)}`, source: 'oidc' };
}

function displayName(header: string): string {
  let name: string;
  try {
    // Node reads each header byte as one character, but a name is sent as UTF-8.
    const bytes = Buffer.from(header, 'latin1');
    name = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
  } catch {
    throw unidentified();
  }
  if ([...name].length > maxName || unsafeText.test(name)) throw unidentified();
  return name;
}

function unidentified(): AccessError {
  return new AccessError(401, '利用者を確認できません。ログインし直してください');
}
