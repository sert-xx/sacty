import { parseArgs } from 'node:util';

import { ApplicationError } from '@sacty/application/errors';
import type { PathOptions } from '@sacty/bootstrap/start';

import type { AccessOptions } from './access.js';

export interface ControlArguments extends AccessOptions {
  /** As given. The environment and the defaults still have to be applied. */
  paths: PathOptions;
  help: boolean;
}

export const usage = `sacty-control [-config sacty-v2.yaml] [-state DIR] [-driver sqlite|postgres|mysql] [-dsn-ref env:NAME] [serve の指定]

  -config         運用設定のファイル。省略時は sacty-v2.yaml、なければ手元の Docker を使う既定の設定
  -state          履歴と成果の保存先（SACTY_V2_STATE）
  -driver         設定ファイルの代わりに使う DB の種類（SACTY_V2_DB_DRIVER）
  -dsn-ref        DB 接続文字列の参照（SACTY_V2_DSN_REF）
  -listen         待ち受け先。省略時は 127.0.0.1:4780（SACTY_V2_LISTEN）
  -token-ref      固定の接続トークンの参照。省略時は起動ごとに生成（SACTY_V2_ACCESS_REF）
  -public-origin  信頼済みの HTTPS 入口のオリジン（SACTY_V2_PUBLIC_ORIGIN）
  -admin-ref      Git への提案に使う管理用トークンの参照（SACTY_V2_ADMIN_REF）

プロジェクトの登録は ~/.sacty/config.yaml、SACTY_CONFIG のファイル、SACTY_PROJECTS_JSON のどれか 1 つから読みます。`;

/**
 * Takes the same options as the serve command of the main program. The name of
 * that command may be present, so that one argument list fits both programs.
 * As for the paths, an empty value counts as not given.
 */
export function parseArguments(args: readonly string[], env: NodeJS.ProcessEnv): ControlArguments {
  const { values, positionals } = parse(args);
  if (positionals.length > 1 || (positionals[0] ?? 'serve') !== 'serve') throw invalid();
  return {
    paths: {
      config: values.config,
      state: values.state,
      driver: values.driver,
      dsn: values['dsn-ref'],
    },
    listen: values.listen || env.SACTY_V2_LISTEN || '127.0.0.1:4780',
    origin: values['public-origin'] || env.SACTY_V2_PUBLIC_ORIGIN || '',
    tokenRef: values['token-ref'] || env.SACTY_V2_ACCESS_REF || '',
    adminRef: values['admin-ref'] || env.SACTY_V2_ADMIN_REF || '',
    help: values.help,
  };
}

function parse(args: readonly string[]) {
  try {
    return parseArgs({
      // Options have one hyphen here, but two for parseArgs.
      args: args.map((arg) => arg.replace(/^-(?=[a-z])/, '--')),
      allowPositionals: true,
      options: {
        config: { type: 'string' },
        state: { type: 'string' },
        driver: { type: 'string' },
        'dsn-ref': { type: 'string' },
        listen: { type: 'string' },
        'public-origin': { type: 'string' },
        'token-ref': { type: 'string' },
        'admin-ref': { type: 'string' },
        help: { type: 'boolean', default: false },
      },
    });
  } catch {
    // The cause can repeat an argument.
    throw invalid();
  }
}

function invalid(): ApplicationError {
  return new ApplicationError('invalid', 'serve の引数が不正です。-help で使い方を確認してください');
}
