# Intake, schedules and Jira

[日本語](automation.md)

## Register a rule

1. Open **New task → Manage intake**. Select a project. Pick a repository for GitHub if the project has more than one.
2. Choose the trigger and select **Preview**. GitHub and Jira rules require an admin token. Keep credentials in deployment settings, outside the rule and request.
3. Check the dates or matching items. Select existing items individually to import them on activation. Register the same conditions again to add existing items. Recheck tickets edited after selection. Automatic comments are off by default. A rule cannot approve an implementation.
4. Open **History & controls** to see the last check, skipped runs, errors and latest request. Pausing stops intake. It leaves accepted tasks and operations already in flight intact. External rules check updates from the paused period on resume. To change the conditions, pause the previous rule and preview the replacement.

`serve` and `work` check active rules. An external scheduler can also run `poll` for one pass through intake and reconciliation. A worker is still required to run the tasks. Concurrent processes using the same database share one task per occurrence, issue, pull request or ticket.

## GitHub

An issue label starts a proposal. A PR label or a requested reviewer starts a [review of the diff and discussion](pr-review.en.md). Trusted logins are the people who apply the label or request the review. The current label or assignment and the [issue event history](https://docs.github.com/en/rest/using-the-rest-api/issue-event-types) must agree. A label removed before a scan may never be seen.

With automatic posting enabled, a review started by this rule can post selected findings as a `COMMENT`. Reviews started manually stay manual. While findings remain unresolved, Sacty checks for author replies and commits on the same request. A new review request checks the latest revision even after earlier findings were resolved. A CI change alone does not trigger a new review after publication. The rule leaves pushes, approval and merging to people.

Compare later issue or ticket edits in the task details. They do not override accepted conditions. To retry a canceled issue, use `issue-retry ID -rev N`. For Jira, add `-retry ID` to the import command. Reconcile uncertain publication outcomes first.

## Schedules

Run research, inspection, planning, questions or epic preparation on a daily, weekly or monthly schedule. Preview the next three occurrences in the selected time zone. **Run once now** creates a real request without moving the schedule. A previous unfinished request prevents overlap.

- Weekdays range from 1 for Monday to 7 for Sunday. Dates past the end of the month use the last day.
- At daylight-saving transitions, a missing time moves to the next valid local time. A repeated time runs only once. After downtime, only the latest occurrence is eligible. A manual pause skips missed occurrences.
- A failed creation is checked again under the same occurrence key. Future runs remain scheduled.

## Jira

When prompted to choose a target, you can select [Multiple repositories](bundles.en.md). With reporting enabled, Sacty sends the original ticket a single message with the merged PR links after the parent finishes.

Define sites in deployment settings. The site allows posting with `report: true`. The person importing the ticket or registering the rule must also select delivery.

```yaml
jira:
  issues:
    edition: cloud
    url: https://example.atlassian.net
    projects: [shop]
    spaces: [SHOP]
    email: bot@example.org
    token: env:JIRA_TOKEN
    acceptance: customfield_10401
    report: true
  tracker:
    edition: data-center
    url: https://tickets.example.org/jira
    projects: [shop]
    spaces: [SHOP]
    token: op://automation/tracker/token
```

`projects` names Sacty projects. Use `spaces` to restrict Jira project keys and `acceptance` to read a custom acceptance field. The control service uses email and an API token for Cloud, or a bearer token for Data Center. HTTP is reserved for loopback tests.

In **New task → Kind of task → Import from a ticket**, choose the connection and enter a key or the registered site's `/browse/SHOP-42` URL. Select a change target if multiple repositories are available. Repeat the import if the ticket changed during selection. The site and immutable issue ID identify an earlier task even after a key change. The request includes the description, acceptance criteria, comments and summaries of related issues with links. Check the original ticket when the console reports that content was shortened. The PR title carries the ticket key.

For automatic intake, select a project, optional label and optional JQL condition without sorting. Specify trusted reporters by Cloud `accountId` or Data Center user key. Existing tickets excluded at registration remain excluded even when edited. Select them again under the same rule or import them manually.

Completion posts a comment visible to readers of the original issue. Check the audience before enabling notifications. Status is never changed. After a refusal, correct access and use `jira-report ID -rev N` to retry only the notification. After an uncertain response this command only looks up the comment. If a person confirms it is missing, wait at least ten minutes and add `-missing` to check again and resend if necessary.

The [Cloud search API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/) and [Data Center search API](https://developer.atlassian.com/server/jira/platform/rest/v10002/api-group-search/) are tested against local fixtures. Verify search, visibility, permissions and reconciliation on your installation. No legacy Server version has been qualified.

## CLI and HTTP

```sh
sacty-v2 inbox
sacty-v2 -json intake-preview < subscription.json
sacty-v2 subscribe < registration.json
sacty-v2 intake-action RULE_ID -rev N -action pause
sacty-v2 poll
sacty-v2 jira -project shop -site issues -ticket SHOP-42 -target api -report
```

Use one line below as `subscription.json`. Submit `{"subscription": …, "preview": "digest from preview", "past": []}` as `registration.json`. Put the `fingerprint` of each selected existing item in `past`.

```jsonl
{"kind":"schedule","project":"shop","target":"api","mode":"research","title":"Monthly dependency review","request":"Summarize changes from last month","calendar":{"frequency":"monthly","day":"last","time":"09:00","zone":"Asia/Tokyo"}}
{"kind":"github","project":"shop","target":"api","event":"pr-label","match":"review","actors":["maintainer"],"post":false}
{"kind":"jira","project":"shop","site":"issues","space":"SHOP","label":"ready","query":"status = Open","actors":["reporter-id"]}
```

Use the global option `-admin-ref env:SACTY_ADMIN` for remote administration. See [request types](../packages/contracts/src/automation.ts).

| Operation | Endpoint |
|---|---|
| List and poll | `GET /api/inbox` and `POST /api/intake/poll` with `{}` |
| Schedule preview, register and control | `POST /api/intake/preview`, `/api/schedules`, `/api/intake/action` |
| External rule preview, register and control | `POST /api/admin/intake/preview`, `/api/admin/intake`, `/api/admin/intake/action` |
| Import, notify or reconcile, confirm missing and resend | `POST /api/jira`, `/api/tasks/{id}/jira-report`, `/api/tasks/{id}/jira-resend` |
| Retry a canceled issue | `POST /api/tasks/{id}/issue-retry` |
