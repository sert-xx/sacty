import { parseArgs } from 'node:util';

import { localhost } from '@sacty/config/secrets';

export interface BridgeArguments {
  config: string;
  /** The Docker or Kubernetes backend to serve. */
  backend: string;
  /** A reference, never the token itself. */
  tokenRef: string;
  address: { host: string; port: number };
  help: boolean;
}

export const bridgeUsage = `sacty-manager [-config sacty-v2.yaml] bridge -backend NAME [-token-ref REF] [-listen HOST:PORT]

  -config     設定ファイル
  -backend    処理を任せる Docker または Kubernetes の実行先（workspace: task は指定不可）
  -token-ref  24文字以上の専用トークンの参照（既定は env:SACTY_V2_BRIDGE_TOKEN）
  -listen     待ち受けるループバックアドレス（既定は 127.0.0.1:4781）`;

const invalidArguments = 'bridge の引数が不正です。bridge -help で使い方を確認してください';

/**
 * Only the settings file can come before the command. A backend that is called
 * bridge therefore never starts one.
 */
export function isBridge(args: readonly string[]): boolean {
  const [first = ''] = args;
  const at = /^--?config$/.test(first) ? 2 : /^--?config=/.test(first) ? 1 : 0;
  return args[at] === 'bridge';
}

export function parseBridgeArguments(args: readonly string[]): BridgeArguments {
  const { values, positionals } = parse(args);
  if (positionals.length !== 1 || positionals[0] !== 'bridge') throw new Error(invalidArguments);
  return {
    config: values.config,
    backend: values.backend,
    tokenRef: values['token-ref'],
    address: loopbackAddress(values.listen),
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
        'token-ref': { type: 'string', default: 'env:SACTY_V2_BRIDGE_TOKEN' },
        listen: { type: 'string', default: '127.0.0.1:4781' },
        help: { type: 'boolean', default: false },
        h: { type: 'boolean', default: false },
      },
    });
  } catch {
    throw new Error(invalidArguments);
  }
}

/** The result is always a literal address. Looking up a name could lead to another host. */
function loopbackAddress(text: string): BridgeArguments['address'] {
  const [, ipv6, name = '', digits = ''] = /^(?:\[([0-9a-f:]+)\]|([0-9a-z.]+)):([0-9]{1,5})$/.exec(text) ?? [];
  const host = ipv6 ?? (name === 'localhost' ? '127.0.0.1' : name);
  const port = Number(digits);
  if (!localhost(host) || port > 65_535) {
    throw new Error('待ち受け先にはループバックアドレスとポートを指定してください');
  }
  return { host, port };
}
