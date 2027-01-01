/** One operator-owned registration. There is no route for creating pages or forwarding HTTP. */
import type { Pages } from '@sacty/application/ports/pages';
import { validatePageTarget } from '@sacty/config/load';
import type { PageTarget } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import { PageError } from '../pages.js';
import {
  checkedDocument,
  describe,
  failure,
  hash,
  isCommand,
  registered,
  revision,
  success,
  type Address,
  type Answer,
  type Baseline,
  type Command,
  type Endpoint,
} from './contract.js';

export interface Registration extends Baseline {
  connection: string;
  target: PageTarget;
}

export function address({ connection, previous, original, target }: Registration): Address {
  validatePageTarget(target);
  const { space, parent, title } = target;
  const site = target.mock_url || target.site;
  if (
    !registered(connection) ||
    target.provider !== 'confluence' ||
    !checkedDocument(original) ||
    original.title !== title ||
    previous.text_hash !== digest(original) ||
    !hash(previous.body_hash) ||
    !/^[0-9a-f]{20}$/.test(previous.edition) ||
    !/^[1-9][0-9]{0,18}$/.test(previous.id) ||
    previous.id === parent ||
    !/^[1-9][0-9]*$/.test(previous.version) ||
    !Number.isSafeInteger(Number(previous.version) + 1) ||
    previous.url !== site + '/wiki/pages/viewpage.action?pageId=' + previous.id
  )
    throw new Error('前回の受領記録と接続先を確認してください');
  return { connection, site, space, parent, title, page: previous.id };
}

/** The proxy never accepts an operator's target or a replacement baseline from its caller. */
export function confluence(input: Registration, pages: Pages): Endpoint {
  const registration = structuredClone(input);
  const info = describe(address(registration));
  const { target, previous, original } = registration;
  const base = revision(previous);
  // Concurrent calls are serialized by the service's page version, not by the identity of the agent.
  // Never conclude that a write is absent while this process is sending it.
  let writing: string | undefined;

  async function invoke(command: Command, reconcile: boolean): Promise<Answer> {
    if (
      !isCommand(command) ||
      command.connection !== info.connection ||
      command.destination !== info.destination ||
      command.base !== base ||
      (command.document && command.document.title !== target.title) ||
      (reconcile && command.action !== 'replace')
    )
      return failure(command, 'mismatch');
    if (writing) return failure(command, writing === digest(command) || reconcile ? 'unknown' : 'not_sent');
    const page = pages.prepare(target, command.document ?? original, previous, digest(command));
    if (
      !page.previous ||
      page.action === 'create' ||
      digest(page.document) !== digest(command.document ?? original)
    )
      return failure(command, 'rejected');
    if (reconcile && page.action !== 'verify') {
      try {
        return success(command, await pages.reconcile(target, page, previous.id));
      } catch {
        try {
          const { changed } = await pages.confirmUnwritten(target, page, previous.id);
          if (!changed && !writing) return failure(command, 'not_applied');
        } catch {
          // A failed lookup cannot establish that no change was applied.
        }
        return failure(command, 'unknown');
      }
    }
    const writes = page.action === 'update';
    if (writes) writing = digest(command);
    try {
      if (command.action === 'inspect' && pages.restored)
        return success(command, await pages.restored(target, page));
      // The existing publisher checks the current parent, version, body hash and draft first.
      return success(command, await pages.apply(target, page));
    } catch (error) {
      if (error instanceof PageError) {
        if (error.accessDenied || error.code === 'secret') return failure(command, 'denied');
        if (error.code === 'changed') {
          // A delayed first PUT may have reached the service just before an explicit retry.
          if (writes) {
            try {
              return success(command, await pages.reconcile(target, page, previous.id));
            } catch {
              // A draft, moved page or explicit version rejection is a conflict.
              // An unavailable read cannot disprove a delayed PUT.
              try {
                await pages.confirmUnwritten(target, page, previous.id);
              } catch (lookup) {
                if (!(lookup instanceof PageError && lookup.code === 'changed'))
                  return failure(command, 'unknown');
              }
            }
          }
          return failure(command, 'conflict');
        }
        if (error.code === 'rejected') return failure(command, 'rejected');
        if (error.code === 'unreachable' || error.code === 'unreadable') return failure(command, 'not_sent');
      }
      return failure(command, writes ? 'unknown' : 'not_sent');
    } finally {
      if (writes) writing = undefined;
    }
  }
  return { describe: () => structuredClone(info), invoke };
}
