import { gzipSync } from 'node:zlib';

export interface Entry {
  /** / で区切る、展開先からの位置。 */
  path: string;
  data: Uint8Array;
  executable: boolean;
}

const block = 512;

/**
 * 通常のファイルだけを tar.gz にまとめる。OS の tar は、作った人の利用者名や
 * 拡張属性を書き込み、それを止める指定も OS ごとに違うため使わない。
 */
export function archive(entries: readonly Entry[], modified: number): Buffer {
  const parts = entries.flatMap(({ path, data, executable }) => [
    header(path, data.length, executable ? 0o755 : 0o644, modified),
    data,
    Buffer.alloc(-data.length & (block - 1)),
  ]);
  return gzipSync(Buffer.concat([...parts, Buffer.alloc(block * 2)]), { level: 9 });
}

/** POSIX の ustar 形式。所有者は常に 0 で、名前を書かない。 */
function header(path: string, size: number, mode: number, modified: number): Buffer {
  const [prefix, name] = split(path);
  const result = Buffer.alloc(block);
  const octal = (value: number, offset: number, digits: number): void => {
    result.write(value.toString(8).padStart(digits, '0'), offset);
  };
  result.write(name, 0);
  octal(mode, 100, 7);
  octal(0, 108, 7);
  octal(0, 116, 7);
  octal(size, 124, 11);
  octal(modified, 136, 11);
  result.fill(' ', 148, 156);
  result.write('0', 156);
  result.write('ustar\x0000', 257);
  result.write(prefix, 345);
  // 検査値の欄を空白とみなして数え、その後で書き込む。
  const sum = result.reduce((total, byte) => total + byte, 0);
  octal(sum, 148, 6);
  result[154] = 0;
  return result;
}

/** 名前の欄に入る 100 バイトを超える分を、手前の欄へ分ける。 */
function split(path: string): [prefix: string, name: string] {
  if (!/^[\x20-\x7e]+$/.test(path)) throw new Error(`配布物のファイル名に使えない文字があります: ${path}`);
  if (path.length <= 100) return ['', path];
  const cut = path.indexOf('/', path.length - 101);
  if (cut < 1 || cut > 155) throw new Error(`配布物に入れるにはファイル名が長すぎます: ${path}`);
  return [path.slice(0, cut), path.slice(cut + 1)];
}
