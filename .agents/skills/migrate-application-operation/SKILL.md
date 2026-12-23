---
name: migrate-application-operation
description: Create or migrate a protected Sim operation into the shared Principal and application-use-case architecture used by internal APIs, v2 APIs, Copilot, and other tool adapters. Use when adding a protected endpoint, tool command, or CRUD method; moving route- or tool-local authorization or business logic into a use case; or adding another surface to an existing operation.
---

# Create Or Migrate Application Operation

Create or migrate one bounded semantic operation at a time. Share authorization and business behavior without forcing internal APIs, public APIs, Copilot, and other tools to share authentication, input schemas, or response shapes.

## The boundary

Follow CLAUDE.md → Application Operation Boundary: every protected read, write, canonical lookup, or authorization-sensitive reference resolution enters through an authorized application use case. In addition, surface helpers never infer authoritative identity, workspace, audience, or scope from untrusted arguments, and never substitute billing attribution for identity. A helper that resolves a path is valid only when the protected lookup runs through an authorized application resolver; if a helper starts doing real data work, move that work into a use case.

## Read the foundation first

Read these files completely before editing:

- `packages/auth/src/principal.ts`
- `apps/sim/lib/core/application/operation.ts`
- `apps/sim/lib/core/application/workspace-operation.ts`
- `apps/sim/lib/core/application/workspace-authorization.ts`
- `apps/sim/lib/core/application/authorized-workspace-use-case.ts`
- `apps/sim/lib/api/server/routes/definition.ts`
- `apps/sim/lib/api/server/routes/internal-json-route.ts`
- `apps/sim/lib/api/server/routes/v2-json-route.ts`
- `apps/sim/lib/auth/internal-delegation.ts`
- `apps/sim/lib/mothership/application/adapter.ts`
- `apps/sim/lib/mothership/auth/application-delegation.ts`

The file domain is the golden slice:

- `apps/sim/lib/workspace-files/application/operations.ts`
- `apps/sim/lib/workspace-files/application/authorized-workspace-file-use-case.ts`
- `apps/sim/lib/workspace-files/application/rename-workspace-file.ts`
- `apps/sim/lib/mothership/application/execute-file-use-case.ts`
- `apps/sim/lib/mothership/auth/file-delegation.ts`

Then read the target domain's operation registry, application code, repositories, contracts, adapters, aliases, resume paths, and focused tests. Fail immediately if the shared foundation is absent; do not recreate it inside the domain.

## Bound the migration

Inventory every entry point for the behavior before editing:

- Internal HTTP routes and contracts.
- Public or versioned API routes and contracts.
- Copilot tools, aliases, resume paths, and polymorphic branches.
- Other tool servers, workflow executors, jobs, or service callers.
- Current authentication, authorization, workspace assertions, and concealment.
- Manager or orchestration call chains.
- Audit, notification, analytics, and billing side effects.
- Error/status/result behavior.
- Rate-limit identity, rollout gates, quota, and concurrency admission.

Classify each as `migrate`, `defer`, or `non-goal`. Do not migrate adjacent operations merely because they share a module. Do not modify v1 unless the request explicitly includes it.

Preserve behavior unless the task explicitly changes it. When surfaces currently disagree on security or compatibility behavior, stop and report a decision; do not silently choose one.

## Freeze observable behavior before editing

Treat the legacy route or tool as an ordered program, not a bag of business logic. Before moving code, write a compact baseline for every in-scope entry point. Pin behavior no existing test covers with a characterization test only where it passes the `test-audit` gate; otherwise record it in the baseline and verify it by hand after the move.

Capture all of these when they apply:

- Accepted inputs, including trimming, blank omission, duplicate query keys, aliases, defaults, and bounds.
- Authentication and authorization order, minimum roles, resource membership, concealment, and exact error/status mapping.
- Exact success bodies, optional fields, status codes, redirects, cookies, headers, and binary or stream behavior.
- Mutation ordering, transaction boundaries, idempotency, no-ops, and observable state after each possible partial failure.
- Audit, notification, analytics, and billing timing plus exact semantic dimensions and attribution.
- Browser or protocol state ownership, concurrency isolation, expiry, callback ordering, and cleanup behavior.
- Every value newly crossing into HTML, JavaScript, SQL, URLs, logs, provider payloads, or another encoding context.

Compare the old statement order with the proposed application lifecycle explicitly:

```text
legacy parse/normalize
  -> legacy authorization checks
  -> branch-specific canonical lookup
  -> mutation(s)
  -> per-step side effects
  -> response or redirect catch
```

Moving those steps under a wrapper can change behavior even when each call is reused:

- `projectAudit` and `afterSuccess` run only after `execute` returns. They cannot describe earlier committed mutations when a later step throws. Make the compound mutation atomic or define explicit partial-result/failure projection semantics before migrating it.
- Operation metadata is executable policy. Adding a resource role to a workspace-only legacy read is an authorization change, not a cleanup.
- A shared error policy does not automatically preserve route-local concealment, subclass ordering, browser redirects, or branch-specific messages.
- A shared contract does not automatically preserve manual `URLSearchParams` normalization or exact legacy response unions.
- A shared use case may own domain behavior while separate surface presenters still preserve different wire shapes.
- Per-flow identity is insufficient when another part of the flow remains in browser-global state such as one cookie.
- Passing a newly supported parameter through old rendering code creates a new security boundary even when the renderer itself is unchanged.

Fail fast if the baseline cannot be established from code, tests, or an explicit product decision. Implicit behavior is not unimportant behavior.

## Keep the layers distinct

1. Authentication adapter: verify the surface credential or trusted execution context and construct a `Principal`.
2. Route or tool adapter: select rate policy, parse its contract, translate input, call the application use case, and render its own result.
3. Application use case: load canonical context, compare asserted scope, authorize the semantic operation, execute business behavior, project semantic audit, and trigger shared domain effects.
4. Manager or repository: perform database and storage reads or writes using canonical identifiers and scope. Never accept credentials or principals.
5. Presenter: return only the surface success body or typed binary descriptor. Never construct auth, rate, or error behavior.

For ordinary public JSON routes, preserve this order:

```text
IP abuse limit
  -> authenticate
  -> build Principal
  -> operation rate limit
  -> parse surface contract
  -> application use case
      -> canonical load
      -> asserted-scope concealment
      -> current authorization
      -> manager read or mutation
      -> semantic audit
      -> shared domain effects
  -> surface presenter
```

Internal routes may omit the IP bucket or operation limit only through an explicit policy with a reason. Usage billing, storage quota, cost admission, and concurrency are separate from request-rate limiting.

Never query API keys or sessions from the application layer. Never add fallback identity or authorization behavior. Propagate infrastructure failures instead of turning them into not-found or forbidden results.

## Define the semantic operation once

Add one stable entry to the target domain's operation registry:

```ts
rename: defineWorkspaceOperation({
  id: 'widgets.rename',
  minimumRole: 'write',
  workspaceApiKey: 'allow',
  capability: 'widgets.use',
  principalKinds: ['session', 'personal_api_key', 'workspace_api_key', 'delegated'],
  delegatedServices: ['copilot'],
})
```

Do not create internal-, public-, or Copilot-specific versions of the same semantic operation. If two callers have materially different business or transactional semantics, define separate operations and use cases and explain the distinction.

Choose principal kinds from actual behavior, not because the use case is shared. Workspace API keys have a write ceiling and cannot satisfy admin operations.

`capability` is required: a static, operation-declarable capability (not parameterized, not principal-wide), or `'none'` with a `// permission-group-exempt: <reason>` comment directly above it. If `principalKinds` includes `oauth_access_token`, `oauthScope` (`api:read` | `api:write` | `search:read`) is required. `defineWorkspaceOperation` throws at definition time on any violation, including role, workspace-key policy, and principal kinds that disagree. See the `add-permission-group-item` skill.

Route declarations, tool adapters, and use cases use the same literal operation. Runtime operation selection is permitted only from a trusted, code-defined registry. Never accept an operation ID or permission tag from an HTTP body, model argument, or other untrusted input.

## Implement the application use case

Use `defineAuthorizedWorkspaceUseCase` directly or a thin domain binding that supplies domain-specific authorization options:

```ts
export const renameWidget = defineAuthorizedWorkspaceUseCase({
  operation: widgetOperations.rename,
  resolveContext: ({ input }: { input: RenameWidgetInput }) =>
    loadCanonicalWidgetContext(input.id, input.assertedWorkspaceId),
  authorizationOptions: { delegation: widgetDelegationPolicy },
  execute: async ({ input, context }) => renameWidgetRecord({
    workspaceId: context.workspaceId,
    widgetId: context.resourceId,
    name: input.name,
  }),
  projectAudit: ({ result }) => ({
    action: AuditAction.WIDGET_UPDATED,
    resourceType: AuditResourceType.WIDGET,
    resourceId: result.id,
    resourceName: result.name,
  }),
  afterSuccess: ({ context }) => notifyWidgetsChanged(context.workspaceId),
})
```

Adapt the example to the domain's real authorization options; do not copy invented field names.

The wrapper owns this lifecycle:

1. Reject disallowed principal kinds before protected loading.
2. Load canonical context and conceal asserted-scope mismatches as required.
3. Authorize the operation using current policy state.
4. Execute the manager or repository primitive.
5. Project audit from authoritative results.
6. Await shared post-success effects.

Do not call shared authorization, principal audit attribution, or `recordAudit` manually from an ordinary migrated use-case body. Use `projectAudit` only when the operation has semantic audit, and return no audit entries for authoritative no-ops. Keep product analytics such as `captureServerEvent` surface-specific through the adapter's success hook.

Inspect legacy orchestration before reusing it. If it already authorizes, audits, notifies, or captures analytics, call a lower-level primitive or remove the duplicate responsibility for migrated callers.

Application code stays surface-neutral (`check:boundaries`, rule in CLAUDE.md). A surface fact, such as a cursor's route, comes in as input; return domain values and let each surface presenter project its own wire result.

## Adapt internal APIs

Use `defineInternalJsonRoute` for ordinary JSON routes. Explicitly declare the contract, authentication policy, semantic operation, rate policy, error policy, input mapping, use case, and presenter when the wire result differs.

Use `internalSessionAuth` for session-only routes. Use `createInternalSessionOrExecutorAuth` only when the endpoint genuinely supports signed executor delegation; the operation must then allow `delegated` principals from the `executor` service. Never turn an actorless legacy JWT into a fake session, owner, or user principal.

The internal adapter owns authentication and internal response envelopes, never workspace authorization. Preserve internal-only analytics through `onSuccess` after application success.

Keep the route module declarative. If several internal routes repeat authentication, parsing, error rendering, or response construction, improve the shared internal route builder instead of adding a domain-specific route wrapper.

## Adapt public or versioned APIs

Use the matching builder, such as `defineV2JsonRoute`, with API-key authentication, explicit semantic operation and rate policy, external error projection, input mapping, application use case, and an external presenter. Follow the `v2-api-conventions` skill for the wire contract.

Authentication and HTTP formatting may differ from internal APIs; authorization and business behavior must not. Rate-limit using the credential or principal subject, never a billed owner. Resolve billing attribution only for billing, quota, or legacy required-user fields.

Keep surface contracts separate when their wire shapes differ. Reuse shared primitive schemas and domain validators for IDs, names, bounds, and formats, and import the same schema when the wire shape is genuinely identical. Never cast one surface response into another.

## Adapt Copilot, other tools, and selectors

Read `references/copilot-and-tools.md` when an in-scope entry point is a Copilot tool, another tool runtime, or selector dispatch (`selectors.execute`). Copilot calls the exact use case the HTTP surface uses through one domain adapter built with `createCopilotApplicationAdapter`; never build delegation from model-provided IDs, scope, or operation strings.

## Preserve identity and attribution

- Session and personal-key principals authorize through current human workspace permission.
- Personal API keys also respect the workspace's personal-key policy.
- Workspace keys authorize as the workspace under explicit operation policy and the write ceiling, independent of creator membership.
- Delegated principals re-check the current subject and their workspace, audience, expiry, execution, and resource scope.
- Billing owners are attribution for billing or legacy required columns only, never authorization, rate identity, delegated identity, audit actor, or human analytics identity.
- Preserve structured `PrincipalActor` metadata in semantic audit.

If a required legacy user column cannot represent the real actor, label the compatibility attribution explicitly. Never pretend it is the acting human.

## Handle special operations explicitly

Do not force these through an ordinary JSON migration:

- Upload or multipart lifecycles: bind immutable credential identity, reauthorize control legs and finalization, and make durable completion idempotent.
- Large bodies: authenticate and perform cheap admission before bounded buffering.
- Binary or streaming responses: use binary/stream builders and typed descriptors.
- Bulk or recursive operations: deduplicate and cap inputs and expansion, load all resources canonically, and define atomic versus best-effort behavior.
- Polymorphic tools: select the semantic operation only after trusted target-kind resolution; do not route unrelated branches through one domain registry.
- Multi-resource transactions: keep canonical scope predicates and derive audit from authoritative affected rows.

Stop and report a missing design rather than weakening identity, authorization, limits, or errors.

## Test each risk at one boundary

Run the `test-audit` authoring gate before writing any test (CLAUDE.md → Testing). Own each risk at exactly one boundary:

- Application use-case tests own authorization, principal-kind rejection before canonical loading, workspace assertion mismatch, delegated scope, not found, conflict, no-op, audit derived from authoritative results, and infrastructure failures (storage, rate-limit, provider, or database errors) propagating as 5xx-mapped errors, never converted to not-found or forbidden.
- One `*.integration.ts` owns repository semantics: canonical active lookup, workspace-predicated writes, archived resources, authoritative affected rows, and database error propagation.
- Add a surface test only for a surface-specific risk (a v2 envelope or rate header, a Copilot forged-scope rejection, a legacy redirect/cookie behavior the baseline pinned). Do not restate the operation registry or the shared builders' auth-before-parse behavior per surface.

Risks that usually earn a test when the change introduces them:

- Failure sequencing: inject a failure after each independently committing step and assert persisted state plus audit, analytics, and notification effects.
- Concurrency: overlap stateful browser or provider flows and prove each callback consumes only its own state and return destination.
- Rendering boundaries: exercise hostile values for every newly connected input that reaches HTML, inline JavaScript, URLs, logs, or provider requests.

Run at minimum:

```bash
bun run --cwd apps/sim test <focused test files>
bun lint --no-script <changed source and test files>
bun fmt --check <changed source and test files>
bunx turbo run type-check --filter=@sim/app --filter=@sim/auth
bun run check:audits
git diff --check
```

Do not claim a check passed unless it completed successfully.

## Work in parallel

- Assign non-overlapping route modules and caller sets. Two methods in one route file are one ownership unit.
- Treat operation registries, contract families, route policies, and shared surface adapters as merge hotspots.
- Keep shared core foundations owned by one task; ordinary domain migrations consume them without modifying them.
- Never stage proposal docs, lockfile drift, or another agent's edits. Do not commit, push, or open a PR unless requested.

## Hand off

Report:

1. Semantic operation, role, workspace-key policy, and principal kinds.
2. Migrated, deferred, and non-goal entry points.
3. Behavior preserved per internal, public, Copilot, and other tool surface.
4. Identity construction and authoritative scope source for each surface.
5. Files changed and shared merge hotspots.
6. Tests and checks run with results.
7. Remaining risks or blockers, including any invariant that could not be implemented.
