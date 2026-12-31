# 在庫表示のテスト用リポジトリ

Sacty の動作確認に使う合成サンプルです。外部サービスや本物の在庫データには接続しません。

Node.js で `node --test` を実行します。初期状態では在庫不足のテストが 1 件失敗します。修正対象は `src/stock.mjs` の残数計算だけです。

## English

This is a synthetic sample for trying Sacty. It does not connect to external services or real stock data.

Run `node --test` with Node.js. At first, the one test about insufficient stock fails. The only thing to fix is the calculation of the remaining stock in `src/stock.mjs`.
