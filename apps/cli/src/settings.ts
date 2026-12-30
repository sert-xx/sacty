import { callPort } from '@sacty/application/errors';
import { loadConfig } from '@sacty/config/load';
import { createContexts } from '@sacty/integrations/contextgit';

import { formatJson, type OutputContext } from './command.js';
import { invalid } from './extra/arguments.js';

/** Composes all guidance, but neither opens the journal nor resolves a secret. */
export async function checkSettings(
  args: readonly string[],
  file: string,
  { json, signal, write }: OutputContext,
): Promise<void> {
  if (args.length > 0) throw invalid('check に引数は指定できません');
  const config = await callPort(() => loadConfig(file), signal);
  const names = Object.keys(config.contexts ?? {});
  const loaded = await callPort(() => createContexts().load(config, names, {}, signal), signal);
  const [projects, backends, agents] = [config.projects, config.backends ?? {}, config.agents].map(
    (entries) => Object.keys(entries).length,
  );
  if (json) {
    const contexts = Object.fromEntries(Object.entries(loaded).map(([name, { digest }]) => [name, digest]));
    write(formatJson({ projects, contexts, backends, agents }));
    return;
  }
  const counts = `対象 ${projects} / 規約 ${names.length} / 実行先 ${backends} / 担当 ${agents}`;
  write(`設定を確認しました。${counts}\n`);
}

/** Without a project, only the guidance that every project shares is included. */
export async function showGuidance(
  args: readonly string[],
  file: string,
  { signal, write }: OutputContext,
): Promise<void> {
  if (args.length > 1) throw invalid('context の引数が多すぎます');
  const config = await callPort(() => loadConfig(file), signal);
  const name = args[0] ?? config.defaults.context;
  if (!Object.hasOwn(config.contexts ?? {}, name)) {
    throw invalid('規約が見つかりません。設定の contexts にある名前を指定してください');
  }
  const loaded = await callPort(() => createContexts().load(config, [name], {}, signal), signal);
  const { digest, stages, versions = [] } = loaded[name];
  write(formatJson({ context: name, digest, stages, versions }));
}
