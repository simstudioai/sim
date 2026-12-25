# v2 design decisions

Read this before proposing a change to the envelope, headers, status codes, idempotency, or cursor format, or when a reviewer asks why v2 does not follow some spec or another API.

## Deliberate non-adoptions

Audited against the primary specs and against Stripe, GitHub, and Google's AIPs. Each is a considered "no". Re-open one only with new evidence.

| Practice | Verdict | Why |
|---|---|---|
| **RFC 9457 `application/problem+json`** | No | 9457 §4: problem details are "not to replace existing domain-specific formats". Nothing in it is a `MUST` to adopt, and none of Stripe, GitHub, or Google use it. Our envelope is load-bearing for every client. **The default error shape does not change.** |
| **`RateLimit`/`RateLimit-Policy` (IETF draft)** | No | An unpublished draft whose wire format has changed incompatibly across revisions. None of the three surveyed APIs emit it; GitHub uses `x-ratelimit-*`, as we do. Re-check the draft's status before re-opening. |
| **Renaming `X-RateLimit-*` per RFC 6648** | No | 6648 binds *creators of new* parameters and "makes no recommendation as to whether existing 'X-' parameters ought to remain in use". A rename is a client-visible break bought with nothing. |
| **`X-RateLimit-Reset` as delta-seconds** | No | It is an absolute ISO 8601 timestamp, so it is clock-skew sensitive, but the 429 that decides behavior also carries skew-free `Retry-After`. The absolute value stays useful for scheduling. |
| **422 for semantic validation** | No | RFC 9110 deleted RFC 4918's clause saying 400 was inappropriate; the split is convention. GitHub splits, Stripe and Google do not. `error.code` already carries the distinction, and restatusing breaks clients. |
| **`Location` on 201** | No | A `SHOULD` for POST only. Several 201s (signed upload sessions, table exports, knowledge folders) have no canonical single-resource GET, so a `Location` would 404. Every 201 returns the full representation including its `id`. Revisit per route if one gains a canonical GET. |
| **ETag / `If-None-Match` / `If-Match`** | No | Every v2 response is `private, no-store` per-caller data, so `If-None-Match` buys nothing. The exception is a content-addressed read (the source catalog) that sets the route builder's `entityTag`: its 200 and 304 say `private, no-cache`. `If-Match` needs a **strong** validator (a weak tag makes every `If-Match` fail). For optimistic concurrency, use a resource `etag` **field** (Google AIP-154), not the header. |
| **`Deprecation` / `Sunset` on v1** | Not yet | `Sunset >= Deprecation` is a `MUST`, so emitting either commits Sim to a v1 retirement date, a product decision. When that date exists: `Deprecation` is an RFC 9651 Structured Field **Date** (`@1688169599`); `Sunset` is an **HTTP-date** (`Sat, 31 Dec 2033 23:59:59 GMT`). Two encodings in one response is the common mistake. |
| **`application/merge-patch+json`** | No | v2 PATCH bodies are merge-patch *shaped* (absent means unchanged, `null` clears) but `.strict()`, and nested objects are replaced wholesale. Advertising the media type would over-claim. Document the semantics per contract instead. |

`Retry-After` is a `MAY` on 503 and 429 and a `SHOULD` only on a temporary 413. Sim's 413s are fixed ceilings, so they correctly send none.

## Idempotency: at-most-once, not replay

`POST /workflows/{id}/execute` accepts `X-Run-Id` from API-key and OAuth callers; anonymous requests ignore it. It is a **uniqueness claim, not an idempotency key**:

- An available ID is claimed before execution starts.
- An already claimed ID returns **409** with `error.details.code: "RUN_ID_CONFLICT"`, the run id in `error.details.runId`, and an `X-Run-Id` response header. It never replays the earlier run's result. Get Workflow Run can retrieve an existing run, but a claim does not guarantee a retrievable run.
- IDs of runs that started remain reserved after their execution logs are deleted.
- An ambiguous enqueue can retain the claim indefinitely without creating a retrievable run. A **409** followed by **404** is an unresolved outcome, not proof that execution never started or that the ID will become reusable.

For an uncertain execution outcome, reuse the same run ID if retrying and check Get Workflow Run. Do not promise polling will eventually find a run. If the outcome cannot be verified, do not automatically restart with a fresh ID or an omitted header: either can start another execution. Failures before a run starts can release the claim, so phrase the conflict rule as an ID that is already claimed.

This is not a Stripe-style `Idempotency-Key` that stores and replays the original status and body. That needs a request fingerprint, a retention window, an in-flight-vs-completed distinction, and storage for large synchronous bodies: designed work, not an increment. Do not alias the header name, which would invite clients written against Stripe semantics to treat our 409 as a hard failure.

## Cursors are opaque, not trusted

The base64-JSON cursor is **not signed**, and does not need to be. Tampering is bounded by construction; preserve that:

- Every key value is re-validated by its `KeysetKey.bind`, which returns `null` for a wrong-typed or unparseable value and becomes a 400. A forged cursor cannot reach SQL as `NaN` or an `Invalid Date`.
- The sort and a fingerprint of the filters are stamped into the cursor and re-checked (`decodeSortedCursor`). The filters are hashed (SHA-256, via `lib/api/cursor-binding.ts`) rather than embedded, so the token stays short and a caller cannot cheaply collide with another sequence's stamp.
- The offset codec rejects anything that is not a non-negative integer.
- Authorization is **never** carried in the cursor. Every list re-derives its workspace scope from the authenticated principal, so a lifted cursor only moves the caller within their own authorized result set.

**Never put a resource id, filter, or scope into a cursor and then trust it on the way back.** A cursor is a position hint, never an input to an access decision.

## Known gap

A 405 on a path that has a route file but does not export that verb is generated by Next.js before any Sim code runs: zero-byte body, no `content-type`, and no `Allow` header (which RFC 9110 §15.5.6 requires). Fixing it means exporting explicit rejecting handlers from every v2 route file or intercepting in `apps/sim/proxy.ts` with a static path→methods table. Neither is done. Unknown *paths* are handled by the catch-all.
