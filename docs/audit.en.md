# Investigate a problem after delivery

[日本語](audit.md) · [User guide](user/README.en.md)

Open **Delivery audit** on the completed task. For a sorting bug, for example, note the input, the order you expected and the order you saw.

1. Open the decision or check in **Original records**. Use **Previous delivery** to inspect an earlier version. A delivery number identifies the task revision at completion. The audit has its own revision.
2. Choose **Link a problem**. Pick a record or the whole delivery, then describe the steps and outcome. For a bundle, start from the parent. Everyone with access to the task can see the report. Leave out credentials and personal information.
3. Choose **Record a decision** to keep the issue for follow-up or dismiss it with a reason. A later report needs a new decision. If a record changes while you are writing, check the update before saving.
4. **Draft a follow-up** opens a form after you choose to keep an issue. Review the latest report, the unconfirmed suggestion, the scope and the destination before submitting. Some records also let you start a separate study. Neither action automatically changes a rule or repository.

## What Sacty checks

- Compare the delivered change against verification, the final decision and the approved version or confirmed append. Look for unresolved findings, repeated returns of the same change and repeated failure diagnostics.
- Distinguish a different merged version, partial application of a bundle and unsuccessful combination checks. A different merge cannot approve the Sacty change.
- Check saved results, inputs to reviews of existing PRs and recorded external outcomes against available original evidence.

“Checked before previous delivery” marks a successful check of the same change recorded by the previous delivery. Check whether it covered the reported case. An unmarked record does not prove the check ran again.

A clean audit means no warning signs were found in the records examined. Sacty does not rerun tests or continuously monitor production or merged PRs. It reports unavailable records, incomplete discussions and unknown merge outcomes separately.

To include comments up to the merge, wait for `serve` or `work` to detect it automatically. If you check the merge state manually or run `reconcile` first, the recorded comments may predate the merge. Check the PR on GitHub if the audit reports missing discussion. Rescanning does not change the delivery record.

Ordinary draft PRs are checked on confirmed merge, patches on acceptance, and appends to another PR after checking the selected findings were fixed. If configured to publish only after approval, the receipt is for publication and may have no merge evidence. Research is checked on delivery. Bundle members are checked together at completion or cancellation after approval. Existing completed history is not backfilled.

## Analysis and recovery

The controller checks pending deliveries. With the CLI alone, run `bin/sacty-v2 work -drain` to process waiting work. Normal deliveries and missing evidence alone do not trigger another model call. For a current delivery with warning signs or reports, a separate session uses idle capacity to suggest a cause and prevention steps. It receives categories, report counts, record numbers and whether a verification was already available at the previous delivery. **Earlier check** means the same patch was checked before. Look at whether that check exercised the reported condition. Its age alone does not signal a failure. It receives no free-form reports, patches, logs or source files. The cause may remain unknown. A study or follow-up that you submit separately can include text from your draft.

Analysis attempts and costs are separate from the original task. After restoring access, or when a report arrives after analysis, review the extra cost before retrying. Earlier deliveries remain available for reports and decisions. New analyses require the current delivery. Cleanup can recover a completed answer without repeating the analysis. Recheck missing records after restoring them. An audit failure cannot revoke acceptance or delivery.

## CLI and HTTP API

```sh
bin/sacty-v2 audit "$ID"
bin/sacty-v2 audit "$ID" -delivery 34
bin/sacty-v2 audit-report "$ID" -delivery 34 -rev 2 -ref decision-1 -note 'Equal totals B, A appear as A, B'
bin/sacty-v2 audit "$ID" -delivery 34
bin/sacty-v2 audit-assess "$ID" -delivery 34 -rev 5 -choice keep -reason 'Add an example with a tie'
```

Replace the example numbers with the delivery number (`-delivery`) and the latest audit revision (`-rev`). Optionally pass `-task CHILD_ID` and `-ref REF` to identify an original record. Use `dismiss` to decline. The same ID and revision flags work with `audit-retry`, `audit-cleanup` and `audit-rescan`.

`GET /api/tasks/{id}/audit` reads the latest audit, or `null` before a delivery. Append `?delivery=34` for a specific delivery. Send actions to `POST /api/tasks/{id}/audit`.

```json
{"kind":"report","delivery":34,"revision":2,"note":"Equal totals B, A appear as A, B","ref":"decision-1"}
```

All actions require `delivery` and `revision`. Use `report` with `note` and optional `ref` and child `task`, `assess` with `choice` and `reason`, or `retry`, `cleanup` or `rescan`. Identity comes from the connection. If a response is lost or the revision conflicts, read again and check for the report or decision before resubmitting.
