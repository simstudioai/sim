# KB connector file size handling

Read this when a change touches a knowledge-base connector under `apps/sim/connectors/` that downloads file content.

The connector size pattern in `apps/sim/connectors/utils.ts` exists for one risk: a connector downloading **arbitrary, user-controlled file bytes** that the source does not hard-cap. Apply it by that risk, not by the connector's name.

Helpers:

- `CONNECTOR_MAX_FILE_BYTES`: shared per-file cap (aligned with the manual KB upload limit)
- `readBodyWithLimit`: stream a download body to a Buffer with a hard byte cap (null on overflow)
- `stubOrSkipBySize`: listing-time skip when the reported size exceeds the cap
- `markSkipped` / `sizeLimitSkipReason`: surface oversized files as failed (skipped) KB rows
- `ConnectorFileTooLargeError`: thrown mid-download when the listing under-reported size

Use the pattern when the connector downloads file content via a stream or `download_url` where the user controls the size:

- file-storage connectors: Dropbox, OneDrive, SharePoint, Google Drive, S3, GitHub, GitLab, Azure DevOps
- any connector that fetches a file via a download URL even if it is not a storage service (e.g. the Zoom transcript `.vtt`)

For those, require all three:

- stream the body with `readBodyWithLimit(resp, CONNECTOR_MAX_FILE_BYTES)`, never raw `response.text()`/`response.arrayBuffer()`
- skip oversize at listing (`stubOrSkipBySize` with the reported size) and again at fetch time (overflow -> `markSkipped`), since the listing size can be missing or under-reported
- never drop or truncate silently: oversized files become content-less failed rows carrying `skippedReason`, so they stay visible in the KB UI

Skip the pattern when the source already bounds the payload:

- pure API/structured-data connectors (Jira, Linear, Sentry, Slack, Zendesk, Gmail, ...): paginated JSON/text; apply normal pagination + concurrency bounds instead
- native-document connectors whose platform caps each document

Some connectors also budget the response body (google-docs `MAX_DOCS_RESPONSE_BYTES`, google-sheets `MAX_CONTENT_BYTES`, a remaining-bytes budget in notion); Confluence attachments use the full file pattern. Follow the connector's existing approach rather than adding a cap to every `response.json()`.

Litmus test: "Can a user make this one fetch arbitrarily large, with nothing upstream stopping it?" Yes -> use the pattern. No (platform hard-cap, or already paginated) -> a per-file byte cap adds noise, not safety. Borderline: a user-configured or self-hosted endpoint with no platform cap (e.g. Obsidian): bound it only if the content is genuinely unbounded.
