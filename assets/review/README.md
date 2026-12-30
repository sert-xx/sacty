# 観点別レビューの資料

[観点別レビュー](../../docs/viewpoint-review.md)が Codex に渡す、担当の手順と観点ごとの確認項目です。旧版の取得や起動なしで使えるように同梱しています。

## 出典

- 元版は Sacty v1.31.0、コミット [`5866ed7630616713539c4555ccb4b16f63fca3b8`](https://github.com/sert-xx/sacty/tree/5866ed7630616713539c4555ccb4b16f63fca3b8/apps/daemon/default-context/skills/review) の `apps/daemon/default-context/skills/review` です。
- 著作権は Copyright (c) 2026 sert-xx、利用条件は [MIT License](../../LICENSE) です。再配布するときは LICENSE も含めてください。
- この README を除く 30 ファイルは原文のまま使います。

## 含めるもの

| ファイル | 必要な理由 |
|---|---|
| `review-dispatch/references/viewpoints.md` | 観点の名前と、見るもの・見ないものを担当に渡す |
| `review-dispatch/references/aggregation.md` | 元版の集約基準。読み込み時の必須ファイルで、使った資料の識別値にも含める。既定の選別は `docker/review/filter.mjs` の基準で行う |
| `review-execution/SKILL.md` | 担当の手順、重要度、出力形式を渡す |
| `review-execution/references/` の 27 ファイル | C-1〜C-18、U-1〜U-6、X-1〜X-3 の確認項目。担当には自分の 1 ファイルだけを渡す |

原文は、ここにない資料も参照します。レビュー全体の進め方（`pr-review.md`、`self-review.md` など）、設計書の D、リポジトリのレビュー用スキルの R、文章のスキル `writing` です。この機能では使わないため、含めていません。担当はファイルを開けず、渡された本文だけを読みます。

## 更新するとき

元版のコミットを決めて 30 ファイルをまとめて置き換え、上の出典を直します。個別に書き換えないでください。その後、次の試験を実行します。

```sh
node --test .tools/web/review.test.mjs
```
