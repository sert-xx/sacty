# Sacty product specification

[日本語](README.md)

This page describes what Sacty does between your request and its result, and what it leaves to people. Once a task is accepted, it behaves the same whether it came from the console, the CLI or the API.

For step-by-step instructions, see the [user guide](../user/README.en.md). The internal structure and the API are in [design](../architecture.md) (Japanese). If you used v1.31.0, also read [what carried over and what did not](#what-carried-over-from-v1310-and-what-did-not). Linked pages marked (Japanese) are not available in English.

## Who decides what

| Decision | Made by |
|---|---|
| The goal, acceptance criteria, repository and kind of task. Approval of the plan and of the changes | The person who asks |
| Which AI providers receive data, which Git repositories may be used, the backends, and the environments with their images | The operator |
| The list of repositories, what may be read, what may be changed, the checks to run and the project rules | The editors of the project, or the operator for a project written directly in the operator settings |
| The content of the plan, the implementation, the review findings and which of them to act on | AI, within what the operator has registered |
| Whether a task moves on and whether a result can be handed over | The rules of Sacty. A report from the AI that it is done is not enough |

**Everyone who can connect can read and approve the tasks of everyone else.** Signing in records who did what. It does not limit who can read or approve a task. As an exception, changing project rules, viewing or changing project settings, and proposing knowledge from the console, the API or a remote CLI also require an [administration token](../settings.md#管理用の認証を用意する). See [use by several people](../guide.md#複数人で使うとき) and [trust boundaries](../../SECURITY.md) (all Japanese).

## What you put in a request

A standard request uses a project and either a description or a GitHub issue. The same form supports [multiple repositories](../bundles.en.md), [PR reviews](../pr-review.en.md), [ticket imports and schedules](../automation.en.md). Ticket import currently supports Jira. Manage automatic intake from the project. External descriptions and comments supply evidence. They cannot grant approval to implement or change an external service.

- **Console**: If you write a text, the title is taken from its first sentence.
- **`create` in the CLI, and the API**: Without an issue, a title is required and the text is optional. With an issue, give neither.
- **Environment check in advance**: You cannot add a text, an issue, acceptance criteria or earlier results. In the CLI, use `prepare`. In the API, give only a title.

| Item | If you leave it out | Rules |
|---|---|---|
| Text | Name an issue instead | Up to 16,000 characters, with a title of up to 180 |
| GitHub issue | Write a text instead | An open issue, handed in one at a time by a person |
| Acceptance criteria | None | Up to 5, with up to 140 characters each. Direct implementation needs at least one |
| Kind | Chosen automatically from the request | See [what each kind does](#what-each-kind-does) |
| Repository | See below | A registered name |
| Environment and backend | The environment is chosen automatically, and the default backend is used | Registered names. You cannot enter the name of an image |
| Paths that may change | Everything that the project permits | Can only narrow what the project permits |
| Earlier results | None | Fixed versions of results from the same project |

If you submit an issue, the bulleted list under its heading "Acceptance criteria" becomes the criteria. If the list is not in a [form that Sacty can read](../guide.md#github-issue-とドラフト-pr) (Japanese), the task has no criteria. The console shows no field for criteria in this case, so write them in the issue first if you want direct implementation. Criteria that you give in the CLI or the API replace those of the issue.

### Repository

You choose a repository in projects that are registered by Git URL.

- [Multiple repositories](../bundles.en.md) groups change targets and references in one project. After approval of a shared plan, implementation respects prerequisites and checks run on individual and combined versions. In PR mode, all PRs must be confirmed merged.
- Research and planning read code only if you choose a repository. Otherwise they use your text, the project rules and the attached material.
- Ordinary development, inspections and environment checks need exactly one. If only one is registered, you can leave it out. If there are several, Sacty asks you to choose and never picks one itself.
- If other repositories are unusable and only one is left, Sacty does not pick that one automatically either.
- An issue from a different repository than the chosen one is refused.

For a project written directly in the operator settings, the settings determine the repository, and research and planning read its code as well. A project that only holds documents reads no code and cannot be used for development.

### Environment and image

An environment is a name that the operator gives to an image and its checks. You can choose only the names permitted for that repository and backend.

- **Chosen automatically**: Sacty works out the required tools from the definitions and checks in the repository and picks from the permitted candidates. If none of them fits, the request is refused with the reason. If several fit and nothing decides between them, an AI chooses. If it cannot decide either, the task stops and says why. If the orchestrator is off, or if you chose an inspection or an environment check as the kind, no AI is asked when nothing decides. The first candidate in the order of registration is used instead.
- **Named by you**: Only that environment is used. If it does not suit the repository, the request is refused. Sacty never substitutes another one.
- **Questions and research in a project registered by Git URL**: You cannot choose an environment. They run in the base image, which the project definition or the backend settings determine.

Writing "make it work on the new version" in the text does not mean that the checks run on that version. If you know [where the result has to run](../environments.md#変更後に動かす先が作業環境と違うとき) (Japanese), name the environment.

The operator prepares images in advance. Sacty never builds one during a task and never uses a Dockerfile or Compose file from your repository. Before you submit, the console shows the name, tag and digest of an image as far as the settings tell. **An image without a digest does not have fixed content at that point.** Sacty fixes it after the task is accepted, before the image is first used, and records the outcome in the task details. See [when an image can be fixed](../environments.md#作業イメージを事前に用意する) (Japanese).

### If something changed after you looked

If the settings you checked have changed by the time you submit, the request is not accepted and Sacty tells you. The console keeps your input. If something you chose, such as the kind or the environment, can no longer be used, you cannot submit until you choose again. This also applies when the automatic choice of the kind becomes unavailable. Sacty asks you to choose again instead of switching to development. Neither the console nor the CLI sends the request again by itself. Only what the confirmation values in the request cover is compared.

| Submitted from | What is compared |
|---|---|
| Console | The project, the AI recipients, and the backend and images to be used. If the environment is chosen automatically, also the candidates |
| CLI | The project and the AI recipients, and only with `-preview` in a project registered by Git URL. **The backend and images are not compared** |
| API | Whatever the values you send cover. For the backend and images, use `run` |

A request without these values is accepted with the settings at that moment. New commits in the code are no reason to refuse a request. The version at acceptance is used.

Images are compared by the last part of their name, their tag and their digest. **Sacty does not detect a change of only the registry or path, or new content under the same tag of an image without a digest.** To fix the content, the operator registers the image by digest. See [which other changes are not detected](../settings.md#確認した後の変更を見つける) (Japanese).

### If you send the same request twice

- If you select **Send the same content again** in the console, or send the same content with the same `-key` in the CLI, you get the earlier task if it was already registered. The same `-key` with different content is refused. The console sends the same content again even if the settings have changed. If that content no longer matches the current settings, for example, the console shows a record of what you sent instead of the form, and leaves out what the record does not show, such as the images used.
- Within one data location, an issue is one task. If the project, the repository or the attached results differ from that task, or if the environment you name does not match it, the request is refused instead of returning the earlier task. If you leave out the environment, the earlier task is returned, but a task that is canceled or being canceled cannot be continued. To start over, write the request as text without naming the issue. The only [exception](../guide.md#github-issue-とドラフト-pr) (Japanese) is when the registered Git URL has changed.

## What each kind does

**Not every task goes from a plan to a pull request.** The kind decides which steps run and what people approve.

| Kind | What runs | What people approve |
|---|---|---|
| Research, epic drafts, both together, or a draft of a user-facing page | AI reads the material or code and returns an answer or a draft | Nothing. The task ends when the result arrives |
| Dependency and configuration check | Only the inspections registered by the operator, without AI | Nothing. The task ends when the result arrives |
| Environment check before the work | Only the registered checks on the unchanged version, without AI | Nothing. The task ends with the results, even if checks failed |
| Development, approve the plan first | Plan, implementation, checks and review | The plan and the changes |
| Development, direct implementation | Implementation, checks and review | Only the changes |
| Development, direct if there are criteria | Starts with the implementation if you gave acceptance criteria, otherwise with a plan | The changes, and the plan if there is one |
| Choose automatically from the request | AI chooses research, planning, a draft, an inspection or a development plan. It never chooses direct implementation | Depends on the choice |

- For Git projects, confirm the repository and working conditions on the same task. When the original plan had no code, the agent reads the selected repository and submits a new plan. Approving the plan is a separate operation, tied to the current revision. If the task calls for an inspection, choose a target and environment on that task to run its registered checks. See the [work confirmation API](../development.md) (Japanese).
- An inspection runs every registered inspection. You cannot select one in the text. If none is registered, nothing is inspected, and the task ends with a result that says so. Both forms of registration support inspections, behavior comparison and publishing a page. In a Git project, select an operator-defined profile with `features` in `repositories.yaml` and destinations with `pages` in `sacty.project.yaml`. The operator binds these names to the registration and repository under [git_access.features](../git-project.md#点検操作比較ページ反映を選ぶ) (Japanese).
- Some steps of development run only when they are needed, such as the choice of an environment by AI, dividing the work and automatic corrections.
- Changes are handed over only if every registered check succeeds and the review of the same version passes. This cannot be skipped.
- If the operator turns the orchestrator off, only development and environment checks are available. See [agents and models](../configuration.md#担当とモデル) (Japanese).

## From acceptance to resuming

### What is fixed on acceptance

The base commit, the project rules, the checks, the candidate environments, the AI recipients, the limit for automatic corrections and [where the changes are approved](#approval-and-completion) are fixed when a task is accepted. Later changes to settings or rules do not affect it. Submit a new task to use them.

Permissions are the exception. **If the operator removes a permission that an accepted task uses, the task stops before its next step.** After the permission is restored and Sacty is restarted, a retry continues the task. See [how each change takes effect](../settings.md#変更の効き方) (Japanese).

### What keeps a task going, and what stops it

Tasks move on only while `serve` or `work` is running, or `sacty-control` in a service deployment. You can close the console. After a restart with the same data location, Sacty first looks for work that is still running and then continues. If an execution environment is lost and nobody can tell whether its work was done, Sacty waits for a person instead of repeating it.

| Reason for the stop | How to go on |
|---|---|
| A question, or work that could not be done | Answer it. The task continues with the step that stopped |
| The limit for automatic corrections. The default is 1, and the operator can set 0 to 8 | Request changes. Corrections already used are not given back |
| A missing check | The operator adds the check, and the same changes are verified again |
| A problem with credentials, a connection or the backend | Fix the cause and retry. Finished steps are kept |
| Paused | Resume. The unfinished step starts over |
| Canceled | A canceled task cannot be resumed. Submit a new one |

If the operator has registered both AI providers, the other one takes over a step when the first is confirmed to be unavailable. With only one, the task stops and nothing is sent elsewhere. For each cause, see [when a task stops](../guide.md#停止したとき) and [when an AI provider is unavailable](../guide.md#担当の-ai-を使えないとき) (both Japanese).

### External services for a request

The form lists [all connections for the project](../linked-services.md) (Japanese), even if the request contains no URL. The agent calls the Runtime CLI in its container. Only GET is available by default. For a manual request with automatic task selection, describe the change and select each connection that may be updated. The grant covers that entire connection, including creation and deletion, for this request without another approval.

### External actions

Select a registration from `GET /api/operations` and submit the target and intent to `POST /api/operations`. Sacty records the target, version and write intent before dispatch, reads again on conflict and never resends an inconclusive write. See [Routes, requests and recovery](../operations.en.md).

### Agent choice by stage

`GET /api/tasks/{id}` includes available stages, agents, destinations, base rates and the number of attempts that can be restarted in `staffing`. `POST /api/tasks/{id}/reassign` accepts only the displayed `revision`, `stage`, `provider` (`codex`, `claude`, or `auto` to clear a preference) and `when` (`next` or `restart`). A restart names a different provider. Unfinished work starts under new attempt IDs only after removal of the old environments is confirmed. Late results are discarded. The existing budget, permissions and automatic fallback rules still apply.

## Approval and completion

There are two separate approvals. Approving a plan permits the implementation. It does not approve the changes. Where you approve the changes depends on whether the development has a GitHub destination.

| | Development with a GitHub destination | Development without one |
|---|---|---|
| When checks and review pass | **A draft pull request is created without waiting for you to approve the changes** | The changes wait for your review |
| Approving the changes | Merge the published version on GitHub | Approve the changes in the console or CLI |
| Completed | When Sacty has confirmed the merge of the published version | When you approve the changes |

- A pull request can exist, and the CI of your repository can run, before anyone has read the changes. First read [where pull requests go and how to stop them](../settings.md#pr-を作る先と止め方) (Japanese).
- While the pull request is a draft, Sacty reads its CI and comments, [reviews it again](../guide.md#pr-を作った後の自動レビュー) (Japanese), and adds corrections that prove necessary to the same pull request. This also costs AI usage.
- Sacty never marks a pull request as ready, approves it on GitHub or merges it. It never writes the result of development directly to the base branch.
- Passing CI, an approving review on GitHub and an automatic review without findings do not count as approval of the changes.
- If the pull request changes after it was published, merging it does not complete the task.
- If you request changes after approving, the approval is withdrawn. The corrected changes go through checks and review again.

Tasks accepted under the earlier method still [create the pull request after the approval](../guide.md#以前の方式で受け付けた依頼) (Japanese).

## After delivery

Sacty checks the records for each delivery in the background. The check and optional analysis leave the delivery status unchanged. Reports and decisions must identify the delivery and the current audit revision. See [Coverage and API](../audit.en.md).

## What happens to results

| Result | What you do |
|---|---|
| Research, planning or inspection | Read it. To go further, submit a new task that refers to it |
| Patch | Apply it yourself. Sacty does not change your local repository. Once the changes have passed, you can save the patch even before approving them |
| Draft pull request | Review it on GitHub, mark it as ready and merge it |
| Page draft | Use it as it is, or check the content and destination and [publish it](../pages.md) (Japanese). Publishing works only in projects with a registered destination |

- **Referring to a result does not carry over its approval.** The new task receives only the content of the version you chose. If the original is corrected later, it is not replaced automatically.
- To keep a version from being used, [stop sharing it or reject it](../guide.md#使わせたくない版を止める) (Japanese). This neither closes an existing pull request nor prevents its merge on GitHub.
- The history keeps the changes, checks and decisions of each version, who acted and which AI was used. Amounts are [estimates at standard API prices](../guide.md#どの-ai-がいくら使ったか) (Japanese), not your bill.

### What a pass means

A pass records that the registered checks succeeded in the fixed environment, and that the AI review found the acceptance criteria met. It does not prove that there are no defects. Effects outside the files that were read, behavior in other environments and anything without a registered check remain unconfirmed. Add important requirements as [independent checks](../configuration.md#守りたい仕様を検証に残す) (Japanese), and read the changes yourself.

## Calls to external services

Each process starts at most 10 requests in any rolling second for each service and destination. Reads and writes to Jira, Confluence, Notion and registered JSON fields all count. For GitHub, each `gh` invocation counts once. Tasks and credentials share the same allowance. Other services and destinations can proceed independently.

Excess requests wait in order. Failed sends count and the limiter never retries a write. This does not enforce a combined limit across independent processes or count extra requests inside `gh`, Git transfers or a custom proxy. See [limits on external calls](../operations.en.md#limits-on-external-calls) for timeouts and deployment-wide limits.

## Display language

The console is available in Japanese and English. At first it uses whichever of the two comes first in your browser's language preferences. If neither is listed, it uses English. If the browser gives no language, it uses Japanese. Your choice is kept in that browser. Switching keeps your unfinished input and your connection. In the dialogs for approving a plan, for projects and for connecting with a token, which lose their input when closed, you can switch without closing them.

Only the text built into the console changes.

- Requests, AI results, project rules, logs and diffs are not translated.
- **AI results arrive in Japanese even if the console is in English.** The AI is instructed to write in Japanese, and the display language does not change that. If you ask for another language in your request, there is no guarantee that you get it.
- The English console explains API errors in English. Where specific guidance is unavailable, it uses the response status. Switch back to Japanese to see the original reason. The CLI uses Japanese.

## What carried over from v1.31.0, and what did not

The current Sacty is a separate program from v1.31.0. Its command is `sacty-v2`, and it keeps its data in `~/.sacty-v2` by default.

**Carried over**

- Rule repositories in the `sacty-v1` format can be read without changes. Parents and children are layered in the same way, and the precedence of skills with the same name, `remove` and `locked` still apply. Some [settings are handled differently](../git-project.md#v1310-の規約との違い) (Japanese).
- A project exported from the v1.31.0 console can be turned into a [draft of the definition files](../convert-v1.md) (Japanese). It cannot be loaded as settings.

**Changed**

| v1.31.0 | Now |
|---|---|
| A daemon that is always running | Tasks move on only while `serve` or `work` is running |
| Project settings changed in the console | YAML operator settings, and files in the registered Git repository. If permitted, the console can create a pull request that changes those files |
| Registering a whole organization | Repositories are registered one by one |
| GitHub intake, Jira and schedules | [Register trusted sources, conditions and schedules](../automation.en.md). Select existing items explicitly. Manual and automatic intake share one request |
| Review of pull requests | Automatic review for drafts created by Sacty. [Review or repair another author's PR](../pr-review.en.md) with independent choices for commenting and pushing |
| Naming an image directly | You choose an environment that the operator has registered |
| AI through the Gateway | Codex CLI or Claude Code uses the registered connection. Codex can also use a task-specific home with preconfigured credentials (`runtime`). Sacty does not install per-stage command rules |

**Not carried over**

- Settings, tasks, history and databases. Finish open tasks in v1.31.0.
- Automatic migration of intake rules and schedules, Slack notifications and monitoring after a merge.
- Loading v1 `mcp.yaml` or `platforms.yaml` automatically. Register [Runtime connections](../linked-services.md) separately (Japanese).
- Building images during a task, and shared Compose services.
- Certification for a specific GitHub Enterprise Server version. [Testing has used mock APIs](../pr-review.en.md#github-enterprise-server).

A repository that needs any of these can [stay on v1.31.0](../coexist-v1.md#まだ移せないもの) (Japanese).

**Easy to mistake for the same**

- The v2 `~/.sacty/config.yaml` lists project names and Git URLs. Use a [separate file](../coexist-v1.md#v2-を分けて用意する) to run both versions. To switch, preview the registry with [`migrate-v1`](../migrate-v1.md). Only `--apply` backs up and replaces the original file. Both guides are in Japanese.
- Sacty cannot see that v1.31.0 is already working on the same issue. Let only one of them work on a repository.
- Image names such as `sacty-base:dev` can collide with those of v1.31.0.

## More detail

All of these pages are in Japanese.

| Topic | Page |
|---|---|
| Registration, permissions and startup options | [Git projects and rules](../git-project.md), [operator settings](../settings.md) |
| AI credentials, data location, checks and limits | [Credentials, rules and checks](../configuration.md) |
| Preparing environments and images | [Environments](../environments.md) |
| Optional ways to reduce repeated corrections | [Carrying corrections over](../corrections.md), [comparing operations](../comparison.md) |
| What is sent, and the limits of isolation | [Trust boundaries](../../SECURITY.md) |
| Names of states and the HTTP API | [Design](../architecture.md) |
