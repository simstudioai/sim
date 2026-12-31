# Federated Search access and connector behavior

This describes the live enterprise-search path. Credential Groups and ordinary knowledge-base indexing retain their existing behavior. Enterprise Search uses this live backend. The legacy indexed backend and its runtime toggle have been removed. Live Search sources do not create content-indexing jobs, and queued content or persisted-directory jobs stop before crawling, embedding, or building ACL snapshots. Ordinary KB jobs remain enabled. Administrators can still maintain GitLab CSV grants, and request-time source permission checks remain required.

## Admin and member surfaces

- **Sources** controls integration availability and account mode per integration.
- **Member accounts** has no resource configuration. A member connects their own account under Integrations, and searches content that account can access through the provider API. A member can add several accounts of one provider, such as Google Drive in two tenants; each is searched and cited separately, and every search counts them toward its account limit. Old member resource filters are ignored and cleared when settings are saved.
- **Service account** selects an admin-managed source. Its connection owns the resource settings; Sources does not duplicate them. GitHub uses one GitHub App source per repository instead of a single selected source. A member still connects their own account, except for GitLab. Search returns the intersection of the member's provider permissions and the source's current resource boundary.
- GitLab is always service-account mode. A source whose uploaded CSV permissions grant the member no project is left out of their searches rather than reported unavailable on each one; a source checked against GitLab itself stays listed and its session decides. Slack and Jira currently support member mode only.
- Removing a source integration prevents subsequent account resolution, searches, and reads. Paused, archived, deleted, wrong-organization, wrong-provider, and unapproved service sources cannot authorize search.

The Search assistant exposes the dedicated search/read tools. It cannot discover or execute integration tools through `search_integration_tools`, `call_integration_tool`, or direct provider-tool names. The broader assistant outside Search retains its integration tools.

## Common request pipeline

1. Authorize the acting member against the canonical organization/workspace and resolve that member's current provider grant.
2. Load the integration's current mode and availability. In service mode, independently load and resolve the configured source credential within that organization.
3. Search the member's provider API or personal Coda MCP. Push resource restrictions into the provider query where supported to improve recall. Native queries may narrow these restrictions, but cannot override the independent checks. One call may send up to four native queries per account (`MAX_NATIVE_QUERIES_PER_ACCOUNT`), such as alternative phrasings (Slack keyword search does not honor OR) or several GitHub/GitLab kinds. The account opens one session whose request budget is one search's budget per query, shared by its queries, and each query reports its own status and cursor under its `queryIndex`. Results from every query and account merge by reciprocal rank fusion, so a document several queries return ranks above one found once. Fusion scores only compare ranks within one account, so a plain query orders the merged results by the query terms each result's title and preview hold, then the terms its title holds, then how much of its title the terms make up; fusion breaks the remaining ties. Date-sorted, queryless and native-query searches keep fusion order.
4. In service mode, use the source credential to verify each candidate against the source's current permissions and resource settings. Content still comes from the member's connection. Drop candidates that cannot be verified before projecting titles, snippets, or citations to the assistant.
5. Bind document references to the member, owner scope, provider, and account. On a read, resolve access again, verify the source before reading, and check current source settings again before returning content. GitLab additionally validates ACLs against fresh content metadata.

Permission caches are local to a request. Provider failures and bounded/incomplete retrieval are reported as unavailable or partial; empty results do not prove that no matching documents exist. No vector index is consulted by this path.

## First-party sources

Sim Meetings is searched beside the connected accounts but is not one of them: it has no provider catalog entry, account, approval, activity or expert ranking, so a member with nothing connected is still asked to connect something. Its registry is `first-party.ts`. `firstPartyReader` decides from the principal, never from a caller's label, whether a search may include it: a signed-in person, their API key or OAuth app, and their own organization chat may; a workflow, a Slack conversation and a benchmark may not. Plain searches read it; native queries do not. Its document IDs start with `sim:` and are bound to the reader like any other, and a read checks access again.

## Connectors

### Google Drive

Member mode searches Drive with the member's OAuth token, including accessible Docs, Sheets, Slides, and supported files. Service mode uses a Google Workspace service account with domain-wide delegation. The connected identity is obtained from Drive; Directory verifies active users and the same Workspace customer before delegation.

For an explicit source user list, source-side verification tries those users' delegated tokens, with a six-user request cap. With all users selected, it delegates to the connected Workspace member. An external connected reader cannot be impersonated in that Workspace, so verification falls back to the verified source administrator and reports partial coverage. This does not enumerate every employee's private Drive.

The source credential must be able to read the file. Selected folders, accessible subfolders, shared-drive IDs, and file types are checked using source-side metadata. Folder queries narrow candidate retrieval; metadata verification remains authoritative. A member's personal file outside the configured source scope is excluded even if their OAuth token can read it. Folder expansion and ancestry traversal are bounded and may report partial coverage.

Text-bearing PDF and DOCX files are downloaded with the member credential after checking `capabilities.canDownload`, then parsed with the shared document parsers. The download is capped at 4 MiB of decoded bytes; PDF extraction is complete or unavailable, with a 100-page and 1 MiB text limit. DOCX archives are checked before parsing (10 MiB total expanded, 4 MiB per entry), with a 1 MiB extracted-text limit. Complete DOCX reads additionally bound the expanded conversion graph to 50,000 nodes and 2 MiB of model strings before HTML rendering, use built-in styles without embedding image bytes, and reject conversion failures instead of retrying a lossy fallback. MIME/signature mismatches, password protection, malformed files, and documents with no extractable text fail explicitly; this path does not perform OCR. Existing source links and bounded comments/replies remain in successful reads. Other unsupported binary formats return labeled metadata only.

### Gmail

Member mode searches the connected mailbox using Gmail message search operators. Service mode requires Workspace delegation and verifies the connected mailbox's email through Gmail, then validates its active Directory identity/customer and any selected source user list. Delegation targets that same mailbox; it never substitutes another user's mailbox. The admin label picker browses the delegated administrator's mailbox but stores label names, since custom label IDs differ between mailboxes.

For a source configured with **Labels = INBOX**:

1. Search the member's Gmail connection with the user's query plus the INBOX label restriction and configured category exclusions.
2. Fetch each candidate's metadata under the source's delegated token for that member's mailbox.
3. Check the message's current `labelIds` against INBOX. Custom labels are resolved in that mailbox; labels may differ across users.
4. Apply the source's rolling date range, Promotions/Social exclusions, and custom Gmail query. A custom query is verified through a source-side message search restricted by the message's RFC Message-ID, followed by exact Gmail message-ID matching.
5. Return only verified messages. Reading a result keeps that message as the anchor, derives its thread from a fresh provider response, and fetches thread metadata before selecting at most seven sibling candidates. Every sibling passes the same source boundary before its body is fetched. The anchor and all included siblings are checked again against current source settings before any conversation content is returned; stale labels from the read cannot authorize the final response.

Conversation output is chronological and attributes each message to its author, timestamp and message URL. Search filters identify the anchor; context may have different timestamps or wording, while organization source restrictions always apply to each message. Each formatted message is capped at 24,000 characters. MIME traversal is capped at 32 levels and 256 parts, chooses one alternative body, and excludes named attachments. Missing external bodies are labeled as previews. The reader marks omitted or truncated context explicitly and does not download attachments. Thread metadata and each body use the shared response-size limit and request budget.

Selected labels are alternatives. Source date/query settings are authoritative result checks; pagination may be necessary to find more allowed candidates. Custom-query pages are reduced to fit the additional permission-check requests while preserving Gmail's continuation token. The existing source defaults exclude Promotions and Social unless disabled. Google documents that API search matches messages and differs from Gmail UI thread matching and alias expansion: [Gmail filtering guide](https://developers.google.com/workspace/gmail/api/guides/filtering).

### Google Calendar

Member mode searches calendars accessible through the member's account. A meeting visible in several calendars is returned once, preferring the member's primary calendar, and date-bounded agendas are ordered by scheduled start across calendars. Service mode verifies the account's primary-calendar identity, Directory customer, and source user selection before delegating to that same Workspace user. Selected calendar IDs constrain retrieval and source verification; `primary` means that member's primary calendar. The admin picker browses the delegated administrator's calendar list and stores `primary` as a per-member alias. Service search delegates with only `calendar.events.readonly` (plus `admin.directory.user.readonly` for the Directory check), the same scope as the indexed crawl; all-day events take the calendar's time zone from the events list response. The picker additionally needs `calendar.readonly` ([CalendarList authorization](https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list)).

Each event must exist under the source's delegated token, be in an allowed calendar, not be cancelled, and overlap the source's configured rolling time window. The existing default is 30 days before and after the request. A stable UTC-day envelope around that window is intersected with the user's date bounds in the provider query, ensuring recurring events expand and query bounds stay stable between pages. The exact rolling source window is still checked for each result. Nonoverlapping date ranges return no results; continuations spanning a UTC-day change may require a fresh search. A source search query is checked with Calendar's event search and exact event-ID matching. All-day events use the calendar's timezone. Attendee details follow the source's include-attendees setting. The member's API access still determines which event details they can see.

### Slack

Member mode only. Search uses the connected user's Slack real-time search grant and provider search syntax. Date bounds are sent as numeric provider timestamps; date ordering selects keyword retrieval and timestamp sort, because Slack semantic retrieval uses relevance ordering. Channels, messages, direct messages, and files are limited by that grant and provider scopes; there is no admin channel filter in member mode. Missing required search scopes produce a reconnect status. Thread/file reads use the same connected identity. A message read returns its whole thread from the first message, reading a reply again from the `thread_ts` Slack reports for it in the same channel, and follows `conversations.replies` cursors for up to three pages of 100 messages (each read window reads the thread again, so this stays well inside the method's Tier 3 rate). A requested reply is quoted at the start and marked in place; one past those pages is added with the replies after it. What a read leaves out is stated where it is left out (a cap or a later page Slack does not return after the messages, a gap ahead of the requested reply), so the windows of a read, each read again, keep their offsets. A thread Slack will not return from its first message, a revoked grant or cancellation fails the read. Real-time Search returns only a file's title for a file hit, so the hit names the file's type and size and whether a read can return its text. A file read downloads the full text of a canvas (HTML), text snippet, PDF or DOCX from `files.slack.com` only, using `url_private_download` when present (Slack redirects a PDF's `url_private` to a viewer on another domain), never a remote file's own URL (redirects are followed only within that host; a hop elsewhere, such as a sign-in page, keeps the preview), within the shared response-size limit; when Slack will not serve it, the read returns the `files.info` preview. Real-time Search returns at most 20 results a call and counts every page against the member's rate limit, so a search across every source reads one page; a Slack-scoped or native Slack search follows the cursor for up to three pages to fill its limit, and a later page that fails keeps the earlier pages and returns the unread cursor.

### GitHub

Member mode searches issues, code, repositories, and commits permitted by the connected token. Queries for several kinds on one account share one listing of affiliated repositories. Commits are searched only with an explicit `commits` kind; they cover each repository's default branch, and a commit read lists up to 30 changed files. Explicit repository/organization/user qualifiers narrow the user's query. Default discovery is bounded to up to 100 affiliated repositories, sent as `repo:` qualifiers in at most four batches per search kind. Code batches stay under code search's 1,000-byte query limit, issue batches are larger, and a long query that cannot fit every repository reports the searched subset. Date bounds become one `updated:start..end` range (`author-date:` for commits), since GitHub ORs repeated qualifiers; a native query that already sets that qualifier keeps its own range, and results are still checked against the date filters. Provider pagination/search caps still apply. REST code search returns no file dates and accepts no date qualifier, so date-filtered searches cover issues and pull requests only.

In service mode, an administrator connects a GitHub App installation and selects repositories one by one in Sources. Each source pins the provider-verified repository ID and may narrow code files by directory and extension. Search queries the member's own GitHub connection with `repo:` qualifiers drawn only from active sources. For each candidate, Sim checks that the current App installation still covers that repository, mints a repository-scoped read token, and compares repository and owner IDs returned under both the App and member tokens. It then checks the per-repository code filters. Reads use the member token and repeat these checks. A personal repository outside the selected sources is never searched, even if the member can access it. GitHub REST code search covers the default branch; live Sources therefore do not offer a branch setting.

### Jira

Member mode only. Search resolves the connected user's accessible Atlassian sites, runs JQL, and reads issues with that user's OAuth grant. Project and site restrictions supplied in a search narrow the query. No organization resource filters constrain member mode.

### Confluence

Member mode searches pages and blog posts across accessible sites through the member's OAuth grant. Service mode additionally verifies the source credential's cloud/site identity and selected spaces, current content status, content type, and labels. The member's search results must also be readable by the source credential.

The provider query incorporates the configured content type, so a blog-post source does not accidentally use the page-only default. Selected source labels use OR semantics, matching staging. Spaces must be explicitly configured, with `*` representing all spaces; missing required configuration fails closed. Source checks run again for document reads.

### Coda

The preferred member connection is personal Coda MCP OAuth. Sim discovers the configured server's advertised schemas and proxies only its fixed read-tool allowlist: `search`, `url_convert`, `content_read`, `document_outline`, and `table_rows_read`. It validates arguments and reloads the member's current managed grant before execution. The model cannot choose a server URL or invoke writes through this adapter.

MCP search covers page and table-row content, permits empty-query recency listing, and uses document URIs for scoped searches. The current Superhuman Docs server returns a `toolName`/`result` envelope and `superhuman://docs/` resources, sometimes with page paths relative to `docUri`; the adapter unwraps and resolves those while retaining older `coda://docs/` references. Results are bounded to the advertised search limit. Official Coda web URLs are converted to document URIs before source checks. A legacy personal REST token can still search document titles, with correctly forwarded pagination; it does not provide MCP's full-content search.

In service mode, the source's selected document IDs restrict MCP retrieval. Every candidate's parent document must also be currently visible to the source token. With an Enterprise organization ID, the Admin API must return that exact document in the configured organization; deleted documents and revoked key access are rejected. Personal MCP still enforces the member's permission to read the actual content. [Official MCP tool catalog](https://coda.io/resources/mcp/tools-and-endpoints).

### Hex

Member mode uses managed OAuth against `https://<host>/mcp`, where the host is the organization's Hex workspace host (`app.hex.tech` unless an admin configures another single-label hex.tech host). Search responses must name that host, and citations link to it. Only `get_me`, `search_projects`, `get_project`, and `list_cells` are allowed. The current workspace ID from `get_me` binds search results, references, and canonical draft-editor citations; a changed workspace requires a fresh search. Every candidate is hydrated through `get_project`, and search previews are explicitly project metadata rather than notebook evidence. Search verifies at most ten unique projects and has no continuation. Date filtering and sorting apply only to those candidates.

Reads verify the project revision before and after paging through its draft cells. SQL, Python, and Markdown source are included; other cell types retain their labels with an explicit unavailable-content marker. Rendered outputs, attachments, published app snapshots, and warehouse data are not retrieved. Reads fail instead of returning incomplete source when cells are malformed, project access changes, a cursor repeats, or the eight-page / 512 KiB text limit is exceeded. This path never executes projects or queries. Hex requires a Team or Enterprise plan and the Editor workspace role or above for these project-read tools; view access to each project is sufficient.

### GitLab

Service mode only, with no member GitLab connection. Each configured source fixes the instance, project, token, and permission strategy. Members search the configured project through that token, but each result must separately match their verified organization identity and source ACLs.

With an admin token, shared permission primitives load current GitLab identities, group/project membership, and document restrictions within the request. They do not persist a background directory snapshot or trust stored external-group memberships. Complete permission reads are bounded and fail closed on timeout or incomplete pages. With a non-admin token, the current connector-local CSV mappings directly define member grants; legacy indexed ACL rewrite markers do not block those live grants. CSV project/host identity must still match the token's current project, and confidential issues are excluded in CSV mode.

Content types, code branch/tag, path prefix, file extensions, and issue state/labels/milestone are checked. Code search is sent with the configured ref; returned revision evidence must match instead of being rewritten to the configured value. Reads recheck ACLs using fresh content metadata. CSV correctness and updates remain the administrator's responsibility. [GitLab Search API](https://docs.gitlab.com/api/search/).

### Airtable

Member mode only, through the member's Airtable OAuth grant (`data.records:read`, `schema.bases:read`). Airtable has no cross-base search, so a search lists the granted bases, reads each base's schema once, and asks each table for records whose text fields contain every query word, returning only the searched fields and the primary field (reads return every field) (`FIND` over `LOWER(...)` in `filterByFormula`, sent in a `listRecords` POST body). Fields are referenced by ID (`{fldXXX}`). Query parsing turns quotes, grouping, `|`, backslashes and bare AND/OR into spaces and drops `-word` and `NOT word`, so no word needs formula escaping; every remaining word must match, with no any-term fallback, which would double the fan-out. Only Airtable's own 429 stops a base; Sim's outbound admission throttle passes through. Without a project it reads the schemas of the first 7 bases whose `permissionLevel` reads records (`read`, `comment`, `edit`, `create`), then splits the rest of the 30-request budget evenly between them as table searches, each base starting once its own schema arrives, at most 10 per base per query and 24 per base across a search's native queries, which share its paced rate, so a base finishes inside the account deadline: at least 3 tables per base at 7 bases, more with fewer bases, 20 records per table. A base project searches up to 10 tables; tables without text fields are skipped before any cap (and reported), and only a table project (`appXXX/tblXXX`) continues with Airtable's `offset`. Every request to a base goes through one per-base limiter held for the session's client, so all native queries of a search share it: at most 4 requests start per rolling second, under Airtable's 5, and after a 429 nothing more is sent to that base. A 403 listing bases means the grant lacks `schema.bases:read` and asks the member to reconnect, as does a grant missing either read scope. Each cap is reported as partial. Records carry only a creation time, so date filters, date sorting and empty queries are refused. Reads fetch the exact record again and must return its ID; cells render through the KB connector's renderer, which keeps attachment file names and drops their expiring URLs.

## Adding a live Search connector

A workspace KB connector and a live Search provider are different runtime integrations. `listDocuments`/`getDocument`, hashes, chunks, and embeddings remain the KB contract; adding those functions alone does not implement live Search. The live provider catalog is independent of the broader KB registry, which contains additional providers that are not advertised for Search.

### Registration and ownership

Paths below are relative to `apps/sim`.

| Concern | Canonical location | What to add |
| --- | --- | --- |
| Name, logo and member setup | `lib/knowledge/live/source-catalog.ts` | Reuse browser-safe connector or managed MCP branding. Live registration does not opt an unrelated KB connector into indexed Search. |
| Supported provider ID, default origin, credential aliases, account modes | `lib/knowledge/search/live-provider-catalog.ts` | One `LIVE_SEARCH_PROVIDER_CATALOG` entry. The MCP/tool enum, credential matching, and mode availability derive from it. |
| Search endpoint and response conversion | `lib/knowledge/live/<provider>.ts` | Implement the provider's documented query, bounded pagination, source dates, snippets, URLs, and status behavior through `NativeClient`. |
| Document-read endpoint | The same provider module | Read the exact returned reference and return `NativeDocument`. Support every kind the search adapter can emit. |
| Runtime registration | `lib/knowledge/live/providers.ts` | Register native `search` and `read`, or a managed MCP transport with a query guide. `account-session.ts` dispatches managed adapters for the member’s fixed server. |
| OAuth or managed credentials | Existing `lib/oauth`, `lib/credential-groups`, and credential application operations | Register actual scopes and refresh behavior; resolve the acting user's grant server-side. A catalog alias does not configure OAuth itself. |
| Service-mode resource fields | `lib/knowledge/connectors/source-settings.ts` | Expose only fields that live verification actually enforces. Branding and original field definitions stay in ConnectorMeta. |
| Service source loading and validation | `service-sources.ts`, `source-policy.ts`, `service-session.ts`, provider verifier | Bind current org/provider/source identity; independently verify member results against current source access and settings. Do not advertise service mode without this. |
| Resource pickers | `lib/selectors/manifest.ts` and a shared server attachment | Use existing selectors and canonical manual-input pairs. Keep provider calls and credentials out of client code. |
| Authorized orchestration | `lib/knowledge/live/application.ts` | Reuse `searchLiveKnowledge`/`readLiveDocument`; do not add provider-specific API routes or separate MCP authorization. |
| User guide | `apps/docs/content/docs/search/<provider>.mdx` (repository-relative) | Describe setup, actual modes, query/read coverage, filtering, and provider limitations without ingestion copy. |

The provider catalog holds a trusted origin, not an arbitrary URL supplied by a model. Actual endpoint paths and query translation belong in the provider module. `http.ts` supplies bounded responses, a per-client request budget, timeout/cancellation, configured-endpoint validation, and no credential-bearing redirects. Use its origin-bound path API; do not return tokens to UI or model tools.

Self-managed GitLab is resolved from the saved source's validated host/project instead of the catalog's default origin. Managed MCP providers resolve the current member server/grant through `mcp-accounts.ts` and `managed-mcp.ts`, discover tool schemas and permit only fixed read tools. Coda, Fireflies, Granola, Hex and Notion each have an adapter for their actual search/read formats. Neither exception lets a search query choose a credential destination.

### Provider endpoint map

| Provider | Search | Read | Service boundary |
| --- | --- | --- | --- |
| Drive | `GET /drive/v3/files` with Drive `q` | File metadata, Docs/Slides exports, Sheets values, or supported text media | Delegated Drive file visibility and configured folders/types |
| Gmail | `GET /gmail/v1/users/me/messages` with Gmail operators | Anchor plus up to seven independently authorized conversation messages | Same-mailbox delegation, labels, date range, category and custom-query checks |
| Calendar | CalendarList then `/calendars/{id}/events` | `/calendars/{id}/events/{eventId}` | Same-user delegation, selected calendars, event window/query |
| Slack | `POST /api/assistant.search.context` | `conversations.replies`, or the full text of a Slack-hosted canvas, text, PDF or DOCX file (`files.info` preview otherwise) | Member only; Slack enforces the connected user's grant |
| Jira | `POST /ex/jira/{cloudId}/rest/api/3/search/jql` | `/rest/api/3/issue/{key}` under that cloud site | Member only |
| Confluence | `/ex/confluence/{cloudId}/wiki/rest/api/search` with CQL | v2 `/wiki/api/v2/pages/{id}` or `/blogposts/{id}` (`body-format=view`); a space reads as its homepage | Same site, spaces, current type/status/labels, source readability |
| GitHub | `/search/issues`, `/search/code`, `/search/repositories`, `/search/commits` | Issue, repository, commit, or contents endpoint for returned kind | Added repositories; installation coverage/stable IDs and code filters |
| GitLab | Configured `/api/v4/projects/{project}/search`, or supported date listing | Project issue/MR/wiki/file endpoint | Current request-local admin ACL evidence or saved CSV grants, plus content filters |
| Lucid | MCP `search` for titles; `lucid_search_document` within a known document | Bounded complete `fetch` pages/regions | Member only; official read-only MCP, current grant and stable document version |
| Airtable | `GET /v0/meta/bases`, `GET /v0/meta/bases/{baseId}/tables`, then `POST /v0/{baseId}/{tableId}/listRecords` with a `filterByFormula` keyword match | `GET /v0/{baseId}/{tableId}/{recordId}` plus the base schema | Member only; the bases the member granted |
| Linear | GraphQL `searchIssues` including comments/archived, or dated `issues` listing | Issue description and paginated comments | Member only; current OAuth grant |
| Fireflies | MCP `fireflies_get_transcripts` with `scope: all` | Transcript sentences plus summary | Member only; fixed official OAuth server |
| Granola | MCP meeting query or date listing, hydrated cited meetings | Notes and transcript when available | Member only; source evidence and explicit bounded coverage |
| Notion | MCP access discovery, AI content search or fallback search | Exact Notion page fetch | Member only; connected-app results excluded |
| Coda | Personal MCP `search`; REST `/apis/v1/docs` title-search compatibility | MCP read allowlist; REST compatibility document/page reads | Selected parent doc and current source-token visibility; optional Enterprise org membership |

GitHub members use App user tokens. The deployment App needs read permissions for Contents, Issues, and Pull requests for full supported search/read coverage, plus Metadata, organization Members, and user Email addresses for existing setup/identity checks. Installation tokens used to prove repository coverage stay narrowed to contents/metadata; do not use them to replace the member's content grant.

### Lucid

Uses the official `https://mcp.lucid.app/mcp/readonly` server with dynamic OAuth registration through the existing managed-MCP member flow. No custom OAuth client, new env variables, email-identity exception or schema change is required. Only search, document-text search, metadata and content fetch are allowlisted; feedback submission is excluded. Lucid enforces an account boundary and does not expose externally owned documents even when shared.

Document search is title-oriented, relevance-ranked, capped at 200 provider candidates and 10 current metadata reads, with no continuation. A known document UUID or Lucid URL in `project` enables literal case-insensitive shape-text search. Modification-date filters and sorting cover the retrieved candidates; status and guidance disclose that limitation. Metadata previews are not diagram evidence.

Reads preserve provider page/region JSON, including node and edge properties, without interpreting layout as connectivity or fetching image/link references. The adapter validates all declared page regions, current document identity and revision, and rejects incomplete, changed or oversized reads. It permits at most 8 region calls plus a manifest and two metadata calls within the shared 12-call budget; output is capped at 512 KiB of UTF-8 JSON. Signed revisions bind read continuations to the original version. Comments, rendered images and Lucidscale are outside this integration.

`test-search-lucid-e2e.ts` exercises the production MCP transport, payload parser and adapter over loopback HTTP with synthetic provider responses and writes `SEARCH_LUCID_REPORT_PATH`. It is separate from real-account acceptance; do not present deterministic fixtures as live Lucid evidence.

### Zoom Search rollout

Zoom Search defaults off for organization-scoped rollout. Enable selected organizations through the `feature-flags` AppConfig profile:

```json
{
  "zoom-search": { "enabled": false, "orgIds": ["<approved-organization-id>"] }
}
```

Only the canonical organization ID participates in this rollout check. For local or self-hosted deployments, `ZOOM_SEARCH=true` enables Zoom Search for all otherwise eligible organization-owned scopes; personal workspaces without an organization cannot use managed connected accounts. Leave that boolean fallback off for an organization-targeted rollout. Setup, enrollment and retrieval enforce the flag. The dedicated Zoom MCP Search connector is gated wherever it is invoked, including generic MCP tools; the standard workflow Zoom OAuth/tools remain available. Disabling the flag preserves saved grants and conversations while denying subsequent Search use; existing approvals can still be removed and connected accounts disconnected. Other providers retain the shared Search and credential-group availability policies without a separate provider rollout gate.

### Search diagnostics

Dashboard, Copilot, and MCP searches share a `searchId` across the application summary and each provider account. The route logger also carries its request ID. `Live search provider completed` records the account's ordinal within that search, elapsed time, stage timings, query outcomes, coverage limitations, and up to 128 outbound requests. Each request includes its stage, native-query ordinal when present, transport, status, start offset, elapsed time including body decoding, and safe failure codes. Stage times can overlap; do not sum them to calculate request latency.

The coverage flags distinguish failed verification, verification rate limits, partial service-account coverage, provider-reported partial results, missing dates, and pagination limits. A partial result can occur even when every HTTP request succeeds. Failures caught by verification or preview fallbacks remain visible in the request records.

`pendingRequestCount` identifies requests still running when a provider returns. Retained requests finishing later emit `Live search request completed after provider`, correlated by `searchId`, provider, account ordinal, and zero-based `requestIndex`. Search never waits for telemetry or late previews. `omittedRequestCount` reports requests beyond the diagnostic cap; their individual records, including late completions, are intentionally omitted.

In CloudWatch Logs Insights, start with the request's time window and filter `@message` for `Knowledge search completed` or `Live search provider completed`, then follow its `searchId` across all records. Authentication and session setup, search, verification, and previews have separate stages. Only fixed failure classifications, HTTP statuses, allowlisted network/credential codes, and allowlisted provider reason codes are retained. Unknown errors remain `unexpected_error`; query text, URLs, document content, account identifiers, credentials, provider error messages, and stacks are not logged by these diagnostics.

### Shared invariants

- Keep provider parsing isolated from authorization. The application operation owns current membership, policy loading, active account resolution, scoped references, and result projection.
- Member mode has no saved resource filters. A user's native query may narrow scope, but cannot widen a service-source boundary.
- Verify a candidate before returning its title, snippet, or citation. Re-resolve grants/settings and verify again when reading. Unsupported policy or incomplete permission evidence must fail closed.
- Bind document references and continuations to the current provider/account/scope. Preserve provenance registration and the response projection used by web Search, Assistant, Slack, and Search MCP. Never create a parallel unfiltered adapter for one surface.
- Report bounded or partial retrieval explicitly. A provider cursor must remain tied to the same query and account; do not infer complete coverage from an empty page.
- Do not schedule Search content, embedding, or directory/ACL work in live mode. Reuse `requiresConnectorIndexing`/`connectorIndexingCondition` at dispatch and worker entry so old queued jobs are guarded too.

### Verification before advertising a provider

Run the catalog registration test, provider tests, shared application tests, and service-mode tests when applicable. Tests must exercise allowed and denied readers, wrong org/account references, source/filter changes between search and read, revocation, native-query bypass attempts, continuation, unsupported date metadata, rate limits, cancellation, and response limits. Check both flag states so ordinary KB indexing and explicit legacy Search remain supported.

For end-to-end verification, use authorized fixture accounts on localhost: add the source, exercise the real picker, connect a member, search and read a known fixture, change the boundary/access, and verify denial on both search and reread. Capture screenshots without tokens or private document content. Record unavailable credentials, provider app eligibility, licenses, or network restrictions as unverified cases; mocked API tests do not establish real-provider compatibility. Include GitLab admin and CSV paths on a reachable self-managed instance and Coda MCP tool discovery when those modes are shipped.

## Coverage and operational limits

- API scopes, provider indexing latency, pagination, selected calendars/folders/documents, request deadlines, and bounded fan-out affect recall. Partial results must be presented as partial.
- A Google service account requires the provider's actual domain-wide delegation setup and allowed scopes; selecting a mode does not grant permissions. [Google service account delegation](https://developers.google.com/identity/protocols/oauth2/service-account#delegatingauthority).
- A service source limits content; it does not grant a member access they lack. GitLab is the explicit exception to personal-provider retrieval and uses separate source ACL checks.
- Credential Groups and standard knowledge-base connectors remain unchanged. Search's old content-index status is not an authorization dependency for federated requests. Indexed ACL rewrite markers are retained so switching back cannot expose previously indexed content under stale permissions.

### Discussion and meeting evidence

GitHub issue/PR reads include ordinary comments, submitted review decisions and inline review comments with author, date, source link and diff context. Issue-search previews prefer the matching comment fragment. `in:comments` does not guarantee discovery of inline review text. Drive comments and nested replies enrich document reads; Drive file search does not index those discussions. Both adapters report pagination, permission or text caps as incomplete at the start of the read.

Fireflies and Granola use `eventStartAt` for generic date filters; modification filters require independent provider modification metadata. Granola semantic answers are never substituted for source notes: only identifiable cited meetings that can be read become documents. Notion MCP searches content rather than REST titles; plan-dependent tool access, ignored filters and bounded results must remain visible to callers.

## Personal saved credentials

Jama Connect and Flow Engineering use the existing encrypted saved-credential framework in member mode. Search lists only credentials created by the acting user in the current scope, then compares a fresh provider identity with the member's verified Sim email. Organization setup, reconnect, and disconnect use the personal Search credential operation; ordinary service-account sharing does not grant another person Search access.

Jama exchanges personal client credentials against the configured instance, preserving deployment context paths. Flow uses a saved API host and workspace identifier with its API key. Neither a query nor a returned item may change those destinations. Document references include a connection binding derived from the provider host, tenant, and user identity; changing a saved connection cannot silently reuse an older item ID in another instance.

Both adapters use the existing bounded native HTTP client. Jama returns one page of up to 50 abstract items. Flow searches up to six projects and reads the current entities within each project, with explicit incomplete-result reporting when provider limits apply. Neither adapter creates an indexing connector or background crawl.
