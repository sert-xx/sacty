# Work on a registered external resource

[日本語](operations.md) · [Operator settings](settings.md) (Japanese) · [Proxy contract](../api/credential-proxy-v1.yaml)

Choose **New task** and then **Registered actions**. Check the connection, the target and who will see the change. For example, to stop accepting orders at warehouse A, select the status for that warehouse. No repository is needed.

| Choice | What happens |
|---|---|
| Read current value | Reads the value and version without using AI. |
| Draft only | Asks an agent for a suggestion. The external service is never updated. |
| Request update | Entering `closed` in the value field authorizes that update without a second approval. |

The value field takes precedence over the instruction. Use **Draft only** if undecided. If you leave the value blank on an update, the agent proposes a value. You choose what to write. Sacty can proceed directly for a narrow instruction such as `Set to "closed"` if the grounded answer matches the literal and has no assumptions or open questions. Commands embedded in source material do not authorize writes.

The task retains the requester, readings, proposal, versions and history. Drafting sends the instruction and current value to the registered AI provider. Never register a field containing sensitive data. To correct a completed action, select **Create a follow-up from this result**. The original stays intact.

## If something changes

- You can cancel until the intent to send is committed. If sending wins the race, refresh the task.
- A version conflict triggers a fresh read. Review the new value before deciding. If it already matches, no write is needed.
- **Check without resending** is read-only, including after lost responses or restarts. Other writes on the target wait for reconciliation. The task distinguishes a matching value from a verified write.
- Retry after a known failure to send, or when absence is confirmed at least ten minutes after the sending deadline. If verification remains inconclusive, check the external history and confirm sending has stopped. After the same waiting period, **Close without confirmation** releases the hold. It records neither a successful write nor a reversal.

## Limits on external calls

Sacty starts at most 10 requests in any rolling second for each combination of service and origin (scheme, host and port). Projects on one Jira site share a limit. Confluence and Jira on the same host have separate limits, as do GitHub and a separate GitHub Enterprise Server. Cancelling a queued request prevents it from being sent. After a write starts, Sacty continues checking the result.

Each registered action runs in its own container. The controller and the standard Manager reserve the following allowances from launch until one second after completion. They include reads and conflict checks, so a task may wait even if another one used fewer requests.

| Target | Read or reconcile | Update |
|---|---:|---:|
| Confluence | 2 | 5 |
| JSON field | 1 | 3 |

A launch waits up to 30 seconds. A page or JSON field request waits up to 12 seconds to be sent. An earlier deadline on an update takes precedence. If verification times out after a write, reconcile the result before trying again.

Limits apply per process. The standard proxy and direct mode also limit individual HTTP sends. A custom proxy must limit its own traffic. Workers that continue after a lost connection can still send requests. For a combined limit across controllers or independent CLI processes, enforce it at a shared egress point. Each GitHub CLI invocation counts once. Extra requests inside `gh`, Git transfers and AI calls are outside this limit. The destination's own limits still apply.

## Register a connection

Add the following to the [operator settings](settings.md) (Japanese). This example assumes `inventory` is a `projects` entry with `source: notes` and `local` runs a compatible Runtime image on Docker. Limit network access and the upstream account to what the task requires.

```yaml
operations:
  stock:
    project: inventory
    backend: local
    label: "Warehouse A · order status"
    effect: "Changes the order status shown to customers."
    adapter: json-field
    resource: https://api.example.org/warehouses/a
    field: status
    values: [open, closed]
    route: standard
    secret: "op://Automation/Warehouse/token"
```

- Name the target in `label`. Describe who is affected and how in `effect`. The `values` list is optional. Values occupy one line of up to 500 characters with no surrounding whitespace.
- For a [Git project](git-project.md) (Japanese), include `project_url` matching the registered Git URL. The project must allow research without a repository. Registrations are operator-owned.
- With [Agent Manager](manager.md) (Japanese), configure the same connection on the Manager. Match `backend` to its `-as` name. Set `SACTY_CONFIG` or `SACTY_PROJECTS_JSON` there for Git registrations. Restart after changing configuration.
- For `adapter: confluence` set `resource` to a [dedicated page](pages.md) (Japanese) name and omit `field` and `secret`. The standard route uses the page credential. Only the introduction is replaced. First publish through the page workflow to record the complete document and receipt, including when upgrading a ledger that only stored a receipt. Both workflows share the same ledger. Drafts and unexpected edits stop the action. Restore the exact original body and location, then resolve the draft and retry. Confirm the value against the newer version. To retain the external edits, register and publish a different dedicated page. One-off actions cannot create or delete pages.

### Routes

| `route` | Setup |
|---|---|
| `standard` | Use the bundled proxy. Reference a keychain item, `env:NAME` or `op://vault/item/field`. Install and sign in to the 1Password CLI on the execution manager when using an `op://` reference. Only the proxy receives the resolved token over stdin. |
| `external` | Set `proxy_image`. Its environment provides the registration and credentials. Docker runs `timeout 180 /usr/local/bin/sacty-proxy`. Kubernetes runs `/usr/local/bin/sacty-proxy` with a 180-second Pod deadline. |
| `disabled` | Direct access. A dedicated runtime environment provides a variable named `SACTY_OPERATION_TOKEN_` followed by uppercase `digest([connection,destination])`. This route cannot isolate credentials. If injection is unavailable, use standard. Never bake tokens into images. |

Omit `secret` for external and direct connections. The AI sees the same instruction and connection name on all routes. There is no fallback between routes. An action uses a dedicated environment without a source checkout, separate from the AI session.

The proxy binds only to `127.0.0.1:14673` in the same Docker network namespace or Kubernetes Pod. **It does not authenticate callers.** Keep the port private and the namespace free of untrusted processes. This setting does not reroute ordinary Git, PRs, notifications, page publication or AI connections.

### JSON service requirements

`resource` is one fixed HTTPS URL. `field` is a top-level string. GET must return UTF-8 JSON (at most 65,536 bytes) and a strong ETag. Sacty sends a single-field PATCH with `application/merge-patch+json`, `If-Match` and `Idempotency-Key` and verifies with a fresh GET. Requests use Bearer authentication and never follow redirects.

The server must enforce the condition and issue a fresh version per change. Return the most recently applied key in `Sacty-Last-Operation` to identify the writer after a lost response. For a custom proxy, the field destination is `digest(["json-field",resource,field])`. See [hash conventions and connection tests](credential-proxy.md) (Japanese).

For the direct Confluence variable name, use `destination = digest(["confluence",site,mock_url,space,parent,title])`. Use an empty string for `mock_url` on a live service. The separate hash for the proxy protocol includes the page ID.

An empty string is a valid current value. Clearing a field, numbers, arrays and null are unsupported. For direct access, compute the variable name for the example above without entering a token.

```sh
node -e '
const hash = data => require("node:crypto").createHash("sha256").update(JSON.stringify(data)).digest("hex")
const destination = hash(["json-field","https://api.example.org/warehouses/a","status"])
console.log("SACTY_OPERATION_TOKEN_" + hash(["stock", destination]).toUpperCase())
'
```

## CLI and HTTP

Run these examples from the extracted archive or the built source directory with your project registration and `sacty-v2.yaml` in place. **If you use the [side-by-side setup](coexist-v1.md) (Japanese), change to the separate directory containing your `./v2` wrapper and use `./v2` in place of `bin/sacty-v2` throughout.**

Submitting or updating a task only records the request. Run `serve` or `work` with the same settings and data store to process it.

First, list the registered connections. Check the target and its effect.

```sh
bin/sacty-v2 operations
```

Save the following as `request.json`, replacing `binding` with the value for `stock`. This example reads the status without changing it.

```json
{
  "connection": "stock",
  "binding": "<binding from operations>",
  "instruction": "Check the current order status at warehouse A.",
  "intent": "inspect"
}
```

```sh
bin/sacty-v2 operate -key warehouse-a-status-01 < request.json
```

Use the same key and body when retrying the same request. Choose a new key for a new task. To request a change, use `replace` and give an explicit instruction. **Setting `value` (for example, `"closed"`) authorizes the update without another confirmation.** Only send the following command if a task needs a decision. Replace `TASK_ID` with its ID and check the revision and action in `decision.json` first.

```sh
bin/sacty-v2 operation-decision TASK_ID < decision.json
```

Use `GET /api/operations`, `POST /api/operations` (requires `Idempotency-Key`) and `POST /api/tasks/{id}/operation`. Choose `inspect`, `suggest` or `replace` as the `intent`. To reference an earlier completed action on the same registration, pass its ID as `previous`.

For a question, `decision.json` could be `{"revision":4,"action":"replace","value":"closed"}`. Use the latest task revision. For `reconcile`, `retry` or `cancel`, omit `value`. To close an inconclusive attempt use `action: abandon`, `attempt` set to the original `operation.attempt.key` and `verified: true` after manual verification.
