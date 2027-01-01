import { sameRepository } from '@sacty/contracts/git-url';
import type { PageLedger } from '@sacty/contracts/task';

/** Confirm the resource owner. Only a confirmed claim can durably adopt the Git origin. */
export function ownedLedger(ledger: PageLedger, project: string, origin?: string): PageLedger | undefined {
  if (ledger.project !== project) return;
  if (ledger.origin === origin) return ledger;
  if (!origin || (ledger.origin ? !sameRepository(ledger.origin, origin) : ledger.pending !== undefined))
    return;
  return { ...ledger, origin };
}
