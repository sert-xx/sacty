# 認証・規約・検証を設定する

[実 CLI 用の設定例](../examples/sacty-v2.yaml) をコピーして変更します。`-config` を省くと、作業ディレクトリの `sacty-v2.yaml` を読みます。プロジェクトを [Git の URL で登録する](settings.md#git-の-url-で登録する)場合は、`projects` を書かずに認証や実行先だけを設定できます。`version: 1` が必要で、未定義の項目や型の違いはエラーになります。設定内の相対パスの起点は YAML があるディレクトリです。

`check` は構文、設定間の参照と規約の合成を検査します。[Git の規約](context.md)を使う設定では、その取得も行います。秘密の取得、対象ブランチ、AI や実行先への接続は実行時に確認します。起動時の引数と環境変数、変更の反映は[運用設定を確認する](settings.md)にまとめています。

## 履歴と成果を保存する

省略時は `~/.sacty-v2` の SQLite を使います。設定ファイルを移動しても変わりません。場所は `-state` か `SACTY_V2_STATE` で指定できます。複数の統括で引き継ぐ場合だけ、空の専用データベースを用意して設定します。

最初の起動でテーブルと索引を作るため、その権限が必要です。次の範囲を検査し、ほかのデータや、保存形式の版が違う履歴が見つかると、内容を変えずに拒否します。形式の変換や別の DB からの移行は行いません。更新するときは、動いている版を停止し、バックアップを取ってください。

| 保存先 | 履歴を新しく作る前に検査する範囲 | 作った後の起動で検査する範囲 |
|---|---|---|
| SQLite | 状態ディレクトリの直下に、`sacty-v2.db` や別の SQLite ファイルがないか | `sacty-v2.db` と、SQLite がその隣に作るファイル |
| PostgreSQL | システム用を除く全スキーマに、表、ビュー、シーケンスがないか。拡張機能のものは除く | v2 の表と版。履歴が、接続で使うスキーマだけにあるか |
| MySQL | 接続先のデータベースに、表やビューがないか | v2 の表と版 |

**状態ディレクトリの全ファイルを検査するわけではありません。** サブディレクトリの中、ほかのファイルへのリンク、SQLite 以外のファイル、`sacty-v2.db.bak` のように `sacty-v2.db` で始まる別名のファイルは、あっても拒否の理由になりません。ほかの用途と共有せず、専用のディレクトリを使ってください。

[OIDC でログインする環境](oidc.md)と手元の環境では、設定ファイル、保存先、`SACTY_*` の環境変数を分けます。`SACTY_AUTH_MODE` や `SACTY_OIDC_ISSUER` が残ったシェルで `serve` を起動しても、手元用の接続には切り替わらず、OIDC の構成で起動するか、エラーで止まります。

PostgreSQL か MySQL を使う場合は、次のように設定します。

```yaml
database:
  driver: postgres    # または mysql
  dsn: env:SACTY_DB_DSN
```

起動時に `-driver` と `-dsn-ref`、または `SACTY_V2_DB_DRIVER` と `SACTY_V2_DSN_REF` を指定すると、この項目の代わりに使います。

`dsn` に書くのは[秘密の参照](#認証を選ぶ)だけです。接続文字列そのものを YAML に書くとエラーになります。参照先の値は次の形式にします。

| DB | 接続文字列 |
|---|---|
| PostgreSQL | `postgres://USER:PASSWORD@HOST:5432/DB`、または `host=HOST dbname=DB user=USER password=PASSWORD` |
| MySQL | `mysql://USER:PASSWORD@HOST:3306/DB`、`USER:PASSWORD@tcp(HOST:3306)/DB`、`USER:PASSWORD@unix(/path/to/mysql.sock)/DB` |

- 接続先、利用者、DB 名は必須です。不足分を環境変数から補わず、対応していない項目はエラーにします。
- PostgreSQL の `PGOPTIONS` は使いません。既定と違うスキーマに置くときは、作成済みのスキーマを、接続する利用者の `search_path` に `ALTER ROLE` で設定します。
- パスワードの記号は、URL 形式ではパーセントエンコードし、`tcp(…)` と `unix(…)` ではそのまま書きます。
- MySQL の文字コードは `utf8mb4` です。`max_allowed_packet` は、一度に送る項目の合計に、通信用の余裕 1 KiB を足した大きさ以上にします。合計には、圧縮後の成果 1 件や依頼 1 件の記録に加え、同時に送る ID や名前なども含みます。
- 余裕を含めて `max_allowed_packet` を超える内容は MySQL に送りません。受付時なら登録せず、実行中なら通常はその依頼だけを保留し、保存済みの成果を残して、必要な大きさを示します。DB の管理者が値を上げた後、`serve` と `work` を起動し直してください。変更前に開いた接続には、新しい値が反映されません。その後、保留した依頼は `retry` し、登録されなかった依頼は出し直します。既存の依頼の記録や保留の記録も入らないほど値が小さいと、保留にできず `serve` と `work` がエラーで止まります。この場合も、先に DB の値を上げてから起動し直します。

### DB との通信を保護する

TLS の既定は接続先で変わります。変えるときは、接続文字列に PostgreSQL なら `sslmode`、MySQL なら `tls` を加えます。

| 接続先 | PostgreSQL の既定 | MySQL の既定 |
|---|---|---|
| 別のホスト | `verify-full`。証明書とホスト名を検証 | `true`。証明書とホスト名を検証 |
| `localhost`、`127.0.0.1`、`::1` への TCP | `disable`。暗号化しない | `skip-verify`。暗号化するが、証明書を検証しない |
| Unix ソケット | TLS を使わない | TLS を使わない |

- **別のホストにある DB サーバーには、検証する既定のまま接続してください。** `sslmode=require` と `tls=skip-verify` は暗号化だけで、接続先が本物かを確かめません。
- PostgreSQL で独自の認証局を使う場合は `sslrootcert=/path/to/ca.pem` を加えます。MySQL の接続文字列に認証局の指定はなく、Node.js が信頼する認証局で検証します。
- ループバックの既定も接続先を検証しません。別のホストへの転送に使う場合は、転送する側で接続先を検証してください。
- MySQL はループバックの TCP でも TLS を使います。TLS が無効なサーバーにはつながりません。同じホストの中だけで使う場合に限り、`tls=false` を明示できます。
- 暗号化なしに黙って切り替わる `prefer`、`allow`、`preferred` は指定できません。

### 統括を交代する

統括は DB の時計を基準に交代します。同じプロジェクト設定、認証参照、Manager の接続先をそろえてください。`work -drain` は別の進行役がいるとエラーで終了します。常駐の `work` と `serve` は待機し、DB の応答が復旧すると同じ試行から続けます。別環境に切り替えるときは進行中の依頼を確認してから切り替えてください。

## 認証を選ぶ

次の表から選んだ認証方式を `providers.codex.auth` か `providers.claude.auth` に設定します。**`providers` に書いた接続先には、依頼、規約、対象のコードを送ることがあります。** 送ってよい接続先だけを書いてください。両方を書く前に[送る相手を決める](#送る相手を決める)を確認します。[担当とモデル](#担当とモデル)は接続先から決まります。

| CLI | mode | 指定する内容 |
|---|---|---|
| Claude Code | `subscription` | `claude setup-token` のトークンを指す `secret` |
| Claude Code | `api-key` | Anthropic API キーの `secret` |
| Claude Code | `bedrock` | Bedrock API キーの `secret`、`region` |
| Codex CLI | `subscription` | ChatGPT ログインの `auth_file`。省略時は `~/.codex/auth.json` |
| Codex CLI | `api-key` | OpenAI API キーの `secret` |
| Codex CLI | `bedrock` | Bedrock API キーの `secret`、`region`。`endpoint` は `runtime` または `mantle` |
| Codex CLI | `openai-compatible` | Responses API に対応した `base_url`、`secret` |

`secret` には**値を入れません**。書くのは次のどれかの参照です。取得できないときに、同じ CLI の別の方式や、登録していない認証は使いません。もう一方の CLI も登録してあれば、[その CLI が引き継ぎます](#送る相手を決める)。

| 参照 | 取得元 |
|---|---|
| `env:VARIABLE` | 起動時の環境変数 |
| `op://Vault/Item/field` | 1Password CLI。`OP_ACCOUNT` と `OP_SERVICE_ACCOUNT_TOKEN` を使える |
| `名前` だけ | macOS キーチェーンの、サービス `sacty` にある同名のアカウント |

キーチェーンのサービス `sacty` に既存の項目があっても、`名前` だけの参照を明示しない限り読みません。

Claude Code の対話ログインをホストから自動転送する仕組みはありません。Codex のファイル方式では、指定したログイン情報を実行ごとに一時ホームに配置します。キーチェーンのみのログイン、API キー入りの認証ファイル、リンクは対象外です。コンテナ内の更新結果はホストに戻さないため、期限切れ時は参照元を再認証し `retry` してください。

### 送る相手を決める

| `providers` に書くもの | 送る相手 | その CLI を使えないとき |
|---|---|---|
| `codex` だけ | Codex CLI の接続先だけ | 止まる。ほかへは送らない |
| `claude` だけ | Claude Code の接続先だけ | 止まる。ほかへは送らない |
| 両方 | 新しい依頼は Codex CLI の接続先から。引き継いだ後は Claude Code の接続先にも | [使えないと確認できた場合](guide.md#担当の-ai-を使えないとき)に、もう一方が同じ工程を続ける |

実際に受け取る相手は、認証方式で決まります。`subscription` と `api-key` は CLI の提供元（OpenAI か Anthropic）、`bedrock` は AWS、`openai-compatible` は `base_url` の運営者です。最後の方式は、依頼する人には「運用者が指定した OpenAI 互換の接続先」とだけ表示し、URL は出しません。

**アカウントにつないだ外部アプリ**　Codex CLI は、どの認証方式でも、アカウント側のアプリとプラグインの連携を無効にして起動します。有効にする設定はありません。作業用のシェル、資料の検索、スキルの補助には影響しません。

止めるのは CLI の連携機能で、**通信の遮断ではありません。** 次のことは保証しません。

- シェルのコマンドやスキルの補助が、外部と通信しないこと。CLI が、モデルの呼び出しのほかに提供元と通信しないこと。必要なら実行先の通信を制限してください。
- 組織の管理設定が連携を有効に固定しているときに、止まること。確実に避けるには、連携のないアカウントを使ってください。
- 標準と違う版の Codex CLI でも止まること。`CODEX_VERSION` を変えたら、その版の `codex features list` に `apps` と `plugins` があるかを確かめてください。

**画像生成**　Codex CLI の画像生成も、どの認証方式でも無効にして起動します。有効にする設定はありません。作った画像はパッチに入れられず、かかった料金も[換算](pricing.md)に含まれないためです。組織の管理設定が有効に固定しているときと、標準と違う版で止まることは保証しません。版を変えたら、同じ一覧で `image_generation` も確かめてください。

**担当の追加と CLI からの質問**　Codex CLI が自分で別の担当を起動する機能と、作業の途中で利用者に質問する機能も、どの認証方式でも無効にして起動します。有効にする設定はありません。担当とモデルは[内蔵の表](#担当とモデル)で決まり、人への質問は [Sacty の画面と CLI](guide.md#どこまで任せられるか) に出ます。止めるのは Codex CLI の機能だけで、シェルのコマンドから別の AI を起動することまでは防ぎません。組織の管理設定が有効に固定しているときと、標準と違う版でも無効になることは保証しません。

**1 社だけに送る場合**　その接続先だけを書きます。[設定例](../examples/sacty-v2.yaml)は Codex CLI だけを有効にしています。Claude Code だけを使う場合は次のとおりです。

```yaml
providers:
  claude:
    auth:
      mode: subscription
      secret: env:CLAUDE_CODE_OAUTH_TOKEN
```

**両方への送信を許可できる場合**　両方を書くと、片方が使えなくなっても作業を続けられます。

```yaml
providers:
  codex:
    auth:
      mode: subscription
  claude:
    auth:
      mode: subscription
      secret: env:CLAUDE_CODE_OAUTH_TOKEN
```

- 引き継ぐときは、依頼、規約、採用済みの差分、人の指摘と決定を、もう一方にも送ります。前の CLI の認証、会話、採用前の途中の作業は渡しません。
- 引き継ぐ前に、人への確認はありません。引き継いだ後は、直近に成功した側から使います。
- 設定例をコピーした手元のファイルも確認してください。両方が残っていれば、両方への送信を許可したことになります。
- **`providers` は、その運用設定を使うすべてのプロジェクトに効きます。** 片方にしか送れないプロジェクトがあれば、両方を書かないでください。分ける場合は、運用設定と[保存先](settings.md#起動時の指定)を別にして動かします。
- 設定した後は `check` の「AI の送信先」で確かめます。依頼する人は、[依頼する前の確認](settings.md#依頼する前に内容を確かめる)で同じ内容を見られます。
- 後から接続先を加えても、受付済みの依頼は送る相手を増やしません。新しい依頼も、加える前の送信先を確認して、画面か確認値付きの `create` で送ったものは受け付けず、確認し直してもらいます。ただし、`mode` が同じまま `base_url`、`region`、認証の参照などを変えても表示は変わらず、新しい依頼を受け付けます。送る相手、地域、契約が替わるときは、そのことを依頼する人に知らせてください。URL や参照名を伝える必要はありません。外すときは[止める順序](settings.md#許可を外すとき)と[変更の効き方](settings.md#変更の効き方)を確認してください。

### 記入例

```yaml
providers:
  codex:
    auth:
      mode: openai-compatible
      base_url: https://gateway.example.com/v1
      secret: op://Work/ModelGateway/token
```

`base_url` は HTTPS に限ります。HTTP を使えるのは、同じホストのループバックだけです。

`bedrock` と `openai-compatible` でも、接続先には[内蔵のモデル名](#担当とモデル)をそのまま送ります。その名前で呼び出せる接続先か、先に確認してください。

Codex の Bedrock Runtime では `/openai/v1` を使います。Mantle のときは `endpoint: mantle` と、対象モデルに合う `mantle_path` を指定します。`/openai/v1` が既定で、`/v1` も選択できます。[AWS の経路と対応モデル](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-responses-api.html) を確認してください。

## Git を使わずに相談する

統括を使う設定（既定）で、次のようなプロジェクトを `projects` に追加します。依頼文や同じプロジェクトの既存の成果から、調査や企画を依頼できます。Issue を取り込む場合だけ `github: owner/repository` も指定します。作業場所、テスト、変更範囲は指定できません。

```yaml
projects:
  product:
    source: notes
```

Git を使うプロジェクトでも相談時は実装やテストを行いません。担当にシェルは渡さず、相談中に変わったファイルは納品に入れません。編集用のツールの扱いは[信頼境界](../SECURITY.md#実行先と公開先)を確認してください。担当は選択した資料のテキストを検索できます。引用は Runtime が原文と照合し、仮説や解釈の妥当性は人が根拠とあわせて確認できます。

[案内の公開先を設定](pages.md#公開先の登録)すると、プロジェクトごとに許可した Confluence と Notion の親ページを選べます。

[点検の基準を登録](inspections.md)すると、依存関係や設定の確認だけを依頼できます。

## 送信と変更の範囲

リポジトリが大きい場合や他のサービスのコードを渡せない場合は、プロジェクトごとに読み取る範囲を絞ります。例えば次の設定で、担当は `src` と既存テストとパッケージの定義を読み、変更は `src` に限られます。

```yaml
projects:
  shop:
    path: ../shop
    branch: main
    source_paths: [src, test, package.json]
    allowed_paths: [src]
    checks: [[node, --test]]
```

- 読むのは対象ブランチのコミットにあるファイルです。未コミットの変更や未追跡のファイルは送りません。範囲内にリンクやサブモジュールがあると止まります。
- `source_paths` は Git のルートからの相対パスを 1〜64 件。ディレクトリは配下を含みます。ワイルドカードは展開しません。送れるファイルが 1 つもない指定があると止まります。全体を対象とする場合は項目を省きます。空欄、`null`、空の配列はエラーです。
- `allowed_paths` を省くと、送信範囲内の変更を許します。依頼の `-path` ではさらに狭められます。
- `.env` 系、鍵、認証ファイル、AI ツールの設定、`.sacty` などは、どの設定でも[名前で除外](../packages/domain/src/job/paths.ts)します。名前で判断するため、通常のソースに書かれた秘密は見つけられません。
- `.github/workflows`、`.github/actions`、`.gitmodules` は読めますが、どの設定でも変更できません。
- 提案・実装・テスト・レビューの対象は同じです。共通ライブラリやテスト用設定も必要に応じて選んでください。合格はその範囲と検証コマンドについての結果です。
- 小規模な提案とレビューでは、最初にファイル名を伝え、Claude Code のファイル操作を読み取りに絞ります。対象が 16 件、合計 64 KiB、ファイル名一覧 1 KiB のいずれかを超えると、一覧を渡さず検索も許可します。
- 上の条件を満たし、`source_paths` を明示している場合は、Claude Code のレビューと両 CLI の観測・総合判断で選んだファイルの全文を渡せます。全ファイルがテキストで合計 4 KiB 以内、JSON 化後 6 KiB 以内、スキル・参考資料・Markdown がなく、差分が 120 KiB 以内のときだけです。Claude Code のファイル操作や Codex CLI のシェルを無効にし、再探索を省きます。Codex CLI には編集用のツールが残ることがあります。担当が自分の一時コピーを編集しても差分は受け取りませんが、[判断を誤ることがあります](../SECURITY.md#実行先と公開先)。

**読み取る範囲を絞るとき**は、変更前の同じコミットで通常の検証と抜粋での検証を比べてください。失敗したテストと診断内容が一致するかを見ます。新しい仕様を検査するテストは変更前に失敗していても構いません。例えばモノレポでルートの `package.json` だけを渡し、対象パッケージの `package.json` を除くと、同じ版の lint でも判定が変わることがあります。対象パッケージの定義も読み取り範囲に含めてください。変更許可を広げる必要はありません。

### 手本になる実装を探す

「費用と同じように実行時間を出すとしたら、手本になる箇所と、確認すべき別の出力先を行番号付きで教えて」のように相談できます。候補を絞る道具を試すときだけ、上の例の `shop` に `discovery: true` を追加してください。

相談・計画・実装の担当が選択範囲のテキストを手元で検索します。画面の文言や識別子を手掛かりに、呼び出しや定義らしい行を優先します。候補だけで修正範囲は増えません。計画と実装では工程開始時の候補を示すため、変更後の状態は作業ファイルで確かめます。

標準では無効です。検索用の通信やサーバーは不要ですが、通常のモデル入力には読んだ抜粋が入ります。先に[統括・Manager・Runtime の版をそろえ](manager.md#版をそろえて更新する)てください。無効に戻すと次の工程から通常の探索に戻ります。受付時に無効だった依頼の途中では有効になりません。

## 工程と規約

### 担当とモデル

担当は内蔵のものだけです。モデルと推論の強さは、その工程で使う CLI から次の表で決まります。[両方を登録](#送る相手を決める)すると Codex CLI から始め、使えないと確認できた工程を Claude Code の同じ担当が引き継ぎます。引き継いでも、表にないモデルは指定しません。費用の計算に使う[単価](pricing.md)を変えても、担当とモデルは変わりません。

| 担当 | 受け持つ工程 | Codex CLI | Claude Code |
|---|---|---|---|
| `lead` | 相談、提案、総合判断 | `gpt-6.1-sol`（medium） | `claude-opus-5-6`（xhigh） |
| `gather` | 作業環境の選択。[登録した情報だけで決まらないとき](environments.md#環境の定義例)に限る | `gpt-6-luna`（medium） | `claude-sonnet-5-6`（medium） |
| `author` | 実装 | `gpt-6.1-terra`（medium） | `claude-sonnet-5-6`（medium） |
| `reviewer` | 観測、レビュー | `gpt-6.1-terra`（medium） | `claude-sonnet-5-6`（medium） |

正本は [builtin.ts](../packages/config/src/builtin.ts) です。同じモデルを使う担当どうしでも、作業場所と会話は共有しません。

**`agents` と、`defaults` の `agent`、`plan_agent`、`review_agent`、`orchestrator` は指定できません。** `model`、`reasoning_effort`、`max_turns` も同じです。値が空でもエラーで止まるので、項目ごと削除してください。

選べるのは、統括を使うかどうかだけです。省略すると使います。

| 項目 | 統括を使う（既定） | `defaults.orchestration: false` |
|---|---|---|
| 新しい依頼 | 調査・企画・開発提案などから進め方を選ぶ | 開発だけ。条件があれば実装し、なければ提案する |
| レビュー | 3 観点が独立に報告 | 選んだ観点がそれぞれ判定 |
| 完了の判定 | 統括が採否と理由を返す | 全観点の判定を規則で集約 |
| `max_files`、`max_lines` を省略 | 12 ファイル・追加削除計 400 行は注意の目安 | 同じ値が上限 |

`projects.<名前>.max_files` や `max_lines` に正数を明示すると、統括を使ってもその値が上限になります。上限が不要な場合は項目を外して新たに依頼します。どちらの設定でも実行先の[転送容量](guide.md#対象リポジトリ)と変更許可は超えられません。

Claude Code は 1 試行につき、実装は 24 ターン、ほかの工程は 12 ターンまでです。どちらの CLI にも、工程の制限時間 `defaults.timeout_seconds` と自動修正の回数 `defaults.max_reworks` が適用されます。

### 規約の層

[Git で規約を管理する](context.md)と、マージ済みの変更が次の依頼から反映されます。手元のファイルを使う場合は、次のように層を指定します。

```yaml
contexts:
  team:
    layers: [./contexts/shared, ./contexts/stock]
    stages:
      review: [./contexts/review]
  minimal:
    layers: [./contexts/shared]
```

- コミット内の `AGENTS.md` と `CLAUDE.md` はソースとして残ります。初期指示に自動追加せず、担当が明示的に読むことはできます。必ず適用したい規約は選択する層の `rules.md` に置いてください。
- 層は左から順に適用し、工程別の追加分を後で重ねます。`respond`（自然文での相談）、`plan`、`implement`、`review`（観測も共通）、`decide`（総合判断）を選べます。`verify` は設定済みのコマンドだけを実行します。
- 各層で `rules.md` を優先し、なければ `rules/*.md` をファイル名順で連結します。`skills/<名前>/SKILL.md` は必要なときだけ読み込める別ファイルとして渡します。
- 同名スキルは後の層が優先です。`context.yaml` の `locked.skills` で後続の削除・上書きを禁止し、`remove.skills` で保護されていない項目を除けます。[最小の例](../examples/contexts/shared/context.yaml)
- 工程当たりの上限は規約 32 KiB、スキルと資料を含めて 256 KiB、スキル 64 個。`sacty-v2 -config … context team` か、画面の **新しい依頼 → 実行の設定・変更範囲 → 選択した規約を確認** で内容を読めます。規約の変更は次の受付から反映されます。YAML 自体を変えたら[サービスを再起動](settings.md#変更して反映する)します。

## 実行イメージ

**イメージは運用者が事前に用意します。** 依頼の実行中に構築することはありません。プロジェクトの環境名と実行先を分けるには[作業環境の準備](environments.md)を参照してください。以下は基本のイメージを作る手順です。

`make image` は Docker サーバーと同じ CPU 向けに `sacty-v2-worker:dev` を作ります。Node.js 24.22 以降、npm、Docker が必要です。次の例は Linux amd64 用のローカルタグを作ります。arm64 用なら `ARCH=arm64` に変更します。レジストリへの送信はありません。

```sh
image=registry.example.com/team/sacty-v2-worker:v1-amd64
make image ARCH=amd64 WORKER_IMAGE="$image"
# 実行先と同じ CPU の Docker で、作成したイメージを起動して確認
docker run --rm --pull=never --network none --entrypoint codex "$image" --version
docker run --rm --pull=never --network none --entrypoint claude "$image" --version
```

[Dockerfile](../docker/Dockerfile) で Node のベースをダイジェストで、両 CLI をバージョンで指定します。更新時は `BASE_IMAGE`、`CODEX_VERSION`、`CLAUDE_VERSION` を見直し、対象 CPU のマシンで `make integration` を実行してください。異なる CPU 向けのビルドでは CLI の配置とパッケージを検査し、起動の確認は実行先で行います。

OS パッケージは再ビルドで変わる可能性があります。タスクに固定するのはイメージ参照なので、運用時は最終イメージを `registry.example.com/team/sacty-v2-worker@sha256:…` のように指定してください。Docker の実行先はイメージを自動取得しないので、先に構築するか `docker pull` で取得します。Kubernetes では、ノードにないイメージをクラスタがレジストリから取得します。

依存のあるプロジェクトは専用の派生イメージにツールと依存を入れます。実行ユーザーは 1000、ルートは読み取り専用で、書き込み先は `/tmp` です。例として、Node.js のランタイム依存を信頼できるロックファイルから準備する場合、作業ディレクトリの祖先にあたる `/node_modules` に配置できます。

```dockerfile
FROM sacty-v2-worker:dev
USER root
WORKDIR /opt/project-deps
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund && mv node_modules /node_modules
WORKDIR /tmp
USER 1000:1000
```

検証手順は `checks: [[node, --test]]` のように引数の配列で設定します。1〜8 件を順番に実行し、既定では最初の失敗で止めます。[複数の失敗を一度に直す](environments.md#複数の失敗を一度に直す)こともできます。シェル展開は行いません。`defaults.timeout_seconds` は 5〜7,200 秒（既定 900 秒）、`concurrency` は全タスク合計の実行枠で 1〜16（既定 2、設定例 3）、`max_reworks` は自動修正 0〜8 回（既定 1、設定例 3）です。実行枠が 1 でも全観点を順に取得できます。

複数回の手直しが見込まれる時は `max_reworks: 3` から試せます。統括を使うプロジェクトでは、[原版と候補で同じ操作を測る](comparison.md)ために `projects.<名前>.comparison` を追加できます。未設定のプロジェクトに追加の観測や実測は発生しません。

[タスク単位の実行](guide.md)には `backends.<名前>.workspace: task` を指定します。省略時は工程ごとにコンテナを起動します。`projects.<名前>.source: github` では `path` を省略し、`github` と `branch` と対象パスを指定します。担当ごとのホームと作業ファイルは別々ですが、Docker のメモリ（既定 2 GiB）、作業用 tmpfs 1 GiB、256 プロセスは同じコンテナ内の全担当で共有します。重い検証は同時実行数とイメージの依存関係を見直してください。

### 検証中の通信

検証中に通信できるかは、実行先の設定で変わります。

| 実行先の設定 | 検証中の通信 |
|---|---|
| Docker、`workspace: task`（標準の構成） | 止めない。AI と検証が同じコンテナを使い、Docker の既定のネットワークにつながる |
| Docker、`workspace` を省略 | 検証のコンテナをネットワークなしで起動する |
| Docker、`network: none` を指定 | `workspace` によらず、すべての工程をネットワークなしで起動する。AI のサービスや GitHub にもつながらないため、実際の AI では使えない |
| Docker、`network` に名前を指定 | そのネットワークの構成による。`workspace` を省略しても、検証は同じネットワークにつながる |
| Kubernetes | [NetworkPolicy とネットワークプラグイン](runtime.md#kubernetes-の準備)による。`workspace: task` では、検証だけの通信は止められない |
| Agent Manager、HTTP | 接続先の構成による。統括からは分からない |

**通信できる実行先での合格は、依存がイメージにそろっている証明になりません。** 例えば `go test ./...` は、足りないモジュールを取得して合格することがあります。その場合、同じイメージと検証でも、通信を止めた実行先では失敗します。

- 依存はイメージかリポジトリに用意し、取得を禁じる指定を検証コマンドに含めます。Maven は `--offline`、Go は `[env, GOPROXY=off, go, test, ./...]` です。足りない依存があれば、通信できる実行先でも失敗します。
- この指定で止まるのは依存の取得だけです。テストのコードによる通信は止まりません。
- 検証に合格すると、画面の **履歴** と `sacty-v2 history ID` に「ネットワークなしで起動する設定」「止めていない」「不明」のどれかを残します。受付時の設定から分かることだけで、実際に通信できるか、通信したかは調べません。

### 実行先のメモリ

Docker と Kubernetes では管理者が `backends.<名前>.memory_mib` でコンテナ当たりの上限を指定できます。既定値は 2048 MiB、指定する場合は 128 MiB 以上です。例えば `memory_mib: 4096` で 4 GiB になります。作業領域の上限、CPU、Kubernetes のメモリ要求量 128 MiB は変わりません。Manager 経由では、Manager の起動に使う物理実行先に指定してください。プロジェクトの Git 規約や依頼からは変更できません。

環境が消失したとき、Docker の直近のイベントで同じ実体と所有者のメモリ不足を確認できた場合や、対象 Pod のワーカーが `OOMKilled` になった場合は、保留理由に記載します。Docker のイベント履歴は有限です。記録がないだけでは原因を特定できません。Sacty v2 が勝手に割り当てを増やしたり、消失した試行を再送したりすることはありません。

ワーカーが生きたまま子プロセスだけが終了した場合、通常の検査失敗として記録します。終了コード 137 だけでは原因は分かりません。検証ログと同時刻のコンテナのイベントを確認してください。

実行先を追加したら `projects.<名前>.backends` にも許可名を追加してください。同一環境で実行する [Agent Manager v2](manager.md) と、工程別の [実行契約 v1](runtime.md) を選べます。

### 守りたい仕様を検証に残す

すべての変更で守る条件は `checks` に、特定のパスを変えたときだけ必要な検査は[作業環境の `checks_on_change`](environments.md#特定の変更で追加の検証を行う) に指定します。

レビューが条件を見落とすことがあります。特に重要な例は、担当が書き換えられないテストにしておきます。例えば在庫の例で「出庫数が負なら在庫は変わらない」も保証したい場合、プロジェクト設定に次のように指定できます。コマンドは運用者が管理し、Issue やモデルの出力に含まれるコードを転記して実行しません。

```yaml
allowed_paths: [src/stock.mjs]
checks:
  - [node, --test]
  - - node
    - --input-type=module
    - -e
    - |
      import assert from 'node:assert/strict'
      import { remaining } from './src/stock.mjs'
      assert.equal(remaining(9, -4), 9)
```

この追加条件は同梱デモの仕様外です。通常の 3 件が通っても、追加の検証で 13 個と 9 個の不一致を確認でき、レビューや納品に進みません。
