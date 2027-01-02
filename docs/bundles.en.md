# Change several repositories together

[日本語](bundles.md) · [User guide](user/README.en.md)

You can ask for changes to an API and a client that use a shared specification. The task list shows one request. Selecting a single target keeps the ordinary workflow.

## Submit the request

1. Under **New task**, choose a project registered from Git, describe the work and select **Add repository**. You can also start here when Jira asks which repositories to use.
2. Select **Change** for the API and client. Use **Reference** for the specification. Under **Verify first** on the client, select the API if the client needs a verified API candidate. Leave independent work unordered so it can run in parallel as slots become available.
3. **Request a plan** fixes the base commits and project rules. Sacty gathers the reference material and a proposal for each change, then presents one plan.
4. Check the contract, compatibility during rollout, and rollout and rollback steps. For example, adding an optional field lets you ship the new API while the old client is still in use. Request a revision if either intermediate state would be unsafe.
5. Use **Edit repository plan** to adjust individual criteria. Choose the PR merge order and select **Approve plan and start work**. The merge order can differ from the order in which candidates need verification.

## Before merging

Each change goes through checks and review. In PR mode you may see drafts before the combined tests finish. **Wait for the parent task's required tests before merging.** Check CI, comments and branch protection on GitHub too. Sacty cannot block a merge on GitHub or merge several PRs atomically.

- For a failed test, check the versions and output. Open the affected repository's **Details** to request a correction. Sacty updates the same PR and reruns checks using the changed version. Other results remain valid.
- **Unverified** means evidence is missing. Restore the environment or connection and retry that test. A required test holds up delivery. An optional test stays visible as unverified.
- Review and merge the PRs in the agreed order. One merge alone does not complete the parent. In patch mode accept each patch. Canceling stops unfinished work. It cannot retract requests already sent or undo an existing PR or merge.

## Registration

Example `repositories.yaml` in the [Git project](git-project.md) (Japanese). Each target appears in a folder named after it. The project supplies the actual `spec/verify.mjs` and `spec/mobile.mjs` tests.

```yaml
repositories:
  api: { repository: https://github.com/example/stock.git, branch: main, environments: [node] }
  web: { repository: https://github.com/example/web.git, branch: main, environments: [node] }
  spec: { repository: https://github.com/example/contracts.git, branch: main }
combinations:
  integration:
    targets: [api, web, spec]
    environment: pair
    checks: [[node, spec/verify.mjs]]
  mobile:
    targets: [web, spec]
    environment: browser
    checks: [[node, spec/mobile.mjs]]
    required: false
```

Checks are required unless marked optional. Register required checks that connect all change targets using the selected repositories. A multi-repository request needs at least one such combination. With a single change and a reference, define a check covering both. Reference targets use their base versions. All targets must be available on the chosen backend. For direct Runtime fetches, use one GitHub host and a task workspace.

Allow the project context and each target under `git_access` in the operator settings. Add these entries to `environments`, using your prebuilt images and the actual test commands for your project. The environment's mandatory commands cannot be omitted. The Git definition can only select known commands.

```yaml
environments:
  node:
    image: example/node:1
    checks: [[node, --test]]
  pair:
    image: example/contract-tests:1
    selectable_checks: [[node, spec/verify.mjs]]
  browser:
    image: example/browser-tests:1
    selectable_checks: [[node, spec/mobile.mjs]]
```

## CLI and API

Run these examples from the extracted archive or the built source directory with your project registration and `sacty-v2.yaml` in place. **If you use the [side-by-side setup](coexist-v1.md) (Japanese), change to the separate directory containing your `./v2` wrapper and use `./v2` in place of `bin/sacty-v2` throughout.**

Submitting or updating a task only records the request. Run `serve` or `work` with the same settings and data store to process it. These examples use `jq`.

Save this example as `request.json`. If a response is lost, reuse the same person, request and key.

```json
{
  "project": "shop",
  "title": "Display remaining stock",
  "request": "Report zero on oversell and show it in the UI. Keep the old client working.",
  "targets": [
    {"target":"api", "role":"change", "environment":"node"},
    {"target":"web", "role":"change", "after":["api"]},
    {"target":"spec", "role":"reference"}
  ]
}
```

```sh
bin/sacty-v2 -json bundle -key stock-042 < request.json > bundle.json
ID=$(jq -er '.id' bundle.json)
bin/sacty-v2 -json show "$ID"
```

`ID` now holds the parent task ID. See `coordination` for targets, tests and order. Once the combined proposal arrives, prepare a file for review.

```sh
bin/sacty-v2 -json show "$ID" | jq '{revision: .task.revision, brief: .task.brief, order: .coordination.order}' > approval.json
```

Use three entries in `brief.approach` for the contract, compatibility and rollout. Add `answer` for open questions. To edit a repository proposal, put its complete brief under the target name in `revisions`. Check the file before running `bin/sacty-v2 bundle-approve "$ID" < approval.json`. To rerun a failed or unverified test use `bin/sacty-v2 combination-retry "$ID" -rev N -name integration`. Replace `N` with the current parent revision.

| Operation | HTTP |
|---|---|
| Submit | `POST /api/bundles` with the request JSON and `Idempotency-Key` |
| Progress | `GET /api/tasks/{id}` |
| Approve | `POST /api/tasks/{id}/bundle-approve` with the reviewed JSON |
| Retry | `POST /api/tasks/{id}/combination-retry` with `{"revision":12,"name":"integration"}` |

Use the [normal API connection](architecture.md) (Japanese). If the revision changes, read and review the current evidence again.
