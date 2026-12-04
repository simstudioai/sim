---
name: v2-api-conventions
description: The response, error, pagination, and validation contract every `/api/v2` endpoint must satisfy. Use when adding or changing a route under `apps/sim/app/api/v2/`, or when auditing one for conformance.
argument-hint: <route-path>
---

# v2 API Conventions

The v2 surface makes one promise: **every response is one of these shapes, and a caller-supplied value can never produce a 500.**

```
success (single)      { "data": {...} }
success (collection)  { "data": [...], "nextCursor": "..." | null }
failure (always)      { "error": { "code": "...", "message": "...", "details"?: ..., "requestId"?: "..." } }
```

Machinery: envelope, error codes and cursor codecs in `apps/sim/app/api/v2/lib/response.ts`; the builder in `lib/api/server/routes/v2-json-route.ts`; cross-tenant concealment in `lib/api/server/routes/resource-concealment.ts`; contracts in `lib/api/contracts/v2/**`; keyset helpers in `lib/api/list-query.ts`. Build order is contract → application use case → route (see `migrate-application-operation`); the presenter reads request params (active sort, filters) from the parsed request rather than making the use case carry them back.

## Errors and status codes

**500 is never caller-reachable.** Any input a caller can send is rejected at the contract with a 400; a request that 500s is a contract bug, not something to wrap in `try`/`catch`, and the highest-severity defect on this surface. Known shapes: non-integer numerics, a method guard rejecting HEAD-on-GET, untyped placeholders into SQL functions. A response schema is `.parse`d on the way out, so asserting a field the producer doesn't always emit turns a successful read into a 500: assert only what you can prove.

**Validating a value is half of it; it must also reach SQL with a type.** A bound parameter takes its type from context, which always works against a typed column (`sort_order > $1`) but can resolve to nothing as an argument to an overloaded function. A bound value passed as an argument to a SQL function (not a comparison) must carry an explicit type. When a change alters generated SQL *shape*, run it against Postgres: `keysetAfter` once passed every unit test and only the parser rejected it.

**404 is deliberately overloaded.** A workspace the caller cannot reach answers `404 "Workspace not found"`, never 403, which would confirm it exists; the unknown-path catch-all answers the same body. Every v2 response is `Cache-Control: private, no-store`, which matters most here: 404 is heuristically cacheable and an authorization-dependent 404 must never be stored.

**403 vs 404 follows authorization, not whether it's a read.** No workspace access (`NoWorkspaceAccessError`) is concealed as 404; access below `minimumRole` stays 403. A `read` operation can't 403 on role, but can through `PersonalApiKeysDisabledError` or `WorkspaceApiKeyAuthorizationError`, and every v2 operation is reachable by a personal key, so **every workspace-scoped v2 operation documents 403**. Use the shared `RESOURCE_*_ERRORS` sets in `contracts/v2/openapi/shared.ts`; hand-assembled lists drop `Forbidden`.

**A 403 a caller can act on names its cause in `error.details.code`.** One status covers different remedies (raise a role, use a personal key, buy a plan, get under a quota), and clients that string-match messages break on every reword. Codes come from the closed `FORBIDDEN_DETAIL_CODES` (`lib/core/application/forbidden.ts`); a new one is warranted only when the remedy differs. Throw `ForbiddenOperationError(code, message)` from the domain, never attach a code at the route. Clients treat `details.code` as optional (some domain 403s still lack one; see `FORBIDDEN_DESCRIPTION`); new 403s always carry one. Cross-tenant refusals carry **no** code: naming the cause would leak the existence signal the 404 withholds.

**HEAD runs the GET handler** (Next aliases it; the builders accept the pairing). That is only sound because HEAD is safe, so **a GET with side effects declares `headSafe: false`**: `GET /files/{fileId}` records `FILE_DOWNLOADED`, and without it an uptime monitor's HEAD would fabricate downloads. Such a route still authenticates and rate-limits a HEAD, then answers a bodiless 200 without executing. Recheck whenever a read gains an audit projection or outbound call.

## Pagination

A list returning `nextCursor` accepts `limit` + `cursor` from `v2PaginationFields` and actually applies them; whether a list pages at all is pinned in `lib/api/contracts/v2/list-pagination.test.ts`.

- **Keyset** (`readSortedCursor`/`encodeSortedCursor`) is the default; it needs the page to come from one ordered SQL read. The key list must end in a unique column (`id`), or tied rows repeat or drop at the boundary.
- **Offset** (`decodeOffsetCursor`/`encodeOffsetCursor`) only when keyset is impossible (`GET /skills` merges an in-code registry with DB rows; `GET /knowledge/{id}/documents`).
- Stamp `cursorSortKey(sortBy, sortOrder)` and `cursorScopeKey(cursorRoute(contract, pathParams), {...filters})` so changing sort or filters mid-pagination is a 400, not a skipped page. Never stamp `limit` or response-shaping params: binding `limit` strands every cursor when a caller changes page size.
- Legacy domain-minted cursors on re-filterable lists are wrapped with `encodeScopedCursor`/`readScopedCursor`; new lists use keyset or offset, never a new scheme.
- `nextCursor: null` on the last page and only then.
- **Cursors are opaque, not trusted.** They are unsigned base64-JSON on purpose: `KeysetKey.bind` re-validates every value (a forged cursor can't reach SQL as `NaN`), filters are hashed into the stamp, and authorization is re-derived from the principal every time. Never put a resource id, filter or scope in a cursor and trust it back: a cursor is a position hint, never an access-decision input.

**Ordering is `sortBy` + `sortOrder`.** The only exception is `GET /workflows/{workflowId}/runs` (one sortable column, so a single `order`). Don't accept `sortOrder` as an alias (two spellings, undefined precedence). Before documenting a second `order`-style exception, check sibling endpoints on the same rows: if any sorts them more than one way, the premise is false.

**Boolean query params** use `booleanQueryFlagSchema`; reusing an internal `.shape.x` inherits its `z.enum(['true','false'])` spelling.

## Reject what you don't implement

Unknown query params are a 400: safe for first-party callers (the SDKs send only declared params; the UI makes no v2 calls) and documented in `api-reference/getting-started.mdx` for third parties. Non-strict Zod strips unknown keys, so `?limit=1` against a list without `limit` answers 200 with everything: a contract lie and an unbounded response.

`.strict()` binds the top level only: a strict body with a non-strict nested object silently drops keys one level down (`sort: [{ field, direction, nulls: 'last' }]` answered 200 ordered by default). Put strictness on the shared nested schema (`sortSpecSchema`'s element, `tableViewConfigSchema`). Before making a schema that is also a stored blob or response strict, canonicalize reads (`normalizeStoredViewConfig`) so legacy keys don't 500.

Validation messages name the field and the escape hatch: `Limit cannot exceed 1000; use limit=0 to stream all rows, or create an export`. `Invalid input` is not actionable.

## Descriptions

Follow `lib/api/contracts/v2/openapi/README.md`. A description claiming behavior the route lacks is the same bug as a wrong schema: verify archive vs permanent delete, replace vs partial update, partial success, retry safety, redaction and async completion against the implementation. Field rules live in the source schema; shared descriptions feed CLI help, so name related operations, not HTTP paths. Regenerate with `bun run generate`.

## Retry-After

429 (`v2RateLimitError`, from the caller's bucket) and 503 (`v2Error` default keyed on status) carry it; a route with a better number passes the header and wins. Add no default for other codes: 400/403/404/409 aren't fixed by waiting, 402 by a billing change, and 413s are fixed ceilings.

- **Where a policy knows the wait, carry it end to end** (`descriptor.retryAfterSeconds → PreprocessExecutionError.retryAfterMs → ExecuteWorkflowServiceFailure.retryAfterMs → serviceFailureResponse`); a mapping that drops it turns a concurrency denial into a bare 429. The `v2Error` default is the floor for paths with no policy signal.
- **An unknown-outcome failure must not advise a retry.** `ASYNC_ENQUEUE_AMBIGUOUS` may have enqueued: it passes `omitRetryAfter: true` and returns the run id, because a "retry in 5s" invites a client without `X-Run-Id` to start and bill a second run. Any future "we don't know if it happened" failure does the same.

## X-Run-Id: at-most-once, not replay

`X-Run-Id` on `POST /workflows/{id}/execute` (API-key and OAuth callers) is a uniqueness claim, not an idempotency key: a claimed id returns 409 `RUN_ID_CONFLICT` (with `details.runId` and the header) and never replays the earlier result. Ids stay reserved after logs are deleted; an ambiguous enqueue can hold a claim with no retrievable run, so 409 then 404 is unresolved, not proof nothing ran. On an uncertain outcome, retry with the same id and check Get Workflow Run; never auto-restart with a fresh or omitted id. Do not alias Stripe's `Idempotency-Key`: replay needs a fingerprint, retention window, in-flight state and body storage, and clients written for Stripe semantics would misread our 409.

## Deliberate non-adoptions

Audited against the RFCs and Stripe, GitHub and Google AIPs; reopen only with new evidence.

- No problem+json (RFC 9457 §4 itself steers existing formats to stay): keep the envelope.
- No `RateLimit` draft headers (unstable draft); keep `X-RateLimit-*` names (RFC 6648 makes no recommendation to migrate existing ones).
- `X-RateLimit-Reset` stays an absolute timestamp; 429 has skew-free `Retry-After`.
- Validation is 400, not 422; `error.code` carries the distinction.
- No `Location` on 201: several 201s (upload sessions, exports, knowledge folders) have no canonical GET, so it would 404. Every 201 returns the full representation with its `id`.
- No ETag/If-Match headers except `entityTag` reads (content-addressed, `private, no-cache`); optimistic concurrency, if needed, uses a resource `etag` field (AIP-154), since a weak header ETag silently fails every `If-Match`.
- No `Deprecation`/`Sunset` on v1 until a retirement date exists (it commits to one). When it does: `Deprecation` is a Structured Field Date (`@1688169599`), `Sunset` an HTTP-date.
- Do not advertise merge-patch+json: bodies are strict and replace nested objects wholesale. Document PATCH semantics per contract.

## Known gap

A 405 for a verb a route file doesn't export comes from Next before Sim code runs: empty body, no `Allow` header. Fixing it needs rejecting handlers in every route file or a path→methods table in `apps/sim/proxy.ts`; neither exists. Unknown paths are handled by the catch-all.
