# Review an existing pull request

[日本語](pr-review.md)

Select **Review a PR** under **Kind of task** on the new task screen. Choose a project, select a repository if needed and enter the pull request URL. **Check GitHub access** reports read access, issue support and reported push permission without writing. A branch rule or the token's scope may still prevent a commit or a comment.

## Start a review

1. Request a review. Reopening the same pull request keeps its history. A pull request published by Sacty takes you to the originating request. A fork is reviewed using the diff only. Sacty does not run its code.
2. Check the base and head, CI, review areas, remaining risk, evidence, gaps and suggested human checks. An incomplete review stays incomplete. A high risk, such as irreversible data loss, can remain even with no findings. The risk does not trigger approval or changes.
3. Choose findings, explain any you skip and use **Post to GitHub**. This sends a single comment review with the summary and selected line comments. It neither approves nor requests changes. Use **Check updates and review again** after replies and pushes. Replies alone cannot prove that code changed. Posted findings are not sent again. After a partial fix, a finding can retain its identity and use evidence from the updated line. The repair covers only the remaining issue. An unclear match stays pending.

## Recover after an image update

Reusing a tag does not change the image ID pinned to the task. Restore the original image if possible. Otherwise, have an operator change only the image reference on the same backend, using a different local Docker tag or a new registry digest. Reload the settings. On the blocked review, choose **Check updates and review again** or run `review-refresh ID -rev N`.

Once Sacty verifies the new image, the review starts a new round. Earlier posts remain on record. Observations from the interrupted round stay in its history. A completed review with unchanged inputs does not start a new round. Wait for any active execution and workspace cleanup to finish first.

## Continue the work

1. To take over a fix, select open findings and request a repair. It starts at the author's head and runs the configured checks and review. Inspect the exact proposed commit, its destination and its digest. Only explicit confirmation can append to the same branch. A moved head or missing push access leaves a patch for inspection where implementation is available. An existing fork remains diff-only.
2. Sacty checks the selected findings again after the commit. The author decides when to merge. For an uncertain write, use reconciliation. It does not resend. A fresh confirmation becomes available after ten minutes only if a complete lookup establishes absence or the original branch head is verified unchanged.

## GitHub Enterprise Server

Add the DNS name under `git_access.github_hosts` and allow the corresponding Git URLs under `git_access.repositories`. Use the same host in `repositories.yaml`. Sign in with `gh auth login --hostname code.example.org` on the control host. Supply separate Git credentials for reading configuration and host-specific credentials for remote workers. Install the required CA in each trust store or provide a public CA bundle at `/etc/sacty/github/code.example.org.crt`. Bare `owner/repo` names continue to mean GitHub.com.

GitHub.com was exercised with private trial pull requests. Enterprise routing and the expected-head check were tested with mock APIs only. No Enterprise Server version has been certified. Verify the target version, permissions, CA, CI status and GraphQL commit support before deployment. Use patch delivery if the required operations are unavailable.

## CLI and HTTP

Use `bin/sacty-v2 review-pr -project shop -target api -url https://code.example.org/team/shop/pull/42` or send `project`, `target` and `url` to `POST /api/reviews`. Check `bin/sacty-v2 -json show "$id"` for the latest version and finding IDs.

For each action, use the name below as a subcommand or send a POST to `/api/tasks/{id}/{action}`. Pass `-rev` on the command line or `revision` in JSON.

| Action | Additional input |
|---|---|
| `review-refresh`, `review-reconcile` | None |
| `review-post`, `review-repair` | `-select` with comma-separated IDs or the JSON array `selected`. For a partial post use `-omit` or `omitted` to explain excluded items |
| `review-stop` | Record an uncertain post after ten minutes and suppress resends |
| `repair-patch` | Same digest as an append. End the write path and collect the patch. Allow four minutes for an uncertain commit. Existing commits remain intact |
| `repair-append` | `-digest` or `digest` for the verified changes |

Each operation takes the current revision. For a repair, use the ID, revision and digest of the repair request.
