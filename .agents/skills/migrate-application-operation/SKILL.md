---
name: migrate-application-operation
description: Create or migrate a protected operation into one authorized application use case shared by internal API, v2, Copilot and tool surfaces. Use when adding a protected endpoint, tool command, or CRUD method, removing route- or tool-local authorization, or adding a surface to an existing operation. v1, uploads, streams, large bodies, bulk recursion and polymorphic tools are explicitly scoped special cases.
---

# Create Or Migrate Application Operation

Migrate one bounded semantic operation at a time. Share authorization and business behavior without forcing surfaces to share authentication, input schemas or response shapes. The invariant and layer rules are in the root `CLAUDE.md` (Application Operation Boundary); this skill is how to apply them without changing behavior.

Never infer authoritative identity, workspace, audience or scope from untrusted arguments. A helper that resolves a path is valid only when the protected lookup runs through an authorized application resolver; if a helper starts doing real data work, move it into a use case.

## Read the foundation first

Read completely: `packages/auth/src/principal.ts`; `apps/sim/lib/core/application/{operation,workspace-operation,workspace-authorization,authorized-workspace-use-case}.ts`; `apps/sim/lib/api/server/routes/{definition,internal-json-route,v2-json-route}.ts`; `apps/sim/lib/auth/internal-delegation.ts`; `apps/sim/lib/mothership/application/adapter.ts`; `apps/sim/lib/mothership/auth/application-delegation.ts`.

**Golden slice** (copy its shape, not invented field names): `apps/sim/lib/workspace-files/application/operations.ts` (registry), `apps/sim/lib/workspace-files/application/authorized-workspace-file-use-case.ts` (domain binding), `apps/sim/lib/workspace-files/application/rename-workspace-file.ts` (use case), `apps/sim/app/api/workspaces/[id]/files/[fileId]/route.ts` and `apps/sim/app/api/v2/files/[fileId]/` (surfaces), `apps/sim/lib/mothership/application/execute-file-use-case.ts` + `apps/sim/lib/mothership/auth/file-delegation.ts` (Copilot).

Then read the target domain's registry, application code, repositories, contracts, adapters, aliases, resume paths and tests. If the shared foundation is absent, fail: never recreate it inside the domain.

## Bound the migration

Inventory every entry point before editing: internal routes, public/versioned routes, Copilot tools (aliases, resume paths, polymorphic branches), other tool servers, executors, jobs; plus current authentication, authorization, workspace assertions, concealment, manager call chains, audit/notification/analytics/billing effects, error mapping, rate-limit identity, rollout gates, quota and concurrency admission.

Classify each as `migrate`, `defer` or `non-goal`. Don't migrate adjacent operations because they share a module; don't touch v1 unless asked. Preserve behavior unless the task changes it; **when surfaces disagree on security or compatibility, stop and report** rather than silently picking one.

## Freeze observable behavior

Treat the legacy route or tool as an ordered program, not a bag of business logic. Write a compact baseline per in-scope entry point (pin uncovered behavior with a characterization test only where it passes `test-audit`; otherwise verify by hand after the move):

- Accepted inputs: trimming, blank omission, duplicate query keys, aliases, defaults, bounds.
- Auth order, minimum roles, membership, concealment, exact error/status mapping.
- Exact success bodies, optional fields, statuses, redirects, cookies, headers, binary/stream behavior.
- Mutation order, transaction boundaries, idempotency, no-ops, state after each partial failure.
- Audit/notification/analytics/billing timing, dimensions and attribution.
- Browser or protocol state ownership, concurrency isolation, expiry, callback ordering, cleanup.
- Every value newly crossing into HTML, JS, SQL, URLs, logs, provider payloads or another encoding.

Then compare the legacy statement order (parse → authorize → branch-specific lookup → mutations → per-step effects → response/redirect catch) with the wrapper's lifecycle. Moving steps under the wrapper changes behavior even when each call is reused:

- `projectAudit` and `afterSuccess` run only after `execute` returns, so they cannot describe earlier committed mutations when a later step throws. Make the compound mutation atomic, or define partial-result semantics first.
- Operation metadata is executable policy: adding a resource role to a workspace-only legacy read is an authorization change, not a cleanup.
- A shared error policy doesn't preserve route-local concealment, subclass ordering, redirects or branch-specific messages; a shared contract doesn't preserve manual `URLSearchParams` normalization or legacy response unions.
- Per-flow identity is insufficient when part of the flow lives in browser-global state (one cookie).
- Passing a newly supported parameter through old rendering code creates a new security boundary even if the renderer is unchanged.

If the baseline can't be established from code, tests or an explicit product decision, fail. Implicit behavior is not unimportant behavior.

## Define the operation once

One registry entry via the builder for the operation's authorization scope: `defineWorkspaceOperation`, `defineOrganizationOperation`, or the domain's own `define*Operation` (principal-scoped registries build on `defineOperation`). No internal-, public- or Copilot-specific variants of one semantic operation; if two callers have materially different business or transactional semantics, define two operations and explain why.

- Choose principal kinds from actual behavior, not "the use case is shared so accept everything". Capability and OAuth scope rules: see `add-permission-group-item`.
- Routes, tool adapters and use cases use the same literal operation object. Runtime selection only from a trusted code-defined registry; never take an operation id or permission tag from a body, model argument or other untrusted input. `selectors.execute` is the deliberate instance: one operation, with selector attachments as trusted adapters under it (see `add-selector`).

## Implement the use case

Use the matching authorized builder (`defineAuthorizedWorkspaceUseCase`, `defineAuthorizedOrganizationUseCase`) or a thin domain binding (like `authorized-workspace-file-use-case.ts`). The wrapper owns the lifecycle: reject disallowed principal kinds before loading, load canonical context and conceal asserted-scope mismatches, authorize against current policy, execute, project audit from authoritative results, await shared effects.

- No manual authorization, audit attribution or `recordAudit` in the body. Return no audit entries for an authoritative no-op. Product analytics (`captureServerEvent`) stay surface-specific in the adapter's success hook.
- Inspect legacy orchestration before reusing it: if it already authorizes, audits, notifies or captures analytics, call a lower-level primitive or remove the duplicate for migrated callers.
- Never query API keys or sessions in the application layer, add fallback identity, or turn infrastructure failures into not-found or forbidden.
- Surface facts (a cursor's route) come in as input; return domain values and let each presenter project its wire shape.

## Surfaces

**Internal routes** (`defineInternalJsonRoute`): `internalSessionAuth` for session-only; `createInternalSessionOrExecutorAuth` only when signed executor delegation is genuinely supported (the operation then allows `delegated` from `executor`). Never turn an actorless legacy JWT into a fake session, owner or user. Omitting the IP or operation rate limit needs an explicit policy with a reason; billing, quota, cost admission and concurrency are separate from request rate. If routes repeat auth/parsing/rendering, improve the shared builder rather than adding a domain wrapper.

**Public routes** (`defineV2JsonRoute`, see `v2-api-conventions`): rate-limit by credential subject, never a billed owner. Keep contracts separate when wire shapes differ, share primitive schemas and validators, import the same schema when the shape is genuinely identical, and never cast one surface's response into another's.

**Copilot**: call the exact use case other surfaces use, through one domain adapter built with `createCopilotApplicationAdapter` (it requires the trusted execution marker, builds the delegated principal once, and checks registry membership).

- Never build delegation from model-provided workspace ids, user ids, operation ids, resource scope or permission tags: model arguments are requested targets only.
- Tool handlers own aliases, resumable legacy names, abort checks and presentation; never managers, authorization or protected business logic. A Copilot-only compound action that is real domain behavior becomes a surface-neutral operation.
- Resolve references only through an authorized resolver under the intended operation (a code-defined operation object, never a string). Reuse a principal only within one request; reauthenticate across resumed tool calls, executor callbacks, background work, upload legs and finalization, and long-running provider operations. Prefer one use case (`renameWidgetByReference`) when resolve and execute are one business operation or need a consistent snapshot.
- An explicitly best-effort command coordinating several operations needs hard input and expansion caps, cancellation checkpoints, partial-result semantics, audit behavior and rate/quota policy. Keep it exceptional.
- Map typed errors to safe tool results; unknown errors become generic retryable messages with full causes in server logs. Never return raw database or storage errors to the model.

**Other tool runtimes**: one shared principal adapter per runtime, the same use case, the tool protocol's own retry/cancellation semantics, and server-authored workspace and subject scope. An internal caller is not trusted to bypass authorization: it supplies an explicit principal or a deliberately designed service/delegation principal. External tool endpoints authenticate once, at the adapter.

## Identity and attribution

Workspace keys authorize as the workspace, independent of creator membership; delegated principals re-check subject, workspace, audience, expiry, execution and resource scope. Keep structured `PrincipalActor` metadata in audit. If a required legacy user column can't represent the real actor, label the compatibility attribution explicitly; never pretend it is the acting human. If the principal model can't express a caller's authority, stop and extend it deliberately.

## Special operations

Don't force these through an ordinary JSON migration:

- Uploads/multipart: bind immutable credential identity, reauthorize control legs and finalization, make durable completion idempotent.
- Large bodies: authenticate and run cheap admission before bounded buffering.
- Binary/streaming: binary/stream builders and typed descriptors.
- Bulk/recursive: deduplicate and cap inputs and expansion, load everything canonically, define atomic vs best-effort.
- Polymorphic tools: select the operation only after trusted target-kind resolution.
- Multi-resource transactions: canonical scope predicates; audit from authoritative affected rows.

Stop and report a missing design rather than weakening identity, authorization, limits or errors.

## Tests

Own each risk at exactly one boundary:

- **Use-case tests**: authorization, principal-kind rejection before loading, workspace assertion mismatch, delegated scope, not found, conflict, no-op, audit from authoritative results, and infrastructure failures propagating as 5xx (never not-found/forbidden).
- **One `*.integration.ts`**: canonical active lookup, workspace-predicated writes, archived resources, affected rows, DB error propagation.
- **Surface tests** only for surface-specific risk (a v2 envelope or rate header, a Copilot forged-scope rejection, a pinned legacy redirect/cookie). Don't restate the registry or the builders' auth-before-parse per surface.

When the change introduces them: inject a failure after each independently committing step and assert persisted state and effects; overlap stateful browser/provider flows to prove each callback consumes only its own state; feed hostile values through every newly connected input that reaches HTML, inline JS, URLs, logs or provider requests.

Don't claim a check passed unless it completed.

## Parallel work

Assign non-overlapping route modules and caller sets (two methods in one route file are one unit). Operation registries, contract families, route policies and shared adapters are merge hotspots. Shared core foundations are owned by one task; domain migrations consume them without modifying them.

## Hand off

Report: the operation (role, workspace-key policy, principal kinds); migrated, deferred and non-goal entry points; behavior preserved per surface; identity construction and scope source per surface; files changed and merge hotspots; tests and checks with results; remaining risks or invariants that couldn't be implemented.
