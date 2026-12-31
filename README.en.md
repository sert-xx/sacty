# Sacty v2

[日本語](README.md)

Ask for work in plain language from a web console, a CLI or a GitHub issue. Sacty v2 handles research, planning, page drafts, inspections and development. Development ends in a tested and reviewed **Git patch or draft pull request**. You decide what to do with the result, and nothing is merged automatically. It runs on your own machine with Docker.

**2.0.0-rc.1 is an unpublished release candidate.** There is no archive to download and no work image to pull yet.

The console, the CLI messages and the other documents are in Japanese. This page quotes the Japanese labels that you need and explains each one.

[Try the demo](#try-the-demo) · [Before you use a real project](#before-you-use-a-real-project) · [Use a real project](#use-a-real-project) · [Coming from v1.31.0](#coming-from-v1310) · [Build from source](#build-from-source)

## Try the demo

You need macOS or Linux, Node.js 24.22 or later, Git and a running local Docker. You do not need an AI account, a GitHub login or a database.

**If you were given the archives**, put `SHA256SUMS` and the two `.tar.gz` files in one directory. This needs neither npm nor a build. [START.md](START.md#english) explains how to check the contents and how to remove them.

```sh
shasum -a 256 -c SHA256SUMS   # or: sha256sum -c SHA256SUMS
tar -xzf sacty-v2-2.0.0-rc.1.tar.gz
cd sacty-v2-2.0.0-rc.1
sh demo.sh
```

**If you have the source**, you also need npm and Make. Run this in the root of the source.

```sh
make demo
```

1. Open the `http://127.0.0.1:4780/#key=…` URL that the terminal prints. Do not share it.
2. Choose **在庫表示のデモを試す** (try the stock demo), leave the form as it is and press **依頼する** (send the request).
3. When the change is ready, open **差分を見る** (view the diff) to see the one changed line. **検証・判断** (checks and decision) shows the test results and why a review comment was dismissed.
4. Press **差分を承認** (approve the diff), then **パッチを保存** (save the patch).

Press Ctrl+C to stop, and run the same command to resume. Your requests and results are kept, but the URL changes with every start. If the port is in use, run `DEMO_PORT=4790 sh demo.sh` or `make demo DEMO_PORT=4790`.

### Send a change back

In this example you decide halfway through what happens to stock that is already negative. Open **新しい依頼** (new request), fill in the form as follows and press **依頼する**. The demo recognizes only this Japanese text, so copy it as it is.

| Field | Value |
|---|---|
| **種類** (kind) | **開発 · 直接実装（条件が必要）** (development, implement directly) |
| **何を実現したいですか** (what do you want?) | `負の在庫を修正で決める` (decide about negative stock in a correction) |
| **受け入れ条件** (acceptance criteria) | `出庫超過の表示は 0 にする` (show 0 when more is shipped than in stock) |

1. The work stops with a question: should 0 also be the minimum when the stock was already negative? Press **修正を依頼** (request changes) and send `いいえ。負の在庫は元の計算を残してください。` (No. Keep the original calculation for negative stock.)
2. The diff changes, and the tests and reviews run again. **修正の確認** (check the correction) shows your comment next to the changed file.
3. Press **差分を承認** and **パッチを保存**. If you request changes after an approval, the approval is withdrawn. A draft pull request then needs a new one.

The simulated AI only tells answers starting with "はい" (yes) from those starting with "いいえ" (no). Any other comment leaves the diff as it is.

### Check the patch

A patch is never applied for you. In another terminal, go to the directory where you started the demo and try the patch in a copy of the demo repository. Replace `xxxxxxxx` to match the saved file.

```sh
git clone -b main .local/demo/stock .local/demo/trial
cd .local/demo/trial
node --test   # one test fails before the patch
git apply --check ~/Downloads/sacty-v2-xxxxxxxx.patch
git apply ~/Downloads/sacty-v2-xxxxxxxx.patch
node --test   # all three tests pass after it
```

### What the demo covers

| | |
|---|---|
| Real | Docker containers, diff checks, tests, saved history, questions, corrections and approvals |
| Simulated | Only the AI responses. They know nothing but the stock example |
| Not used | Your usual data in `~/.sacty-v2`, your projects, your `SACTY_*` variables and your GitHub login |
| Not tried | Quality, cost and speed of a real AI, GitHub issues and pull requests, private Git, shared databases, login, Kubernetes and the Agent Manager |

The demo keeps its own repository and history in `.local/demo` below the directory where you started it. To start over, stop the demo and delete `.local/demo`.

## Before you use a real project

| Action | Network | Access needed | Cost |
|---|---|---|---|
| Prepare the demo (first run) | Registry of the base image, and npm when you start from source | None | None |
| Request, correct, approve and save a patch in the demo | None. The work containers have no network | None | None |
| Build the standard work images | Sources of the base image, OS packages, npm and GitHub | None | None |
| Check a project with `projects NAME` | The registered Git repository and those of its rules | Read access if private | None |
| Request research or development | **Sends the request, the rules and the code to your AI provider.** Also reads the code from GitHub | An AI subscription or API key, and read access to the code | **Depends on your AI contract** |
| Approve a diff, save a patch | None | A connection to the console or CLI | None |
| Create a draft pull request | Writes to GitHub | Write access to that repository | For example the CI that it starts |

- **List only providers that may receive your code under `providers`.** If you list both Codex CLI and Claude Code, the second one can receive it too.
- **担当と費用** (agents and cost) in the **履歴** (history) tab shows which AI ran and an estimate at standard API prices. It is not your bill.
- Start with a small research request and take results as patches. By default, no result is written to GitHub until you choose **ドラフト PR を作成** (create a draft pull request). The only exception is a repository that the operator lists under [`pr_first`](#approve-on-github-instead).
- Anyone who can connect to the console can approve every request. A login identifies people, but does not separate their permissions.
- Use it for repositories that a trusted operator manages. The AI container receives the code and short-lived credentials. See the [trust boundaries](SECURITY.md) (Japanese).

## Use a real project

You register a project by name and Git URL. That repository says what to work on and how to check it. **If v1.31.0 is on the same machine, prepare to [run both side by side](docs/coexist-v1.md) (Japanese) first.** The registration file and the image names can collide.

### 1. Build the work images

Run this in the extracted archive or in the root of the source. With the source, run `make build` first.

```sh
sh scripts/images.sh build base nodejs
```

The example below uses `nodejs`. There are also images for Playwright, Java, Go and Python. If your tests need dependencies, add them to an image beforehand.

### 2. Write the registration and settings

Replace the URLs with your own. The same files are in [examples/git-project](examples/git-project/sacty-v2.yaml).

```yaml
# ~/.sacty/config.yaml: the registration, only names and URLs
projects:
  stock: https://github.com/example/project-context.git
```

```yaml
# sacty.project.yaml in the root of the registered repository: its name and rules
version: 1
name: Stock
context:
  format: sacty-v1
  path: .
```

```yaml
# repositories.yaml next to it: the code, what may change and the checks
repositories:
  web:
    repository: https://github.com/example/warehouse.git
    branch: main
    environments: [nodejs]
    allowed_paths: [src, test]
    checks: [[node, --test]]
```

```yaml
# sacty-v2.yaml where you run the commands: the AI provider and the permitted Git
version: 1
providers:
  codex:
    auth: { mode: subscription }
git_access:
  repositories:
    - https://github.com/example/project-context.git
    - https://github.com/example/warehouse.git
```

- Push the two files of the registered repository to its default branch.
- `subscription` uses the ChatGPT login of Codex CLI. For [other credentials](docs/configuration.md#認証を選ぶ) (Japanese) you write a reference, never the value.
- The code is read with your `gh auth login`. Private rules need [separate read access](docs/git-project.md#非公開の-git-を読む) (Japanese).
- **Git repositories missing from `git_access` are not used.** The registered repository cannot extend this list.

### 3. Check and request

```sh
bin/sacty-v2 check
bin/sacty-v2 projects stock
bin/sacty-v2 serve
```

1. In the output of `projects stock`, fix everything listed under "要対応" (action needed). Make sure that "AI の送信先" (AI recipients) names only providers that may receive your code. No AI has been called so far.
2. Open the URL that `serve` prints and send a request of the kind **調査のみ** (research only). From its answer, **この成果から依頼** (continue from this result) leads on to planning or development.
3. For development, choose **開発 · 提案を先に承認** (approve a proposal first). After you edit and approve the proposal, the work goes on to implementation, checks and review.
4. As in the demo, read the diff, request changes if needed, approve it and save the patch.

The default kind is **依頼文から自動で選ぶ** (choose from the text). For a project registered by URL, a proposal that comes from it cannot be approved, and development needs a new request.

### Approve on GitHub instead

By default you approve the diff in Sacty v2 before a draft pull request is created. To approve it only once, on GitHub, the operator can list repositories in `sacty-v2.yaml`:

```yaml
pr_first:
  - example/warehouse   # owner/repo, one by one, in the same upper and lower case
```

- New development requests for these repositories get a draft pull request as soon as the checks and the review pass. **CI can run on the change before anyone has read it.** You still approve proposals in Sacty v2, but a direct implementation has none.
- Only the merge of the published version counts as the approval. An approving review does not. After the merge, press **マージ状態を確認** (check the merge status) or run `reconcile ID -rev N`, because nothing checks it for you.
- **修正を依頼** (request changes) updates the same pull request while it is an open draft that nobody else has changed. Otherwise nothing is written, and the request stops with the reason.
- To withdraw the permission, first reconcile requests in the state `publishing`. Then remove the entry, stop every `serve` and `work`, and only then start them again. Existing pull requests stay on GitHub.

Read the [conditions and limits](docs/settings.md#pr-方式を許可する) (Japanese) before you add a repository.

More in Japanese: [Git projects and rules](docs/git-project.md) · [a repository on your machine](docs/local-project.md) · [operation and recovery](docs/guide.md) · [settings](docs/configuration.md) · [login with OIDC](docs/oidc.md)

## Coming from v1.31.0

Sacty v2 is a separate program. The command is `sacty-v2`, the data is in `~/.sacty-v2`, and neither settings nor history are carried over. Keep the settings, data and database of v1.31.0 as they are, and never point v2 at them. The guide to [running both, switching and going back](docs/coexist-v1.md) (Japanese) also lists what cannot move yet.

## Build from source

```sh
make build
make check
```

`make build` installs the dependencies and writes four programs to `bin/` and the console to `apps/web/out/`. Keep both in place, because the programs look for the console there. `make check` runs the formatter, linter, type checks, tests and a build. Neither needs Docker.

The terms are in [LICENSE](LICENSE) and [LICENSE.Kouba](LICENSE.Kouba), both under the MIT License. `THIRD_PARTY_NOTICES.txt` in the ready-to-use archive covers the bundled components. Claude Code, Codex CLI and GitHub CLI are downloaded when you build a work image.
