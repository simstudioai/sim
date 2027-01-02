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

Nothing else at the top level. No `success: true`, no bare `{ "error": "string" }`, no HTML.

Why v2 rejects RFC 9457, `Location` on 201, ETags, `Idempotency-Key`, and other common practices, how `X-Run-Id` and cursor tampering work, and the known 405 gap: `references/design-decisions.md`. Read it before changing any of those.

## Where the machinery lives

| Concern | File |
|---|---|
| Envelope + error codes + cursor codecs | `apps/sim/app/api/v2/lib/response.ts` |
| Cross-tenant concealment | `apps/sim/lib/api/server/routes/resource-concealment.ts` |
| Route builder | `apps/sim/lib/api/server/routes/v2-json-route.ts` |
| Contracts | `apps/sim/lib/api/contracts/v2/**` |
| Shared list/keyset helpers | `apps/sim/lib/api/list-query.ts` |

## Rule 1: helpers build the envelope

`v2Data`, `v2Error`, and the typed error helpers in `response.ts` (`v2ValidationError`, `v2RateLimitError`, `v2HttpError`, `v2InsufficientScope`, `v2HeadNoEffect`, `v2NoContent`, `v2UploadDataPlaneError`) are the only things that build a v2 body. They also set `Cache-Control: private, no-store`, which every v2 response needs because it is authed per-caller data.

With `defineV2JsonRoute`, `present` returns the *body shape* and the builder renders it. Never call `NextResponse.json` from a v2 route.

The envelope holds for failures before your handler runs too: the builder's defaults `v2PayloadTooLargeResponse` (413) and `v2InvalidJsonResponse` (400) cover the transport-level failures.

## Rule 2: status codes mean specific things

| Status | `code` | Meaning |
|---|---|---|
| 200 / 201 | — | Success. 201 only for a created resource. |
| 400 | `BAD_REQUEST` | Contract validation. Carries field-level `details` from `serializeZodIssues`. |
| 401 | `UNAUTHORIZED` | Missing or invalid API key. |
| 403 | `FORBIDDEN` | Authenticated, same tenant, insufficient rights. An actionable cause is named in `details.code` (see below). |
| 404 | `NOT_FOUND` | Not found, **and** cross-tenant concealment, **and** an unknown path. |
| 409 | `CONFLICT` | Uniqueness/state conflict, human-readable message. |
| 413 | `PAYLOAD_TOO_LARGE` | Body over the route's `maxBodyBytes`, **and** a collection the response must materialize that is over *its* ceiling (bodyless `GET`/`DELETE` operations publish it for the folder-tree cap `FolderCollectionLimitExceededError` or the rendered-artifact cap). |
| 429 | `RATE_LIMITED` | With `Retry-After` and `X-RateLimit-*`. |
| 500 | `INTERNAL_ERROR` | Genuine server fault only. Message is always generic. |

**404 is deliberately overloaded.** A workspace the caller cannot reach answers `404 "Workspace not found"`, never 403, which would confirm the resource exists. `createV2ResourceConcealmentPolicy` maps a cross-tenant authorization failure to `v2Error('NOT_FOUND', ...)`. The unknown-path catch-all at `app/api/v2/[[...segments]]/route.ts` answers with the same body on purpose.

**500 is never caller-reachable.** Any input a caller can send is rejected at the contract boundary with a 400. A query string or body that produces a 500 is a contract bug, not something to wrap in `try`/`catch`, and the highest-severity defect on this surface. Known shapes: non-integer numerics, a method guard rejecting the `HEAD`-on-`GET` pairing, and untyped placeholders into SQL functions. `v2ErrorForOrchestration` replaces the message on an unclassified failure with a generic one.

**A bound value passed as an argument to a SQL function needs an explicit type.** A bound parameter takes its type from context: against a typed column (`sort_order > $1`) inference succeeds, but as an argument to an overloaded function it can resolve to nothing (`lib/api/list-query.ts`, `timestampKey`, casts from the column). This survives a green suite (`keysetAfter` passed every assertion; only Postgres's parser rejected it), so when a change alters the *shape* of generated SQL, execute it against Postgres before trusting the tests.

**403 vs 404 follows the operation's authorization.** `requirePermission` throws `NoWorkspaceAccessError` for no access (concealed as 404) and `InsufficientWorkspacePermissionsError` for access below `minimumRole` (stays 403). A `read` operation can still 403 through `PersonalApiKeysDisabledError` or `WorkspaceApiKeyAuthorizationError` (`workspaceApiKey: 'deny'`), and every v2 operation is reachable by a personal API key, so **every workspace-scoped v2 operation documents 403**.

**An actionable 403 names its cause in `error.details.code`.** The vocabulary is the closed tuple `FORBIDDEN_DETAIL_CODES` in `lib/core/application/forbidden.ts` (each member TSDoc-documented), published to OpenAPI as `V2ForbiddenDetailCode` via `v2ForbiddenDetailCodeSchema`. Add a code only when the remedy differs, with a documented entry there. Never invent a code at a route: throw `ForbiddenOperationError(code, message)` from the domain and let `v2CaughtOrchestrationError` attach it. `InsufficientWorkspacePermissionsError`, `PersonalApiKeysDisabledError`, `WorkspaceApiKeyAuthorizationError`, and `PrincipalKindAuthorizationError` already carry theirs. Some domain refusals still throw a bare `OrchestrationError('forbidden', …)` with no code, so client code treats `details.code` as optional; `openapi/shared.ts`'s `FORBIDDEN_DESCRIPTION` states the current position.

The cross-tenant refusals (`NoWorkspaceAccessError`, `WorkspaceApiKeyScopeAuthorizationError`, `DelegatedWorkspaceAuthorizationError`) deliberately carry **no** code: naming their cause would leak the existence signal concealment withholds.

Use the shared error sets in `contracts/v2/openapi/shared.ts` (`RESOURCE_ERRORS`, `RESOURCE_CONFLICT_ERRORS`, `RESOURCE_MUTATION_ERRORS`), which include `Forbidden`, rather than a per-operation list.

**HEAD is answered by the `GET` handler.** Next aliases a missing `HEAD` export onto `GET`, so a `GET` legitimately runs with `request.method === 'HEAD'`; the builders accept that pairing via `methodMatchesContract`. Never hand-write a `HEAD` export.

**A `GET` with side effects declares `headSafe: false`.** A `GET` that writes a row or opens an outbound connection would otherwise run those effects on every monitor `HEAD` probe (`GET /files/{fileId}` records a `FILE_DOWNLOADED` audit event). Both the JSON and binary builders take `headSafe`; with `false`, a `HEAD` is authenticated and rate-limited, then answered with `v2HeadNoEffect()` (bodiless 200) before parsing or executing. Re-check this whenever a read gains an audit projection or an outbound call.

## Rule 3: a collection that returns `nextCursor` accepts and applies `limit` + `cursor`

Every list returns `{ data, nextCursor }`. Whether it *pages* is pinned in `lib/api/contracts/v2/list-pagination.test.ts`, which fails when a new list is in neither set.

Build the query slice from the shared helper, never by hand:

```ts
...v2PaginationFields({ description: 'Maximum widgets to return per page.' })
```

That gives `limit` (integer, 1..`V2_MAX_PAGE_SIZE`, default `V2_DEFAULT_PAGE_SIZE` = 50) and an opaque `cursor`. Never re-declare `limit: z.coerce.number()...` inline.

A new list picks one of the two shared cursor schemes in `response.ts`, decided by what the read can express:

- **Keyset** (`readSortedCursor` in, `encodeSortedCursor` out), the default. Requires the page to come from one ordered SQL read. Changing `sortBy` or any filter mid-pagination is a 400.
- **Offset** (`decodeOffsetCursor` / `encodeOffsetCursor`), only when a keyset is impossible (`GET /skills` merges an in-code registry with DB rows; `GET /knowledge/{id}/documents` sits on a limit/offset query).

Both take two stamps: `cursorSortKey(sortBy, sortOrder)` for the ordering, and `cursorScopeKey(cursorRoute(contract, pathParams), { ... })` for every param that filters the sequence. **`limit` is never a stamp**, nor is any param that only shapes the response body.

Existing per-domain cursors (`encodeCursor({ version })` on workflow versions, `encodeCursor({ email })` on workspace members, the codecs in `lib/audit-logs/query.ts`, `lib/logs/list-logs.ts`, `lib/table/rows/cursor.ts`, and the usage-event id on `GET /billing/logs`) stay as they are. When the caller can re-filter that list, wrap the token at the surface with `encodeScopedCursor(cursorScopeKey(cursorRoute(contract, pathParams), {...}), token)` and unwrap with `readScopedCursor`. Do not add a new scheme.

Every paged list's binding is declared in `list-pagination.test.ts` and checked against what the contract accepts, in both directions. A new list or filter fails that test until its binding is declared or the param is recorded as unable to change the sequence.

**A keyset's key list ends in a unique column (`id`)**, or tied rows repeat or drop at the page boundary.

**A timestamp key compares at the precision it orders by.** `timestamp` columns store microseconds and a JS `Date` keeps milliseconds, so comparing the raw column against a cursor read back into a `Date` uses a boundary the cursor cannot represent: a descending page drops the rows after the cursor that share its millisecond, and an ascending page repeats them. Use a `list-query` key (`timestampKey` truncates both sides, `preciseTimestampKey` keeps both exact), or read the position in SQL with `preciseTimestampText`.

Return `nextCursor: null` on the last page and only then. Never construct a cursor client-side.

**Ordering is `sortBy` + `sortOrder`.** `CURSOR_BINDINGS` in `list-pagination.test.ts` is the authoritative set. The one sanctioned exception is `GET /workflows/{workflowId}/runs`, which has a single sortable column and takes `order`. Do not accept `sortOrder` as an alias there. Before documenting another `order`-style exception, check whether any other endpoint on the same collection already sorts those rows more than one way; if so, the exception's premise is false.

**A boolean query param is a real boolean**, declared with `booleanQueryFlagSchema` from `contracts/primitives.ts` (coerces `'true'`/`'1'` and `'false'`/`'0'`/`''`). Reusing an internal `.shape.x` often inherits `z.enum(['true','false'])`; re-declare instead.

## Rule 4: reject what you do not implement

**Every contract declares a `query`**, `query: noInputSchema` (`z.object({}).strict()`) when the endpoint takes none. An omitted `query` means the query string is never validated, so unknown params are silently accepted; `query-declaration.test.ts` fails a contract that omits it.

Unknown query params are a 400. First-party callers are safe (the SDKs send only declared `includeOutput`/`selectedOutputs`; the UI makes no v2 calls; `requestJson` appends nothing). `api-reference/getting-started.mdx` documents the behavior for third parties.

Query and body schemas are **`.strict()`**, and `.strict()` binds the **top level only**: a non-strict nested object still drops unknown keys (`sort: [{ field, direction, nulls: 'last' }]` answered 200 with the default order). Put strictness on the shared nested schema (`sortSpecSchema`'s element, `tableViewConfigSchema`), not per body. A non-strict schema answers `?limit=1` with 200 and the whole set, which is a contract lie and, on an uncapped list, an unbounded response.

Before tightening a schema that is **also** a response or a stored blob, make the read canonical first: `normalizeStoredViewConfig` projects schemaless `table_views.config` JSONB onto the declared keys, so a legacy row with a retired key does not become a 500 under a strict response parse.

Error messages name the field and, where there is one, the escape hatch:

```
limit must be a whole number
limit cannot exceed 100
search cannot be empty
sortBy: expected one of "name" | "createdAt" | "updatedAt"
Limit cannot exceed 1000; use limit=0 to stream all rows, or create an export
```

A message that only says `Invalid input` fails this rule.

## Rule 5: contract first, then use case, then route

Each layer is checked against the one before it.

1. **Contract** in `lib/api/contracts/v2/<domain>.ts` via `defineRouteContract`. Response schemas are `.parse`d on the way out, so a field the producer does not emit becomes a 500 on a successful read; assert only what you can prove.
2. **Application use case** owns canonical loading, authorization, business behavior, and audit (the `migrate-application-operation` skill). The route's `present` receives the use-case result **and the parsed request**, so a presenter reads `sortBy`/`sortOrder` and filters for cursor stamps from `query`/`params` rather than the use case carrying an HTTP concern back out.
3. **Route** with `defineV2JsonRoute`, declaring `contract`, `auth: v2ApiKeyAuth`, `operation`, `rateLimit`, `errorPolicy`, `mapInput`, `useCase`, `present`. Auth and rate limiting run before parsing.
4. **OpenAPI description** in `lib/api/contracts/v2/openapi/<domain>.ts`, then `bun run generate:openapi`. A description that claims behavior the route does not have is the same class of bug as a wrong schema.

### Public descriptions

Follow the [API description conventions](../../../apps/sim/lib/api/contracts/v2/openapi/README.md) when writing or auditing endpoint and field descriptions. Keep a short action-and-resource summary; use the description for behavior that changes the caller's choice, input, interpretation, or next action (usually one to three sentences).

Keep archive versus permanent-delete behavior, replacement versus partial-update semantics, partial success, retry safety, redaction, and asynchronous completion explicit, and verify each claim against the implementation. Do not expose storage formats, locking mechanisms, internal identifiers, deployment architecture, or implementation history unless it changes how the caller uses the API.

Reuse wording across resource families when behavior matches ("Omitted fields remain unchanged," "Archive," "permanently delete"; "during the request" or "asynchronously", not "settled inline"). Preserve real semantic differences.

Put field-specific rules in the source schema and reuse shared authentication and pagination wording. Shared schema descriptions also feed CLI help, so refer to related operation names rather than HTTP paths. Regenerate OpenAPI, CLI metadata, and CLI docs after changing their source descriptions; never hand-edit generated output.

## Rule 6: a transient failure says when to come back

| Status | Source of the value | Where |
|---|---|---|
| 429 | The caller's own token bucket (`retryAfterMs`, else `resetAt - now`) | `v2RateLimitError` |
| 503 | A fixed floor, `RETRY_AFTER_SECONDS_BY_STATUS` | `v2Error`, applied automatically |

`v2Error` applies the 503 default keyed on the response status, so every 503 carries it: the three route builders' `unhandledErrorResponse`, the execute and resume routes, and `serviceFailureResponse`'s `infra` failures. A route with a better number passes `headers: { 'Retry-After': … }` and wins.

Do not add a default for any other code. 400/403/404/409 are not fixed by waiting, and 402 (`USAGE_LIMIT_EXCEEDED`) is resolved by a billing change.

**Where a policy already knows the wait, carry it.** The admission descriptors in `lib/core/admission/transient-failure` declare `retryAfterSeconds` per denial: `descriptor.retryAfterSeconds → PreprocessExecutionError.retryAfterMs → ExecuteWorkflowServiceFailure.retryAfterMs → serviceFailureResponse`. A mapping that drops it turns a concurrency denial into a bare 429 with no `Retry-After`. The `v2Error` default is the floor for paths with no policy signal.

**A failure whose outcome is unknown does not advise a retry.** `ASYNC_ENQUEUE_AMBIGUOUS` is a 503 whose enqueue may have succeeded; it passes `omitRetryAfter: true` and returns the run id so the caller reconciles instead of starting and billing a second run. Any future "we don't know if it happened" failure does the same.

## Checklist

Run this against any new or changed v2 endpoint.

- [ ] Success body is exactly `{data}` or `{data, nextCursor}`; failures are exactly `{error:{code,message,details?,requestId?}}`, where `v2Error` alone sets `requestId` (the `x-request-id` value).
- [ ] Route uses a shared builder; no hand-built `NextResponse.json`.
- [ ] Query and body schemas are `.strict()`, including nested objects.
- [ ] The contract declares a `query` (`noInputSchema` when it takes none).
- [ ] No caller-supplied value can produce a 500: every numeric param reaches SQL as a validated integer, and any bound value passed to a SQL function carries an explicit type.
- [ ] `limit` comes from `v2PaginationFields`.
- [ ] If the response carries `nextCursor`, the query accepts `limit` + `cursor` and applies them.
- [ ] The list is classified in `list-pagination.test.ts`, and its cursor is bound to every param that filters or orders the sequence and to none that do not (never `limit`).
- [ ] Keyset sorts end in a unique `id` key.
- [ ] Cross-tenant access answers 404, never 403, with `Cache-Control: private, no-store` (a 404 is heuristically cacheable; `v2Error` sets this).
- [ ] 429 and 503 carry `Retry-After`; no other status invents one.
- [ ] 403s carry a `details.code` from `FORBIDDEN_DETAIL_CODES`, thrown as `ForbiddenOperationError` in the domain.
- [ ] A `GET` with side effects declares `headSafe: false`.
- [ ] Ordering uses `sortBy` + `sortOrder`; boolean query params use `booleanQueryFlagSchema`.
- [ ] Validation messages name the field and echo the valid set.
- [ ] Response schema matches every field the route actually emits.
- [ ] OpenAPI description regenerated and truthful about pagination.
- [ ] `bun run type-check` (apps/sim) and `bun run check:audits` pass (includes `check:api-validation:strict`, `check:openapi`, `check:v2-route-table`, `check:cli-api`, `check:mcp-operations`).
