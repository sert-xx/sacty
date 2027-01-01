import { parseArgs } from 'node:util';

export interface ManagerArguments {
  config: string;
  /** The Docker or Kubernetes backend to manage. */
  backend: string;
  /** The name that the controller uses for this manager. */
  as: string;
  publish: boolean;
  /** Undefined without a startup check. */
  healthPort: number | undefined;
  help: boolean;
}

export const usage = `sacty-manager [-config sacty-v2.yaml] -backend NAME [-as manager] [-publish] [-health-port N]

  -config       設定ファイル
  -backend      管理する Docker または Kubernetes の実行先
  -as           統括から見た Manager の名前
  -publish      この Manager からのドラフト PR の作成と更新を許可
                （PR 方式は合格後に自動、以前の方式は差分の承認後）
                SACTY_CONFIG か SACTY_PROJECTS_JSON で登録した Git があれば、
                その repositories.yaml に branch まで書いた対象も公開先に加える
  -health-port  Kubernetes Manager の起動確認だけを返す別ポート（1024〜65535）

コンテナ実行 API は sacty-manager [-config sacty-v2.yaml] bridge で起動します。
指定方法は sacty-manager bridge -help で確認できます。`;

const invalidArguments = 'manager の引数が不正です。-help で使い方を確認してください';

/**
 * Takes the same options as the manager command of the main program. The name of
 * that command may be present, so that one argument list fits both programs.
 */
export function parseArguments(args: readonly string[]): ManagerArguments {
  const { values, positionals } = parse(args);
  if (positionals.length > 1 || (positionals[0] ?? 'manager') !== 'manager') {
    throw new Error(invalidArguments);
  }
  return {
    config: values.config,
    backend: values.backend,
    as: values.as,
    publish: values.publish,
    healthPort: healthPort(values['health-port']),
    help: values.help || values.h,
  };
}

function parse(args: readonly string[]) {
  try {
    return parseArgs({
      // Options have one hyphen here, but two for parseArgs.
      args: args.map((arg) => arg.replace(/^-(?=[a-z])/, '--')),
      allowPositionals: true,
      options: {
        config: { type: 'string', default: 'sacty-v2.yaml' },
        backend: { type: 'string', default: '' },
        as: { type: 'string', default: 'manager' },
        publish: { type: 'boolean', default: false },
        'health-port': { type: 'string', default: '0' },
        help: { type: 'boolean', default: false },
        h: { type: 'boolean', default: false },
      },
    });
  } catch {
    throw new Error(invalidArguments);
  }
}

function healthPort(text: string): number | undefined {
  const port = /^[0-9]{1,5}$/.test(text) ? Number(text) : -1;
  if (port === 0) return undefined;
  if (port < 1024 || port > 65_535) {
    throw new Error('起動確認には 1024〜65535 のポートを指定してください');
  }
  return port;
}
