import path from 'node:path';

/** @type {import('next').NextConfig} */
const config = {
  // out/ に静的ファイルを書き出す。配信は制御プロセスが行う。
  output: 'export',
  // 画面に入った依存を調べ、利用条件を付けるために使う。書き出しの最後に取り除く。
  productionBrowserSourceMaps: true,
  // 依存は npm workspaces のルートに入る。さらに上位のロックファイルを起点にしない。
  turbopack: { root: path.resolve(import.meta.dirname, '../..') },
};

export default config;
