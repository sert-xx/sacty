import type { Creator } from '@sacty/contracts/task';

import { ApplicationError } from './errors.js';

/**
 * The person as a record of an operation keeps them. Copies only what identifies
 * them, so that nothing else that a caller knows about the login is ever stored.
 */
export function identified({ id, name, source }: Creator): Creator {
  if (!id || !source) {
    throw new ApplicationError('invalid', '操作した人を確認できません。認証の状態を確認してください');
  }
  return { id, name, source };
}
