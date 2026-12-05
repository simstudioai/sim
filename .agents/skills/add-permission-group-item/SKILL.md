---
name: add-permission-group-item
description: Add a new governed item to Sim's enterprise permission groups — a boolean restriction, an allowlist, or a denylist — wired end-to-end from the field registry through the capability rule to the server gate that actually refuses. Use when adding a key to `PERMISSION_GROUP_FIELDS` or a capability to `CAPABILITY_RULES`.
argument-hint: <what-to-restrict>
---

# Add Permission Group Item

One entry in `apps/sim/lib/permission-groups/fields.ts` produces the schemas, type, defaults, tolerant parser and (for a boolean) the editor row. **It produces no enforcement.** A key with an admin control but no server gate is a restriction that does not exist: you are done when something *refuses*, not when the key parses.

Paths are under `apps/sim/`. Start from `fields.ts`, `capabilities.ts`, `capability-assertions.ts` and `lib/core/application/workspace-authorization.ts`.

## Step 0: Decide what it is

- **Kind.** `booleanRestriction` (default `false`, `true` withholds), `allowlist` (default `null` = everything; a list names the only members; `[]` permits **none**), `denylist` (default `[]`). `preference` (`defaultAgentModel`) initializes a resource and restricts nothing. Allowlist when the safe posture is "only what the admin named" and the set is enumerable (auth modes, connectors, providers); denylist when the set is open-ended (tools, models): an allowlist over a thousand tools grows a hole every time one ships.
- **`enforcement`** is a claim the audit checks:
  - `'capability'`: an operation declares a capability whose rule reads the key; the funnel refuses before the use case runs. The default answer.
  - `'executor'`: checked per block/tool/model by `assertPermissionsAllowed`; only the four run-scoped keys (`allowedIntegrations`, `allowedModelProviders`, `deniedModels`, `deniedTools`), because one API call can execute fifty blocks. Matching primitives live in `lib/permission-groups/*-access.ts` so the run gate and the editor/Copilot projections cannot drift; `allowedIntegrations` is also asserted by `assertSelectorIntegrationAllowed`, since reaching a provider API is a use of the integration.
  - `'request'` / `'default'`: access-request admission (`deniedAccessRequests`) and preferences.
  - `'ui-only'`: hides without withholding. Nothing ships this way; justify it in the comment and expect review to refuse it.
- **Scope** (`PlatformFeatureMeta.scope`, required): `workspace` if the act names a workspace, `organization` if it is read from the org's *default* group only (creating a workspace, the member directory), `workspace-or-organization` if both paths exist. Pick honestly: the editor shows this in the row so an admin knows the checkbox does nothing on a non-default group.
- **Principal-wide** (`personal_api_key.use`, `oauth_apps.use`): withholds a principal kind across every operation, checked in the funnel's principal branches, never on an operation.
- **Parameterized**: a rule needing a request value (an auth mode, a connector id) cannot be declared on an operation; assert it from the use case (Step 3).
- **Projection, not gate**: a key that withholds *fields* from a response (`hideTraceSpans`, `hideCostInfo`) goes in `lib/logs/projection.ts` (routes declare `capability: 'none'`); refusing the read would hide the status and error too. Also refuse queries that filter on the field (`assertLogCostQueryAllowed`), or the projection is a filter oracle. One owner: two copies of a redaction rule is how one stops redacting.

## Step 1: Append the field entry

Copy a neighbouring entry in `PERMISSION_GROUP_FIELDS`. Append at the tail: declaration order is wire order for the type, both schemas, every config JSON, and the editor's stringified dirty check, and no test catches a reorder.

- **Permissive default.** Every stored row predates your key and partial writes merge over it, so a restrictive default silently restricts every existing group in every enterprise org. The builders hardcode `false`/`null`/`[]`: phrase the key so permissive is falsy (`hideX`/`disableX`, never `allowX` or `requireX`).
- **Hint describes access withheld, never a surface hidden.** It is also the prose `getActivePermissionGroupRestrictions` reports to Copilot for an active restriction, where "hide from the sidebar" is false. Write "Revoke the Tables module. Members cannot read or write any table."
- **Category** must be in `PLATFORM_CATEGORY_ORDER` (`features.ts`) or it renders last; name what is withheld, not a surface ("Sidebar").

## Step 2: Admin UI for non-booleans

Only booleans render automatically. An allowlist/denylist renders **nothing** until you wire it: add a target kind to `AccessRequestTarget` in `ee/access-requests/lib/targets.ts` (and its catalog), a case in each switch over it (`directlyDenied`, `buildAccessRequestPolicyDelta`, `withPermissionGroupAccessState` in `ee/access-control/utils/access-state.ts`), and an editor in `ee/access-control/components/group-detail.tsx`: a `PermissionGrid` in `featureExtras` for a catalog-backed target, keyed by the **feature id of the boolean it nests under** (follow `knowledge_connector`), or a dedicated component when there is no catalog (`ProjectIssueRestrictions`). Selecting every member must collapse back to `null` (`setMember` does): storing the full set freezes the list at today's members.

Choose the parent deliberately: `allowedKnowledgeConnectors` nests under `hide-knowledge-base`, not `disable-knowledge-base-creation`, because a connector attaches to an *existing* KB; nesting under creation would dim the picker for exactly the cohort it serves.

## Step 3: Capability id and rule

Skip for `'executor'`/`'ui-only'`. Add the id to `CAPABILITY_IDS` and the rule to `CAPABILITY_RULES` (`capabilities.ts`); copy `'tables.create'` for static, `'knowledge.connectors'` for parameterized.

- Capability ids are **domain-shaped** (`tables.create`), config keys **surface-shaped** (`disableTableCreation`); `CAPABILITY_RULES` is the only place they meet.
- `describe` is the subject of the shared sentence "`<describe>` is not available under your organization's permission group": a singular noun or gerund. Raise only through `refuseCapability` / `capabilityRefusal`; never write the sentence at a call site.
- `detailCode`: `PERMISSION_GROUP_CAPABILITY_BLOCKED`. Add a code to `FORBIDDEN_DETAIL_CODES` (`lib/core/application/forbidden.ts`, published as the v2 enum) only when the remedy differs from "ask an org admin": the set is closed over remedies, not causes.

## Step 4: Gate it

- **Operation-declared** (static, the operation is the whole decision): set `capability` on every operation that reaches the behavior. Mint new operations through a `define*Operation` builder with an object literal and string `id`, inside an exported `*Operations` registry, using a `function` factory, not an arrow const: that is the shape the audit can read. A positional capability argument gets **no default**, so nothing inherits `tables.use` unreviewed (`lib/table/application/operations.ts`).
- **No operation to hang it on** (raw route, org-level act): `assertWorkspaceCapability` inside a use case; `isWorkspaceCapabilityWithheld` + `capabilityRefusalResponse` in a raw handler (a hand-rolled 403 reports specifically-coded capabilities as the generic block); `isOrganizationCapabilityWithheld` for an act naming only an org (reads the default group); `isCapabilityWithheldForUser` (`user-scope.server.ts`) for a user-level act that may or may not name a workspace (falls back to the org default group rather than going ungoverned). Annotate with `// permission-group-enforced: <cap> — <why no operation>`.
- **Parameterized**: a module-local wrapper reading `CAPABILITY_RULES[cap].deniedBy(config, value)` and raising through `refuseCapability`, like `assertConnectorTypeAllowed` in `lib/knowledge/application/connectors.ts`. Never inline the config key: it silently stops denying when renamed. Return early on a missing `userId`: an actorless caller resolves no group, and throwing turns a scheduled sync into a 500.
- **Ungoverned**: `capability: 'none'` with `// permission-group-exempt: <reason>` naming why no key applies *and* why a gate would be wrong.

**Whose group applies.** Take the subject from the `capabilityGoverned*` helper for the identity you hold (`capabilityGovernedPrincipalUserId` for a `Principal`; `capabilityGovernedUserId` for v1 `RateLimitResult` or a `TableAccessPrincipal`; `capabilityGovernedAuthUserId` in `lib/auth/hybrid.ts` for an `AuthResult`, where an internal JWT's `userId` is the run's actor, a bystander). `null` is a pass. Never take `userId` off the nearest identity. A subject persisted and read back later (`table_run_dispatches`) is a required `capabilityGovernedUserId: string | null`, never optional: an optional field with a fallback lets producers use `triggeredByUserId` (the billed account) as the subject. A persisted subject has a lifecycle too (`lib/users/account-deletion.ts`).

v1 routes thread a `V1RouteCapability` through `app/api/v1/middleware.ts` whose value must match the v2/internal counterpart. Import resolvers at the call site, never from `withRouteHandler` or `lib/core/application`: the guarded roots must stay light, and a broken edge shows up only as unrelated tests failing on partial mocks.

## Step 5: Tests

- Add the key to both `input` and `expected` of `'a fully populated legacy config'` in `fields.test.ts`, at a non-default value: it is the pinned coercion corpus. The rest of the file derives from the registry.
- Give funnel tests a non-null `workspaceOrganizationId`: `requireCapability` short-circuits on `null`, so the test passes with the gate removed.
- For an allowlist, cover all three states in `capabilities.test.ts`: `null` permits all, a list only its members, `[]` none.

## Step 6: Verify

Run `check:permission-group-enforcement`, `check:application-graph`, `check:capability-subject`, then `bun run --cwd apps/sim test lib/permission-groups`. Compare success-line counts to the previous run: an operation-declared capability adds one operation and one capability; raw-route or parameterized adds one capability; executor/UI-only adds neither. The audits prove *reachability*, not that the rule's logic is right or that every operation reaching the behavior declares it.

## Traps

- **One capability per operation; a narrower one must subsume the broader.** `knowledge.create` and `knowledge.upload` also OR `hideKnowledgeBaseTab`, or a group that withheld the whole module could still create through the API. Re-pointing an operation to a narrower capability means the rule reads both keys.
- **Never `.catch()` an array field.** It is whole-value tolerant: one bad member voids the list, and an allowlist's fallback `null` means unrestricted. Use `tolerantArray`; keep the `Array.isArray` guard in `parsePermissionGroupConfig` (the jsonb column can hold `[]`).
- **Empty allowlist denies all; `null` allows all.** Never collapse them; a `?? []` on this path inverts the unrestricted case.
- **Intersect integration allowlists only via `integration-allowlist.ts`.** One side may say `slack`, the other `slack_v2`; the helpers canonicalize successors and read the successor map with `Object.hasOwn`, since a group naming `constructor` otherwise 500s every enforcement path.
- **Not every principal goes through the funnel.** A workspace API key authorizes as the workspace: no group applies, and **never substitute the key's creator** (it applies a bystander's group to every caller and breaks when they leave; minting a key is itself gated). A delegated `executor` with a `sim_user` subject is **role-only**: a capability names what a *person* may reach, and applying it would make "hide Tables" break every workflow with a Table block. An actorless deployment run passes (it acts with the workspace's authority). **Copilot is not exempt**: it acts as the person. What a run *does* is governed by `assertPermissionsAllowed`; an item that must bind deployed runs is `'executor'`.
- **Capability is checked after the role check.** v2 conceals `NoWorkspaceAccessError` as a 404; refusing on capability first gives an outsider an oracle for which capabilities the org withholds. Do not reorder, and never add a capability check before the role check in a raw route.
