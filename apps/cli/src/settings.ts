import { callPort } from '@sacty/application/errors';
import { isRegistered } from '@sacty/application/projects';
import { loadSettings } from '@sacty/bootstrap/settings';
import type { StartOptions } from '@sacty/bootstrap/start';
import { recipientsOf } from '@sacty/domain/recipients';
import { createContexts } from '@sacty/integrations/contextgit';

import { formatJson, type OutputContext } from './command.js';
import { invalid } from './extra/arguments.js';
import { row, terminalText } from './extra/output.js';
import { recipientLines } from './show/recipients.js';

/** Where the settings and the registered projects come from. */
export interface SettingsPlace {
  paths: StartOptions;
  env: NodeJS.ProcessEnv;
}

/**
 * Composes all guidance, but neither opens the journal nor resolves a secret.
 * Every registration that cannot be used is listed before the command fails.
 */
export async function checkSettings(
  { env, paths }: SettingsPlace,
  { json, signal, write }: OutputContext,
): Promise<void> {
  const { config, notices, problems } = await callPort(() => loadSettings(paths, env), signal);
  const names = Object.keys(config.contexts ?? {});
  const loaded = await callPort(() => createContexts().load(config, names, {}, signal), signal);
  const [projects, registrations, backends, agents] = [
    config.projects,
    config.registrations ?? {},
    config.backends ?? {},
    config.agents,
  ].map((entries) => Object.keys(entries).length);
  const recipients = recipientsOf(config);
  if (json) {
    const contexts = Object.fromEntries(Object.entries(loaded).map(([name, { digest }]) => [name, digest]));
    const counts = { projects, registrations, contexts, backends, agents };
    // Absent as in the settings, so that the output stays the same without the permission.
    write(formatJson({ ...counts, recipients, pr_first: config.pr_first, problems, notices }));
  } else {
    const counts = `対象 ${projects} / 規約 ${names.length} / 実行先 ${backends} / 担当 ${agents}`;
    const lines = [`設定を確認しました。${counts}`, ...recipientLines(recipients)];
    if (agents > 0 && recipients.length === 0) {
      lines.push(row('AI の送信先', 'なし', 'デモ応答だけを使う設定です'));
    }
    if (config.pr_first?.length) {
      lines.push(
        row('PR 方式の公開先', config.pr_first.join('、')),
        '  新しい実装の依頼は、検証と内部の判断を通過すると、差分の承認を待たずにドラフト PR を作成します。',
      );
    }
    // Nothing here has read the repositories, so it must not look as if they were fine.
    if (registrations > 0) {
      lines.push(`登録 ${registrations}（Git の内容は未確認）`, '内容の確認　projects 名前');
    }
    lines.push(...problems.map((text) => row('不備', text)), ...notices.map((text) => row('案内', text)));
    write(terminalText(`${lines.join('\n')}\n`));
  }
  if (problems.length > 0) {
    throw invalid(`使えない登録が ${problems.length} 件あります。表示した理由を確認して直してください`);
  }
}

/** Without a project, only the guidance that every project shares is included. */
export async function showGuidance(
  args: readonly string[],
  { env, paths }: SettingsPlace,
  { signal, write }: OutputContext,
): Promise<void> {
  if (args.length > 1) throw invalid('context の引数が多すぎます');
  const { config } = await callPort(() => loadSettings(paths, env), signal);
  const name = args[0] ?? config.defaults.context;
  if (!Object.hasOwn(config.contexts ?? {}, name)) {
    if (isRegistered(config, name)) {
      throw invalid(`登録したプロジェクトの規約は projects ${name} -context で確認できます`);
    }
    throw invalid('規約が見つかりません。設定の contexts にある名前を指定してください');
  }
  const loaded = await callPort(() => createContexts().load(config, [name], {}, signal), signal);
  const { digest, stages, versions = [] } = loaded[name];
  write(formatJson({ context: name, digest, stages, versions }));
}
