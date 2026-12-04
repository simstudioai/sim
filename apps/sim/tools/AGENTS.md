# Tools Scope

Applies to integration tool definitions under `apps/sim/tools/**`. Build new tools with the `/add-tools` skill; hard rules shared with blocks and triggers are in `.claude/rules/sim-integrations.md`.

Exemplars: `apps/sim/tools/higgsfield/` (external API, saved token credential, typed `properties` outputs) and `apps/sim/tools/dropbox/upload.ts` with `apps/sim/lib/internal/dropbox/` (in-process operation taking a file).

- **Never guess a response shape.** Map or declare only fields the docs or a live sample show. Otherwise ask for a sample or test credentials, ship only the documented endpoints, or report exactly which outputs are unknown. Unknown is not "dynamic".
- **One boundary per tool.** `InternalToolConfig.operation` for same-process Sim work (handler in `lib/internal/{service}/execute-tool.ts`, registered in `lib/internal/tool-operations/registry.server.ts`), or `ToolConfig.request` for an absolute external `https://` URL. The handler validates `request.input`, takes authority only from trusted `request.context` (never caller `_context`), forwards `request.signal`, and has no fetch fallback. Protected Sim resources go through the domain's application use case (`migrate-application-operation`).
- **Effect**: classify by `/add-tools` → Declaring the effect. Labelling a write `read` is the one unsafe mistake.
- Params: set `required` explicitly on every param; use `type: 'json'`, never `'object'`. A `timeout` param is ordinary input unless the tool sets `timeoutParamIsDeadline`.
- A single id in a URL path goes through `safeUrlPathSegment(value, 'name')` from `@/tools/url-path`; query values through `URLSearchParams` or `encodeURIComponent`.
- `transformResponse`: check `response.ok` first and throw a specific message; map nullable fields `?? null` and optional arrays `?? []`; mark outputs that may be absent `optional: true`; never return the raw payload as one output.
- When an output's shape is known, declare `properties` (and `items` for arrays); bare `type: 'json'` only for a truly dynamic shape.
- Files: an operation returns `createInternalToolFileResult` / `createInternalToolFilesResult` (`lib/internal/tool-operations/file-result.ts`), never base64 JSON (the executor's 10 MiB response cap runs first). An external raw-binary endpoint sets `request.responseType: 'binary'` and returns `output.file = { name, mimeType, data, size }`; this is not for provider JSON carrying base64.
- Attachment downloads inside `transformResponse` need their own bounds: accept `ToolResponseContext`, forward its `signal`, and share one `AttachmentDownloadBudget` across downloads. Return an already-stored `UserFile` unchanged; build `{ name, mimeType, data, size }` only for fresh bytes. No inline content or redundant name/size/MIME/URL aliases beside a file output.
- New tools take files as `file`/`file[]`; only an existing tool that already accepted base64 `fileContent` keeps it.
