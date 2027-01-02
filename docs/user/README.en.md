# Getting started

[日本語](README.md) · [Review or repair another author's PR](../pr-review.en.md) · [Intake, schedules and Jira](../automation.en.md)

With Sacty, you describe research or development work in writing, AI carries it out, and you check and receive the result. This guide covers submitting a task in the browser, sending it back for changes, and receiving the result.

If Sacty is not running yet, start with the [demo](../../README.en.md#try-the-demo) or [set up a real project](../../README.en.md#use-a-real-project). If your team shares a console, ask your operator for its URL.

| What you want to do | Where to read |
|---|---|
| Submit your first task | [Open the console](#open-the-console), [Submit a task](#submit-a-task) |
| Learn what you decide, and where | [Where you decide](#where-you-decide) |
| Correct a plan or a diff | [Check the plan](#check-the-plan), [Ask for changes](#ask-for-changes) |
| Receive finished work | [Receive the result](#receive-the-result) |
| Move from research to development | [Continue from a result](#continue-from-a-result) |
| Recover from a failed send or a stopped task | [When sending fails](#when-sending-fails), [When a task stops](#when-a-task-stops) |

Bold text is a name you see on the screen. The detailed manuals linked from this guide are in Japanese and are marked "(Japanese)".

## Open the console

If you started Sacty yourself, open the URL printed in the terminal exactly as shown. The URL contains a connection token, so do not share it.

| Screen | What to do |
|---|---|
| **Connect to Sacty** | Paste the value into **Connection token** and select **Connect**. If you started Sacty yourself, the value is the part of the URL after `#key=`. It may change when you restart. For a shared console, ask your operator |
| **Check your sign-in** | Select **Reload to continue** and sign in as instructed |

### Choose the display language

Use **Display language** at the top to choose **Use browser language**, 日本語, or English. You can also choose before connecting. Switching keeps your unsent text, the open task, and the connection.

In the **Approve plan** and **Projects** dialogs, and in the **Connection** dialog where you enter another token, use the language icon to the left of the close button. You can switch without closing the dialog, so what you are editing stays.

Only the console's own text changes. Requests, AI results, and logs are not translated. When a specific explanation is unavailable for an API error, the console shows guidance in English based on its status. The AI is instructed to write in Japanese, so results normally arrive in Japanese even if you write your request in English.

## Where you decide

You do not need to watch the screen while the AI works. A task stops when it needs a person, and appears under "Needs attention" in the list.

| Decision | Where | Action |
|---|---|---|
| Whether to start implementing the plan | Always in Sacty | **Approve plan** |
| Whether to accept the changes, when you receive a patch | In Sacty | **Approve changes** |
| Whether to accept the changes, when you receive a PR | On GitHub | Mark the draft PR as ready and merge it |

Development work arrives as a PR if the repository has a GitHub destination, and as a patch otherwise. This is fixed when the task is accepted and does not change later. Before you submit, check whether **Code and PR changes** on the form says that a draft PR will be created. After you submit, the task has a **Via PR** mark in the list.

**When you receive a PR, the draft PR is created without waiting for you to approve the changes.** If Sacty must not write to GitHub, check [how to turn it off](../settings.md#書き込みを止める) (Japanese) with your operator before you submit. Sacty never merges a PR.

## Submit a task

1. Select **New task** at the top. If there are no tasks yet, the form is already open.
2. Under **What do you want to achieve?**, describe what you want in your own words. It helps to include the situation, the result you want, and any behavior that must not change.

   > If more items are shipped than we have in stock, the remaining count becomes negative. Show 0 instead. Do not change the calculation for normal shipments.

3. Choose the **Project**, and check under **Repository** which code will be read or changed. If there are several, choose one. For a coordinated change, use [Multiple repositories](../bundles.en.md) to choose references, change targets and work order. If you leave research or planning without a repository, no code is read.
4. Choose the **Kind of task**. A PR or ticket URL suggests a review or import. Select the suggestion only if you want it. **Import from a ticket** currently supports Jira. Use **Add repository** for coordinated changes and **Repeat** for a schedule. **Manage intake** lists schedules and watches.

   | What you need | Kind to choose | What arrives first |
   |---|---|---|
   | Research, planning, a draft page, or a check | "Choose automatically from the request", selected by default | A result that fits the request. If it is read as development, a plan |
   | Development | "Development · approve the plan first" | A plan. Implementation does not start until you approve it |
   | A small fix with clear criteria | Select "Development · direct implementation (criteria required)". Also enter 1 to 5 **Acceptance criteria** | Changes that passed verification. There is no plan first |

5. Read the summary above the button, then select **Submit task**.

<details>
<summary>See an example of a completed form</summary>

This is a made-up inventory task. The plan is approved first, and the changes arrive as a PR. The projects, repositories, environments, and backends you can choose depend on your settings. You do not need to choose the same values.

![Example of a new task. The project is inventory, the repository is warehouse, the kind is development with the plan approved first, the environment is node · node:24, and the backend is local Docker](images/request-en.png)

</details>

If you have a GitHub issue, switch to **Start from a GitHub Issue**, and enter its number or URL as the field asks. The form then has no field for criteria. If you want direct implementation, first write the criteria in the issue as a bulleted list under the heading "Acceptance criteria".

If you write the request yourself and leave the title empty, the title is taken from your request. The kinds you can choose depend on the settings and the project.

In a demo environment, **Try the inventory demo** appears while the form is empty. It fills in an example. Select **Submit task** without changing it. The AI replies in the demo are simulated and work only with the inventory sample.

### Check before you submit

**When you submit** shows what this task will do.

| Item | What to check |
|---|---|
| **What can be read** | The code it needs is included, and nothing you want to keep private is |
| **Sent to AI** | The content may be sent to those providers. Unless the AI is simulated, it costs money according to your contract |
| **Code and PR changes** | Whether it writes to GitHub, and to which repository |
| **First result** | It is not direct implementation when you want to read a plan first |

If the heading is **If the task is accepted**, some tasks are not accepted right now. Select **See which tasks are not accepted** and make sure yours is not one of them.

### Check the environment and image

An environment is a prepared place with the tools for the AI's work and the checks. Its content comes from a container image. **Environment (image)** shows what this task will use. You normally do not need to change it.

| What the field shows | Meaning |
|---|---|
| **Automatic selection** | Sacty chooses the one that suits the code from the registered candidates, which are listed below the field. If none suits it, the task is refused |
| The name of an environment | Only the one you chose is used. If it does not suit the code, the task is refused instead of switching to another one |
| "Not used" | This task does not choose an environment. It runs in the base image |

Before you submit, the form shows what is known from the settings. For a development task, you can see the image that was actually used by opening the environment item in **Background and materials** on the **Overview** tab. **Backend** is where the work runs, and the default is normally fine.

If the one you need is not listed, ask your operator to [register an environment](../environments.md) (Japanese).

## Continue from the list

The task opens after you submit it. You can close the page, and work continues while the server side is running. When you come back, start with "Needs attention" in the list.

| Group | Tasks in it |
|---|---|
| **Needs attention** | Waiting for a person, such as a question, a plan or changes to check, a PR to check, or a failure |
| **In progress** | Being worked on by AI or checks. You do not need to do anything now |
| **Results** | Research and planning results, approved changes, PRs confirmed as merged, and similar |
| **Closed** | Canceled tasks, and tasks whose PR was closed without merging |

<details>
<summary>See an example of the list</summary>

It shows seven made-up tasks about inventory and returns, in the same order as the table above. Your own list shows the projects and tasks registered where you connect.

![Example of the task list. Seven tasks about inventory and returns are listed in the order Needs attention, In progress, Results, and Closed](images/tasks-en.png)

</details>

Select a row to open the task. Opening it does not approve or send anything. **Tasks** takes you back, and **Next to check** moves to the next one that needs attention.

If you cannot find a task, switch back to **All projects** and select **Clear filters**. If it is still missing, select **Load older tasks**. Up to 500 of the most recently updated tasks are loaded first, and searches and counts cover only what is loaded. Search does not look inside request or result text.

Anyone who can connect can read other people's tasks, ask for changes, and approve them.

## Check the plan

With "Development · approve the plan first", a short plan arrives before implementation.

| Item | What to look for |
|---|---|
| **What will change** | It gives the result you want |
| **What will not change (out of scope)** | Behavior you want to keep is protected, and nothing you need is left out |
| **What will be checked (acceptance criteria)** | Meeting these means the work is done, and boundary values are right |
| **Question for you** | A question from the AI. You cannot approve the plan without answering it |

- To go ahead, select **Approve plan**.
- To make small corrections, open **Edit before approving** in the **Approve plan** dialog, then select **Approve with edits**. Your edits are lost if you close the dialog without approving.
- To have the plan reworked, write what you need in **Request changes** at the bottom of the task. If the plan came from the automatic kind, use **Correct request**.

When **Choose repository and environment** appears, you can continue on this task. Select a repository and click **Preview conditions**. Check which paths can change, what will run and where you will review the result. Choose **Read code and revise plan** if the initial plan was made before the code was available. Otherwise, select **Confirm conditions**. You can answer an open question, edit the plan or request changes. Implementation begins only when you approve the plan.

If the repository, guidance or checks have changed, select **Recheck conditions**. Review the changes and confirm the new conditions. Earlier plans and research remain in the task history.

## Update an external service

Select a project to see all its connections, even without a URL in your request. By default, the agent can only use GET. To edit every matching page, describe the search and the change in your request, use automatic task selection, then select only the relevant connection under **Allow external service updates**. This allows creation, editing and deletion across that connection for this request without another approval step. You can also give a parent page URL and ask for a new child page. Check the result in the service before retrying an uncertain update. [Examples and configuration](../linked-services.md) (Japanese).

Choose **New task** and then **Registered actions** and check the target and impact. You can read, draft or request an update. Entering a value on an update authorizes the write. See [External actions and recovery](../operations.en.md).

## Change the agent

Open **Change agent** on the task. Each destination must be allowed both by the original registration and the current settings. The screen shows base input and output rates. Long inputs, caching or a subscription can change the actual charge.

1. Choose **Stage to change**. For work across repositories, open the individual target to change its implementation agent.
2. Check the model, destination and rates. **Apply to next run** leaves current work running. The choice takes effect when this task next reserves work for that stage, until you change it or **Restore automatic selection**. It does not set the default for other stages.
3. **Stop and reassign** discards all unfinished attempts shown for the current stage. It removes their environments before restarting. Completed observations, approvals, feedback, saved versions, the repair count and prior costs remain. Interrupted usage may be unknown. The new attempts incur their own cost.

An immediate restart is unavailable during overlapping checks and observations, or after an unmet obligation is reported. Reconcile an uncertain publication or external change first. If the task moves on while you are choosing, review the latest options. **History** records who made the choice and which agents were involved.

## Ask for changes

When the changes are ready, read them in **View diff**, and read the test results and the AI's judgment in **Checks and decisions**. Passing the checks and reviews does not prove that there are no defects.

Write what you want corrected in **Request changes**. You do not need to say how to fix it. Describe the situation, the result you want, and the behavior to keep, in up to 1,200 characters.

> The remaining count is blank for products that are out of stock. Show 0. Keep the shipment history as it is now.

| What you want | Action |
|---|---|
| Only answer the AI's question | **Answer** |
| Answer the question and have the implementation changed | **Request changes** |
| Change what counts as done | **Change criteria** |
| Stop the work for now, or continue it | **Pause**, **Resume** |
| Give up the task | **Cancel task**. You cannot resume it or save its patch afterwards |

Only the actions available right now appear at the bottom of the task. On a narrow screen, also look in **More actions**.

Requesting changes withdraws your earlier approval. When the task needs attention again, read **Review of requested changes**, then use **View diff** to confirm that the problem is fixed and the behavior you wanted to keep has not changed. If something is still wrong, you can ask again.

## Receive the result

### Receive a patch

1. If the changes are right, select **Approve changes**.
2. Select **Save patch**. You receive a file named like `sacty-xxxxxxxx.patch`.
3. In the target repository, check that the patch applies, then apply it. Use the name of the file you saved.

   ```sh
   git apply --check ~/Downloads/sacty-xxxxxxxx.patch
   git apply ~/Downloads/sacty-xxxxxxxx.patch
   ```

Neither approving nor saving applies the patch to your repository. After you apply it, test and commit as you usually do.

### Receive a PR

1. When the work passes verification and judgment, a draft PR is created automatically. While it is a draft, AI reviews the changes again and reads the CI results and comments. If it finds a problem it can fix, it may update the same PR.
2. When the task appears under "Needs attention", open it and read **PR review and CI status** and the next step.
3. Select **Open PR on GitHub**, and check the diff, CI, and comments on GitHub. This button only opens the PR.
4. If something needs to change, write it in **Request changes** in Sacty. While the PR is still a draft, the same PR is updated. Check the outcome in **Change requests to Sacty and replies**.
5. If it is right, mark the PR as ready on GitHub and merge it. The task is complete when Sacty finds the merge. To update it right away, select **Check merge status**.

**Do not merge while a review or a fix is in progress.** Also read the task first when you see one of these.

| Shown | Meaning |
|---|---|
| **Proposed fix · not applied** | There is a proposed fix that is not in the PR yet. If you merge first, the task completes without it |
| **Do not merge this PR** | There is a problem with this version or with a result it refers to. The message alone cannot stop a merge on GitHub |

GitHub comments are hints for the review, not instructions that are always followed. Write anything that must be fixed in **Request changes**. Approving the review on GitHub does not complete the task until you merge. For details, see [receiving a PR](../guide.md#pr-方式で受け取る) (Japanese).

## Report a problem after delivery

Open the audit on the original task and check the evidence for the affected delivery. Describe how to reproduce the problem and what happened. Keep the suggestion to draft a follow-up for review. See [Report a defect and review the evidence](../audit.en.md).

## Continue from a result

Research and planning do not create a PR. The result arrives on the screen. For research, read **Evidence** and **Unverified or undecided** as well as **Research findings**.

| What you want next | Action |
|---|---|
| Develop something based on this result | **Prepare development task**, above the result |
| Ask for planning, a draft page, or more research | **New task from this result**, at the bottom of the task |
| Redo it because an assumption is wrong | **Correct request** |

The first two only open a form that refers to the result. Nothing starts until you write what you want and select **Submit task**. Approval of the earlier task is not carried over.

To use several results, add them from **Use an earlier result (optional)** on the form. They are numbered `@1`, `@2`, and so on in the order you add them, so you can write "Follow the plan in @1, but keep the sort order from @2". You can use results from the same project.

If "The referenced results cannot be used with the current settings" appears while you are writing or when you reopen a draft, select **Remove references and continue**. The results are then no longer sent, so add what is needed to your request before you select **Submit task**. What you wrote is kept. You cannot submit while the references remain.

## When sending fails

**Sacty never automatically repeats a send that it could not confirm.** **Reconnect now** only reads the latest content again. First, check whether your message arrived.

### A new task

| Situation | What to do |
|---|---|
| You are told that the settings changed after you checked them | The task was not registered. Your input is still there. Read what changed, then select **Submit task** again |
| You are told that the kind you chose cannot be used right now | It has not been sent. Choose the **Kind of task** again. Even if "Choose automatically from the request" becomes unavailable, it does not change to development by itself |
| The issue already has a task, and the environment you chose is not applied to it. | No new task was registered. To continue the earlier task, set the environment back to automatic selection and submit, which opens that task. A task that is canceled or being canceled cannot be continued even if it opens. In that case, or to use the environment you chose, select **Write the request instead** and describe the work |
| It is unclear whether the task was registered, and the form is locked | Look in the list. If the task is there, open it. If not, select **Send the same content again**. Even if the first one arrived, the task is not registered twice |
| **What you sent** appears instead of the form | It is the record of what you sent, shown when, for example, the settings are no longer the same as when you sent it. Details that the record does not show, such as the images used, are left out. Continue in the same way as when the form is locked |
| It is unclear whether the task was registered, but you want to change it, or sending it again was refused because the settings changed | Make sure it is not in the list, then select **Rewrite as a separate task**. If the first one did arrive, you will have two tasks |
| You want to return to an unsent draft | Open **New task**. If the draft is not there, look in **Other drafts** |

### A change request or an answer

Open the same action on the same task again. The text you wrote is still there.

| Shown | What to do |
|---|---|
| **Your draft has been restored** | It has not been sent. Finish it and send it |
| **You have text written for an earlier version** | It has not been sent, and the task has moved on since. If it still applies, select **Reuse**. If not, select **Discard** |
| **There is input that could not be confirmed as sent** | It may have arrived. If the same text is in **Next record** or **History**, select **Discard**. If it is in neither, select **Reuse** |

**Reuse** only puts the text back in the field. It does not send it. Check the text before you send it.

### What is kept

| What you did | Unsent input |
|---|---|
| Moved to another screen, lost the connection, or selected **Reconnect now** | Kept |
| Reloaded the page or closed the tab | Lost |
| Changed the connection, signed out, or your token or sign-in expired | Lost |

Keep your own copy of long text before you send it. Some input, such as a plan you edited before approving, is lost just by closing the dialog.

## When a task stops

A stopped task appears under "Needs attention". Open it and read the reason and the next step at the top.

| Situation | What to do |
|---|---|
| It is waiting for an answer | **Answer**. To have the implementation changed as well, use **Request changes** |
| It failed because of a connection or authentication problem | Tell your operator the reason. Once it is fixed, select **Retry this step** |
| It stopped before the checks or findings were resolved | Read **Checks and decisions**, then add a failing example and the result you want in **Request changes** |
| A required check is not registered | After your operator adds it, select **Add checks and verify again** |
| The draft PR could not be created | Resolve the reason, then select **Create draft PR** |
| It is unclear whether the PR was written | Select **Verify publication**. Do not create another PR by hand |
| Cleanup of the execution environment did not finish | Ask your operator to check the connection, then select **Resume cleanup** |

If a task stays "In progress" for a long time without any change, check that the server side is running. If you started Sacty yourself, look at the terminal you started it from. For a shared console, ask your operator.

**Agents and costs** in **History** shows which AI was used and an estimate of the cost. The amount is converted at standard API prices and is not a bill.

## More details

These manuals are in Japanese.

| Topic | Manual |
|---|---|
| Detailed rules and the CLI | [Operation and recovery](../guide.md) (Japanese) |
| Editing a plan | [Correct and approve a plan](../guide.md#提案を直して承認する) (Japanese) |
| Reading changes that came back | [Check the returned changes](../guide.md#戻ってきた差分を確かめる) (Japanese) |
| What happens after a draft PR is created | [Automatic review of the PR](../guide.md#pr-を作った後の自動レビュー) (Japanese) |
| Recovery steps for each reason | [When a task stops](../guide.md#停止したとき) (Japanese) |
| Registering a project | [Register by Git URL](../git-project.md) (Japanese), [use a local repository](../local-project.md) (Japanese) |
| Records and permissions in a team | [Working with several people](../guide.md#複数人で使うとき) (Japanese) |
