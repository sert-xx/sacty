# Sacty

[日本語](README.md)

Ask for work in plain language from a web console, a CLI or a GitHub issue. Sacty handles research, planning, page drafts, inspections and development. Development ends in a tested and reviewed **Git patch or draft pull request**. You decide what to do with the result, and nothing is merged automatically. It runs on your own machine with Docker.

[Download the latest release](https://github.com/sert-xx/sacty/releases/latest) for a ready-to-use archive, or build from source. Build your work images locally or register existing ones. If you use v1.31.0, read the [side-by-side setup guide](docs/coexist-v1.md) (Japanese) before registering a real project.

The console is available in English and Japanese. The [user guide](docs/user/README.en.md) and the [product specification](docs/spec/README.en.md) are in English too. The CLI messages, the results that the AI writes and the detailed documents are in Japanese.

[Try the demo](#try-the-demo) · [Before you use a real project](#before-you-use-a-real-project) · [Use a real project](#use-a-real-project) · [Coming from v1.31.0](#coming-from-v1310) · [Documentation](#documentation) · [Build from source](#build-from-source)

## Try the demo

You need macOS or Linux, Node.js 26.15.1 or later, Git and a running local Docker. You do not need an AI account, a GitHub login or a database.

**If you were given the archives**, put `SHA256SUMS` and the two `.tar.gz` files in one directory. This needs neither npm nor a build. [START.md](START.md#english) explains how to check the contents and how to remove them.

```sh
# Use sh, bash or zsh. If shasum is unavailable, replace shasum -a 256 with sha256sum.
shasum -a 256 -c SHA256SUMS &&
archive=$(awk '$2 !~ /-source\.tar\.gz$/ { print $2 }' SHA256SUMS) &&
tar -xzf "$archive" &&
cd "${archive%.tar.gz}" &&
sh demo.sh
```

**If you have the source**, you also need npm and Make. Run this in the root of the source.

```sh
make demo
```

1. Open the `http://127.0.0.1:4780/#key=…` URL that the terminal prints. Do not share it.
2. Choose **Try the inventory demo**, leave the form as it is and press **Submit task**. The example text is in Japanese.
3. When the change is ready, open **View diff** to see the one changed line. **Checks and decisions** shows the test results and why a review comment was dismissed.
4. Press **Approve changes**, then **Save patch**.

Press Ctrl+C to stop, and run the same command to resume. Your tasks and results are kept, but the URL changes with every start. If the port is in use, run `DEMO_PORT=4790 sh demo.sh` or `make demo DEMO_PORT=4790`.

### Choose the language

The console follows the language order of your browser. If that lists neither English nor Japanese, the console is in English. To choose yourself, open **Display language** at the top and select **Use browser language**, **日本語** or **English**. This also works before you connect. The choice is saved in this browser, and switching keeps your input, the open task and the connection.

Only the text of the console changes. Your requests, the results, and logs are not translated. The English console gives guidance in English for API errors. The AI is told to write in Japanese, whichever language you choose.

### Send a change back

In this example you decide halfway through what happens to stock that is already negative. Open **New task**, fill in the form as follows and press **Submit task**. The demo recognizes only this Japanese text, so copy it as it is.

| Where | Value |
|---|---|
| The text box at the top | `負の在庫を修正で決める` (decide about negative stock in a correction) |
| **Kind of task** | Choose development with direct implementation |
| **Acceptance criteria** | `出庫超過の表示は 0 にする` (show 0 when more is shipped than in stock) |

1. The work stops with a question: should 0 also be the minimum when the stock was already negative? Press **Request changes** and send `いいえ。負の在庫は元の計算を残してください。` (No. Keep the original calculation for negative stock.)
2. The diff changes, and the tests and reviews run again. **Review of requested changes** shows your comment next to the changed file.
3. Press **Approve changes** and **Save patch**. If you request changes after an approval, the approval is withdrawn and you have to approve again.

The simulated AI only tells answers starting with "はい" (yes) from those starting with "いいえ" (no). Any other comment leaves the diff as it is.

### Check the patch

A patch is never applied for you. In another terminal, go to the directory where you started the demo and try the patch in a copy of the demo repository. Replace `xxxxxxxx` to match the saved file.

```sh
git clone -b main .local/demo/stock .local/demo/trial
cd .local/demo/trial
node --test   # one test fails before the patch
git apply --check ~/Downloads/sacty-xxxxxxxx.patch
git apply ~/Downloads/sacty-xxxxxxxx.patch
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
| Develop on a GitHub repository | In addition, **writes each result that passes to GitHub as a draft pull request.** Afterwards it reads the CI and the comments, and reviews the pull request with AI | Write access to that repository | The CI that it starts, and the AI that reviews and corrects it |

- **List only providers that may receive your code under `providers`.** If you list both Codex CLI and Claude Code, the second one can receive it too.
- **Agents and costs** in the **History** tab shows which AI ran and an estimate at standard API prices. It is not your bill.
- Start with a small research task. Research, planning and inspections write nothing to GitHub. **Development on a GitHub repository creates a [draft pull request](#approve-on-github) without waiting for you to approve the diff.** If you do not want that, read [how to stop it](docs/settings.md#書き込みを止める) (Japanese) first. Nothing is merged automatically.
- Anyone who can connect to the console can approve every task. A login identifies people, but does not separate their permissions.
- Use it for repositories that a trusted operator manages. The AI container receives the code and short-lived credentials. See the [trust boundaries](SECURITY.md) (Japanese).

## Use a real project

You register a project by name and Git URL. That repository says what to work on and how to check it. **If v1.31.0 is on the same machine, prepare to [run both side by side](docs/coexist-v1.md) (Japanese) first.** The registration file and the image names can collide.

### 1. Build the work images

Run this in the extracted archive or in the root of the source. With the source, run `make build` first.

```sh
sh scripts/images.sh build base nodejs
```

The example below uses `nodejs`. There are also images for Playwright, Java, Go and Python. If your tests need dependencies, add them to an image beforehand.

Some engines, including Docker Engine 28.0.4, reject direct read-only mounts of anonymous volumes. For GitHub checkouts Sacty then uses a temporary offline container to keep the mount read-only. Custom images on those engines need `/bin/sleep` and must not declare additional volumes with `VOLUME`.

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
- The code is read with your `gh auth login`. The same login creates the pull requests, so it also needs write access to the code. Private rules need [separate read access](docs/git-project.md#非公開の-git-を読む) (Japanese).
- **Git repositories missing from `git_access` are not used.** The registered repository cannot extend this list.

### 3. Check and request

After registration and setup, run `sacty up` in the directory containing `sacty-v2.yaml`. It starts the console, API and task processing together. This example puts `bin` first for this command only, keeping other versions of `sacty` in place.

```sh
bin/sacty-v2 check
bin/sacty-v2 projects stock
PATH="$PWD/bin:$PATH" sacty up
```

You can also run `bin/sacty up` or `bin/sacty-v2 up`. In a built source tree, `npx sacty up` works too. The default address is `127.0.0.1:4700`. If that port is in use, select another with `bin/sacty up --port 4790`. Keep the printed URL private. Press Ctrl+C to stop. Start with the same settings to continue with the same history.

1. The CLI answers in Japanese. In the output of `projects stock`, fix everything listed under "要対応" (action needed). Make sure that "AI の送信先" (AI recipients) names only providers that may receive your code. No AI has been called so far.
2. Open the URL that the last command prints, press **New task** if the form is not open yet, and write what you want to know in the text box at the top. Choose `stock` under **Project** and `web` under **Repository**. Research without a repository does not read any code. Under **Kind of task**, select **Research only**. Press **Submit task**.
3. When the research arrives, press **Prepare development task** above it. This opens a form that refers to the research and has the type **Development · approve the plan first**. Nothing is sent until you describe the change and press **Submit task**. To start with development, choose this type yourself. **Environment (image)** shows what the work will run in. It is selected automatically unless you choose one, and `nodejs` is the only candidate in this example.
4. After you edit and approve the plan, the work goes on to implementation, checks and review. If it passes, you get a draft pull request.
5. Press **Open PR on GitHub**, and read the diff and the CI results there. Send changes back with **Request changes** in Sacty or with a comment on GitHub. When you are satisfied, mark the pull request as ready and merge it. While `up` is running, it finds the merge and completes the task.

When you come back, start with the tasks under **Needs attention** in the list. The list first loads the 500 tasks that changed last, and search and filters cover only what is loaded. **Load older tasks** above the list adds more. Text that you have not sent is lost when you reload the page or connect with another token. If the console cannot tell whether a task was registered, look for it in the list first. If it is not there, go back to **New task** and send the same content again with the button below the form. That never creates a second task.

The default type is **Choose automatically from the request**. When a Git project returns a development plan, select **Choose repository and environment**. Review the conditions and [approve the plan on the same task](docs/user/README.en.md). If the repository was undecided, Sacty reads the selected code and proposes a new plan first.

### Approve on GitHub

If the code is on GitHub, as in the example above, the result of development arrives as a draft pull request. The registered repository is also where the pull request goes, so you do not list it a second time.

| Development on | Result |
|---|---|
| A github.com repository in `repositories.yaml` | Draft pull request, automatically |
| A repository with `github` under `projects` in `sacty-v2.yaml` | Draft pull request, automatically |
| A repository without a destination on GitHub, and the demo | Patch |

- The draft pull request is created as soon as the checks and the review pass. **CI can run on the change before anyone has read it.** You still approve plans in Sacty, but a direct implementation has none.
- **While `up`, `serve` or `work` is running, Sacty reads CI results and comments and reviews the draft pull request.** Only corrections that prove necessary are made. They are checked again and added to the same pull request. This costs AI usage and starts the CI again. Both `show ID` and the **Overview** tab show what was read, what was found and what is left to you. See [what is reviewed and corrected](docs/guide.md#pr-を作った後の自動レビュー) (Japanese).
- Only comments on the current version by people who can write to the repository are used, and only as information. If something has to change, write it in **Request changes**.
- Only the merge of the published version counts as the approval. An approving review does not. The merge is found automatically. To check at once, or if nothing was running, press **Check merge status** or run `reconcile ID -rev N`. On a narrow screen, the button can be under **More actions**. **Open PR on GitHub** only opens the page.
- While you see **Proposed fix · not applied**, **a merge completes the task without that correction.** Wait for the automatic correction, or read the reasons in the **Overview** tab and decide.
- **Request changes** updates the same pull request while it is an open draft that nobody else has changed. Otherwise nothing is written, and the task stops with the reason.
- **To stop writing to GitHub**, remove the write access of your `gh` account to that repository. No pull request is created then, and you take the result as a patch. To stop using the repository altogether, remove it from `git_access`. Read [the steps and what happens to accepted tasks](docs/settings.md#書き込みを止める) (Japanese) first.
- **If your settings still have `pr_first`**, remove it. The setting is retired, and Sacty does not start while it is there. Accepted tasks keep the way in which they are approved. See [how to migrate](docs/settings.md#pr_first-を使っていた場合) (Japanese).

Read [where pull requests go and what to consider](docs/settings.md#pr-を作る先と止め方) (Japanese) before your first development task.

## Coming from v1.31.0

If you maintain a modified fork, start with the [fork migration guide](docs/fork-migration-v2.md). To migrate only project settings, see [converting project definitions](docs/convert-v1.md). Both guides are in Japanese.

This is a separate program from v1.31.0. The commands `sacty` and `sacty-v2` run the same CLI. Data lives in `~/.sacty-v2`. Neither settings nor history are carried over. The product is called Sacty, and the `v2` in the names of the command, the archives and the data directory keeps the two apart. Keep the settings, data and database of v1.31.0 as they are, and never point `sacty-v2` at them. The guide to [running both side by side](docs/coexist-v1.md) (Japanese) also lists what cannot move yet.

To use both versions at once, set `SACTY_CONFIG` to a separate v2 registration file for that command and choose another port, for example `SACTY_CONFIG="$PWD/projects.yaml" bin/sacty-v2 up --port 4790`. The UI and API share one port, so omit `--daemon-port`. The same stop and restart instructions apply to `up` and `serve`.

Before switching back, stop every `up`, `serve` and `work` process that shares the journal. Use `inbox` and `intake-action ID -rev N -action pause` to pause [automatic intake and schedules](docs/automation.en.md). Run `check -outstanding` before using `work -drain`. Draining can still post a review, update an external service or notify Jira. Resolve uncertain writes at their destinations without resending them. Check the outstanding list again, back up the v2 journal, and remove the target from v2 before restoring v1 intake. Clear labels and review requests already handled by one version before resuming the other.

## Documentation

- [User guide](docs/user/README.en.md): submit tasks, review and receive results, and recover when something stops
- [After delivery](docs/audit.en.md) explains how to check the original evidence, report a problem and draft a follow-up.
- [Product specification](docs/spec/README.en.md): what Sacty does, and what it leaves to you
- [All documents](docs/README.md#english): setup, operation and internals, mostly in Japanese

## Build from source

```sh
make build
make check
```

`make build` installs the dependencies and writes four programs to `bin/` and the console to `apps/web/out/`. Keep both in place, because the programs look for the console there. `make check` runs the formatter, linter, type checks, tests and a build. Neither needs Docker.

### Run sacty from any directory

On macOS or Linux, install Node.js 26.15.1 or later, npm and Make. Run these commands in the source root. The installer also builds the console and all programs.

```sh
npm run cli:install
sacty --version
sacty up
```

The launcher at `~/.local/bin/sacty` uses the current Node.js executable and this checkout’s `bin/sacty-v2`. It keeps your working directory for local settings. Keep the checkout in place and rebuild after updates. Reinstall if you move the source or change Node.js, and restart any running service.

**This also replaces launchers installed by v1 with `npm run cli:install`.** It leaves settings and databases untouched. To keep v1, use `SACTY_BIN_DIR="$HOME/.local/sacty2/bin" npm run cli:install` and follow the [coexistence guide](docs/coexist-v1.md) (Japanese). The installer refuses to overwrite other files or symlinks. If the shell cannot find Sacty or starts a different version, check `command -v sacty` and your PATH order.

The terms are in [LICENSE](LICENSE) and [LICENSE.Kouba](LICENSE.Kouba), both under the MIT License. `THIRD_PARTY_NOTICES.txt` in the ready-to-use archive covers the bundled components. Claude Code, Codex CLI and GitHub CLI are downloaded when you build a work image.
