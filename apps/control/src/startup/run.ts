import type { RequestListener } from 'node:http';

import { ApplicationError, callPort, describeFailure } from '@sacty/application/errors';
import { permitsRegisteredDrafts } from '@sacty/application/permission';
import type { Service } from '@sacty/application/service';
import type { OpenedConsole, StartOptions } from '@sacty/bootstrap/start';
import type { Secrets } from '@sacty/config/secrets';

import type { HandlerOptions } from '../http.js';
import { createCatalog } from '../http/catalog.js';
import { type Access, type AccessOptions, checkLoopback, resolveAccess } from './access.js';
import { trackCalls } from './calls.js';
import { createListener } from './listener.js';

export interface ControlOptions extends AccessOptions {
  paths: StartOptions;
  /** The directory with the files of the console. */
  webRoot: string;
}

/** What the start is assembled from. */
export interface Parts {
  env: NodeJS.ProcessEnv;
  secret: Secrets;
  openService: (options: StartOptions, signal?: AbortSignal) => Promise<OpenedConsole>;
  createHandler: (options: HandlerOptions) => RequestListener;
  info: (line: string) => void;
}

// Together shorter than the ten seconds that a container usually has to stop.
const replyMs = 8_000;
const recordMs = 1_000;

/** Serves the console and moves the tasks forward until the signal is aborted. */
export async function runControl(options: ControlOptions, signal: AbortSignal, parts: Parts): Promise<void> {
  // Checked before the journal is opened, so that a mistake leaves no trace.
  // Ctrl+C also ends the program that asks for a secret, which is no failure.
  const access = await callPort(() => resolveAccess(options, parts.env, parts.secret), signal);
  const opened = await parts.openService(options.paths, signal);
  try {
    if (access.mode !== 'local') await checkShared(opened.service, signal);
    await serve(opened, access, options.webRoot, signal, parts);
  } finally {
    await opened.close();
  }
}

/** Whether the error only says that the signal was followed. */
export function isInterruption(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted && describeFailure(error).kind === 'timeout';
}

async function serve(
  { notices = [], service, automaticWork }: OpenedConsole,
  access: Access,
  webRoot: string,
  signal: AbortSignal,
  { createHandler, info }: Parts,
): Promise<void> {
  const halt = new AbortController();
  const stop = AbortSignal.any([signal, halt.signal]);
  const calls = trackCalls(service);
  const ready = (): boolean => !stop.aborted;
  // Reads the files of the console, whose absence has to be explained.
  const handler = await callPort(async () =>
    createHandler({ service: calls.target, gate: access.gate, webRoot, ready }),
  );
  const listener = createListener(handler);
  let working: Promise<void> = Promise.resolve();
  try {
    const drafts = await describeDrafts(service, signal);
    signal.throwIfAborted();
    // Before any work, so that a second start on the same port changes nothing.
    const bound = await listener.listen(access.address);
    // A name such as localhost can lead to another address.
    if (access.mode !== 'service') checkLoopback(bound.host);
    info(`Sacty ${access.url(bound)}`);
    for (const notice of [...notices, ...drafts]) info(notice);
    if (!automaticWork) {
      info(
        '運用設定がないためタスクの自動処理は停止しています。sacty-v2.yaml がある場所で起動するか、-config で指定してください',
      );
      await Promise.race([listener.failed, aborted(stop)]);
      return;
    }
    working = work(service, stop);
    await Promise.race([working, listener.failed, aborted(stop)]);
  } finally {
    // Without its other half, each half would look alive but be of no use.
    halt.abort();
    const replies = listener.close(replyMs).then(() => calls.settle(recordMs));
    await Promise.allSettled([working, replies]);
  }
  await working;
}

/**
 * Nobody is asked before such a draft, so the log of every start tells where one
 * can appear. The targets of registered projects are only known from Git.
 */
async function describeDrafts(service: Service, signal: AbortSignal): Promise<string[]> {
  const { config } = await service.current(signal);
  const { projects, registered } = createCatalog(config, false);
  const places = Object.entries(projects).flatMap(([name, { github, pr_first: drafts }]) =>
    drafts === true ? [`${name} → ${github}`] : [],
  );
  if (registered !== undefined && permitsRegisteredDrafts({ config })) {
    places.push('登録したプロジェクトの GitHub の作業対象');
  }
  if (places.length === 0) return [];
  return [
    `新しい開発の依頼では、検証と内部の判断を通過すると、差分の承認を待たずにドラフト PR を自動で作成します。公開先は ${places.join('、')} です`,
  ];
}

async function work(service: Service, signal: AbortSignal): Promise<void> {
  try {
    await service.work(false, signal);
  } catch (error) {
    if (isInterruption(error, signal)) return;
    throw error;
  }
  if (!signal.aborted) {
    throw new ApplicationError('external', '依頼を進める処理が止まりました。起動し直してください');
  }
}

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

/** During an update, two instances run for a while. Only a shared database keeps them apart. */
async function checkShared(service: Service, signal: AbortSignal): Promise<void> {
  const { config } = await service.current(signal);
  if (!config.database?.dsn) {
    throw new ApplicationError(
      'invalid',
      'HTTPS で公開するには、設定の database か -driver と -dsn-ref で共有 DB を指定してください',
    );
  }
}
