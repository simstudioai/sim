---
name: add-permission-group-item
description: Add a governed item to Sim's enterprise permission groups (a boolean restriction, an allowlist, or a denylist), wired from the field registry through the capability rule to the server gate that refuses. Use when adding a key to `PERMISSION_GROUP_FIELDS` or a capability to `CAPABILITY_RULES`.
argument-hint: <what-to-restrict>
---

# Add Permission Group Item

You are adding one item an organization admin can withhold from a cohort of members. One entry in `apps/sim/lib/permission-groups/fields.ts` produces the write schema, the read schema, the `PermissionGroupConfig` type, the defaults, the tolerant parser, and (for a boolean) the admin editor row.

**The registry does not produce enforcement.** A key with an admin control but no server gate gives an admin a restriction that does not exist. The `enforcement` field, the required `capability` field on every operation, and `scripts/check-permission-group-enforcement.ts` exist to prevent that. You are done when something *refuses*, not when the key parses.

## Read the system first

Paths are under `apps/sim/` unless noted.

- `lib/permission-groups/fields.ts`: the registry, the field builders, `permissionGroupConfigSchema`, `tolerantArray`, `parsePermissionGroupConfig`, and the TSDoc for every `enforcement` value and `PlatformFeatureMeta` field. The DB constraint maps live in `constraints.ts`
- `lib/permission-groups/capabilities.ts`: `CAPABILITY_IDS`, `CAPABILITY_RULES`, `capabilityRefusal`, `refuseCapability`, the static/parameterized split
- `lib/permission-groups/capability-assertions.ts`: the sanctioned assertion API; re-exports `capabilityRefusal`. `capability-error.ts` holds the thrown error, `capability-response.ts` the raw-route 403
- `lib/permission-groups/integration-allowlist.ts`: the canonicalizing allowlist algebra, over the generated `block-successors.generated.ts`
- `lib/permission-groups/resolve.server.ts`: `resolveWorkspaceGroup`, `resolveVerifiedUserAccessControlContext`, `getUserPermissionConfig`, `getUserPermissionConfigForOrganization`, `mergeEnvAllowlist`. `lib/permission-groups/permission-check.ts` re-exports it and keeps the executor gates
- `lib/permission-groups/config-scope.server.ts` (`resolvePermissionGroupConfig`, the per-request memo every assertion resolves through) and `request-scope.server.ts` (`withPermissionGroupScope`, import-free because `withRouteHandler` imports it)
- `lib/core/application/operation.ts` (the required `capability` field, `assertOperationCapability`), `workspace-operation.ts`, and `workspace-authorization.ts` (the funnel)
- `scripts/check-permission-group-enforcement.ts`, `check-application-graph.ts`, `check-capability-subject.ts` (repo root)

## Step 0: Decide what kind of thing it is

| Kind | Builder | Default | Semantics |
|---|---|---|---|
| Boolean restriction | `booleanRestriction(enforcement, feature)` | `false` | `true` withholds. Name it `hideX` / `disableX`, never `allowX` |
| Allowlist | `allowlist(item, enforcement, { limited, empty })` | `null` | `null` allows everything; a list names the only permitted members; `[]` permits **none** |
| Denylist | `denylist(item, enforcement, phrasing)` | `[]` | Empty permits everything; members are refused |

Allowlist when the safe posture is "only what the admin named" and the member set is enumerable (auth modes, connectors, model providers). Denylist when it is "everything except" and the set is open-ended (tool ids, models): an allowlist over a thousand tools grows a hole every time a tool ships. The registry also holds `preference` and `grant` fields (`defaultAgentModel`, `allowSearchApi`); they are not restrictions and this skill does not cover them.

**Which mechanism refuses?** The `enforcement` value is a claim the audit checks.

| Value | Meaning |
|---|---|
| `'capability'` | An operation declares a capability whose rule reads the key; the funnel refuses before the use case runs. The default for anything reachable through an application operation |
| `'executor'` | Read per block/tool/model at run time by `assertPermissionsAllowed` in `lib/permission-groups/permission-check.ts`. Governs what a *run* may do, which no operation gate can express (one API call executes fifty blocks). Only `allowedIntegrations`, `allowedModelProviders`, `deniedModels`, `deniedTools` live here. Their matching primitives live in `lib/permission-groups/`: `block-access.ts` (exemptions, superseded-version resolution), `operation-access.ts` (`createToolAccessGate`), `model-access.ts` (`createModelAccessGate`), `integration-allowlist.ts`, shared so the run-time gate and the editor/Copilot projections cannot drift. `allowedIntegrations` is also asserted outside a run, by `assertSelectorIntegrationAllowed` (`lib/selectors/server/integration-access.ts`) ahead of the provider call in `selectors.execute`, against the selector's own `resourceServiceId` / `integrationBlockTypes`: reaching a provider API is a use of the integration, so an executor key can still need a non-run enforcement site |
| `'ui-only'` | Hides a surface without withholding it. **Almost never right**; nothing ships as `ui-only`. Justify in the `enforcement` comment why a determined caller reaching the data is acceptable, and expect review to question it |

**Is it per-operation at all?** `personal_api_key.use` and `oauth_apps.use` are principal-wide (`PRINCIPAL_WIDE_CAPABILITIES` in `lib/core/application/operation.ts`): they withhold a principal kind across every operation, checked in the funnel's `personal_api_key` / `oauth_access_token` branches (`workspace-authorization.ts`); `app/api/v1/middleware.ts` repeats only the `personal_api_key.use` check, since v1 accepts API keys, not OAuth tokens. Declaring one on an operation throws at definition time.

**Is the decision knowable from the config alone?** A rule needing a request value (an auth mode, a connector id) is *parameterized* and cannot be declared on an operation; see Step 3.

**Is it a gate or a projection?** A key that withholds *fields from a response* rather than the response is a projection. `hideTraceSpans` and `hideCostInfo` work this way: the logs routes declare `capability: 'none'` and strip fields, because refusing the read would withhold the status and error message too. Projections have one owner, `lib/logs/projection.ts` (`resolveLogFieldProjection`, `projectExecutionData`, `projectCostTotal`), carrying the `permission-group-enforced:` annotations. Add yours there; two copies of a redaction rule is how one stops redacting. Also refuse the query that *selects on* a withheld field, or the projection is a filter oracle; `logQuerySelectsCost` / `assertLogCostQueryAllowed` in that module are the shape.

## Step 1: Append the field entry, never insert

```ts
  disableWidgetSharing: booleanRestriction('capability', {
    scope: 'workspace',
    id: 'disable-widget-sharing',
    label: 'Widget Sharing',
    category: 'Collaboration',
    hint: 'Prevent sharing a widget outside the workspace.',
  }),
```

The second argument is the field's `feature` (`PlatformFeatureMeta`); `PLATFORM_FEATURES` in `features.ts` is derived from the registry and appends `configKey`, so a boolean key cannot reach the config without reaching the editor.

- **`scope`** says which group the key is read from: `'workspace'`, `'organization'` (default group only; inert on any other group), or `'workspace-or-organization'`. See `PermissionGroupCapabilityScope` in `fields.ts`. An optional `flag` (`FeatureFlagName`) withholds the key from organizations without that flag and from the public API shapes (`isReleasedConfigKey`).
- **Declaration order is the wire order** of `PermissionGroupConfig`, both zod schemas, and every config JSON crossing the API. Extend the tail; do not tidy the middle.
- **The default must be the permissive value.** Every stored `permission_group.config` row predates your key; `parsePermissionGroupConfig` fills the gap from the default and the update route merges a partial write over the stored config, so a restrictive default silently applies a new restriction to every existing group in every enterprise org. The builders hardcode `false` / `null` / `[]`, so phrase the key so the permissive value is falsy: a `requireWidgetApproval` whose safe default is `true` must be inverted first.
- **The editor stores the inverse.** `withPermissionGroupAccessState` (`ee/access-control/utils/access-state.ts`) writes `!allowed` for a feature row, so an `allowX` name reads backwards.
- **The hint describes access withheld, never a surface hidden.** A `'capability'` key refuses at the API; "Hide the Tables module from the sidebar" tells an admin they are tidying a nav bar while they revoke a module. The hint is also the key's schema description (`z.boolean().describe(feature.hint)`). Write "Revoke the Tables module. Members cannot read or write any table." `PlatformFeatureMeta.hint` carries the rule in its TSDoc.
- **The category must be in `PLATFORM_CATEGORY_ORDER`** (`features.ts`): `Modules`, `Knowledge Base`, `Tables`, `Files`, `Deployment`, `Tools`, `Logs`, `Collaboration`, `Credentials & Access`, `Privacy`. An unlisted category renders last. Categories name what is withheld, never a surface such as "Sidebar".

## Step 2: Only booleans get an admin UI for free

`PLATFORM_FEATURES` keeps only `field.kind === 'boolean-restriction'`. An allowlist or denylist renders **nothing**: the key exists, the API accepts it, and no admin can set it.

Nested pickers hang off the `featureExtras` map in `ee/access-control/components/group-detail.tsx`, keyed by the **feature id of the boolean it nests under**, not the list's own config key:

```tsx
    'hide-knowledge-base': (
      <PermissionGrid
        items={KNOWLEDGE_CONNECTOR_OPTIONS.map(({ value, label }) => ({ id: value, label }))}
        kind='knowledge_connector'
        searchPlaceholder='Search connectors…'
        emptyLabel='No connectors available'
        {...controls}
      />
    ),
```

A new list needs a new `kind`: add it to the `AccessRequestTarget` union and the switches over it in `lib/access-requests/targets.ts`, and a case in `withPermissionGroupAccessState`. An allowlist case uses its `setMember`, which collapses "every member allowed" back to `null`; storing the full set would freeze the allowlist at today's members. A denylist case filters and pushes, as `deniedTools` does.

Choose the parent deliberately: `allowedKnowledgeConnectors` nests under `hide-knowledge-base`, not `disable-knowledge-base-creation`, because a connector attaches to an *existing* KB; nesting under creation would dim the picker for exactly the cohort it serves.

## Step 3: Add the capability id and rule

Skip only for `'executor'` / `'ui-only'`. Add the id to `CAPABILITY_IDS` and the rule to `CAPABILITY_RULES` in `capabilities.ts`, which uses `satisfies { readonly [K in PermissionGroupCapability]: CapabilityRule }` so a new id fails to compile until its rule exists.

**Never replace that `satisfies` with a type annotation.** Annotating widens every entry to `CapabilityRule`, and `StaticPermissionGroupCapability` (derived by filtering the object's own entries for `kind: 'static'`) resolves to **`never`**: no operation can declare any capability, the type system goes quiet about capabilities, and nothing at runtime looks wrong. `AssertsStaticCapabilityResolves` at the bottom of the file catches it. The same applies to every registry here.

Capability ids are **domain-shaped** (`tables.create`); config keys are **surface-shaped** (`disableTableCreation`). `CAPABILITY_RULES` is the only place the two meet.

```ts
  'widgets.share': {
    kind: 'static',
    configKeys: ['disableWidgetSharing'],
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
    describe: 'Sharing widgets',
    deniedBy: (config) => config.disableWidgetSharing,
  },
```

`configKeys` is what the audit reads to prove your key is enforced; it must list every key `deniedBy` reads. `describe` is the subject of one shared sentence, `"<describe> is not available under your organization's permission group"`, so make it a singular noun or gerund that agrees with "is". Exactly two functions build it, both in `capabilities.ts`: `refuseCapability(cap)` throws it as a `PermissionGroupCapabilityError`; `capabilityRefusal(cap)` returns it as a string for a raw route rendering its own body. Never write the sentence at a call site.

Use `'PERMISSION_GROUP_CAPABILITY_BLOCKED'` for `detailCode`. Four rules carry a specific one: `deploy.chat.auth_mode` (`CHAT_AUTH_MODE_NOT_PERMITTED`), `file_share.publish` / `file_share.auth_mode` (`PUBLIC_SHARING_NOT_ALLOWED`), `personal_api_key.use` (`PERSONAL_API_KEYS_DISABLED`), which is why a call site reads the code off the rule and never spells one out. `FORBIDDEN_DETAIL_CODES` in `lib/core/application/forbidden.ts` is closed **over remedies, not causes**: a new code is warranted only when the remedy differs from "ask an organization admin", and needs a TSDoc-documented entry in that tuple, which is published to OpenAPI as the `V2ForbiddenDetailCode` enum.

A **parameterized** rule has `kind: 'parameterized'` and a `deniedBy` taking the request value second: `'knowledge.connectors'` is `(config, connectorType) => allowlistDenies(config.allowedKnowledgeConnectors, connectorType)`. It **cannot be declared on an operation**: the funnel decides from principal, workspace and operation, never request input. `defineWorkspaceOperation` throws at definition time (`Operation <id> declares parameterized capability <cap>; assert it from the use case instead`) rather than letting the operation read as gated while the gate never fires.

## Step 4: Declare it on the operations it governs, or assert it at the call site

`capability` is **required on the `ApplicationOperation` base type** (`lib/core/application/operation.ts`), typed `OperationDeclarableCapability | 'none'`, so a bare object literal minted by a domain factory does not compile without it, *and* guarded at definition time by `assertOperationCapability` (`Operation <id> declares no capability; name one, or 'none' with a reason`). The guard is not redundant: `apps/sim/tsconfig.json` excludes `*.test.ts` / `*.test.tsx` from type-checking and the enforcement audit skips test files, so a fixture is the one construction site no static check reads. An absent capability does not deny; it throws `Cannot read properties of undefined` inside `capabilityDeniedBy`, and **only for a caller whose organization has a permission group**. It passes CI and every personal workspace, then fails in the tenants that bought the feature.

**Static, and the operation is the whole decision**: set `capability` and write no gate code.

```ts
export const shareWidget = defineWorkspaceOperation({
  id: 'widgets.share',
  minimumRole: 'write',
  workspaceApiKey: 'allow',
  capability: 'widgets.share',
  principalKinds: ['session', 'personal_api_key', 'workspace_api_key'],
})
```

**The factory trap.** An operation minted by a factory that does not call `defineWorkspaceOperation` (a hand-frozen object) bypasses the required type and, once bypassed, the audit. The audit matches the whole `define<Domain>Operation` family, resolves a same-file `function` factory (capability fixed in the body or taken as a positional second argument; `lib/table/application/operations.ts` shows both, with **no default** on the positional form so nothing inherits `tables.use` unreviewed), and cross-checks the members of every exported `*Operations` registry against what it parsed. Keep new operations inside an exported `*Operations` registry, mint them through a `define*Operation` builder taking an object literal with a string `id`, and use a `function` factory rather than an arrow const.

**Static, but no operation to hang it on** (a raw route or an organization-level action):

| Helper | Use when |
|---|---|
| `assertWorkspaceCapability(userId, workspaceId, cap, { grants, organizationId? })` | inside a use case; the thrown `PermissionGroupCapabilityError` is projected to a 403 |
| `isWorkspaceCapabilityWithheld(userId, workspaceId, cap, { grants, organizationId? })` | a raw handler rendering its own body; pair with `capabilityRefusal(cap)` |
| `isOrganizationCapabilityWithheld(organizationId, userId, cap)` | an action naming an organization rather than a workspace. Reads the organization's **default** group through `getUserPermissionConfigForOrganization`, outside the per-request memo (keyed by user and workspace) |
| `isCapabilityWithheldForUser(userId, cap, { grants, workspaceId? })` (`lib/permission-groups/user-scope.server.ts`) | a user-level act that may or may not name a workspace (a personal API key, a CLI device-auth handoff). Resolves the workspace's group when given one, else the organization's default group. Outside `capability-assertions.ts` because it reads org membership through the billing graph, and that module is a guarded root of `check:application-graph` |
| `capabilityDeniedBy(cap, config)` | you already hold a resolved config |

`grants` is whether `userId` is the acting person (`capabilityGovernedAuthUserId(auth) === userId`).

Annotate the call site either way:

```ts
  // permission-group-enforced: tables.export — raw route that queries directly and predates the operation boundary
  if (
    table.workspaceId &&
    (await isWorkspaceCapabilityWithheld(userId, table.workspaceId, 'tables.export', {
      grants: capabilityGovernedAuthUserId(auth) === userId,
    }))
  ) {
    return capabilityRefusalResponse('tables.export')
  }
```

`capabilityRefusalResponse` (`lib/permission-groups/capability-response.ts`) is the one builder for that 403: it renders `capabilityRefusal(cap)` *and* reads `details.code` off the rule, so a hand-rolled `NextResponse.json({ error: … }, { status: 403 })` reports the four specifically-coded capabilities as the generic block. v1 deliberately renders its own `{ error: { code, message } }` envelope (`resolveCapabilityRefusal` in `app/api/v1/middleware.ts`).

**Parameterized**: the helpers above are typed `StaticPermissionGroupCapability`, so write a module-local wrapper that reads the rule and raises through `refuseCapability`, and annotate the call site. `assertConnectorTypeAllowed` in `lib/knowledge/application/connectors.ts` is the shape:

```ts
const RULE = CAPABILITY_RULES['knowledge.connectors']
if (!userId) return
const config = await resolvePermissionGroupConfig(userId, workspaceId, undefined)
if (config && RULE.deniedBy(config, connectorType)) refuseCapability('knowledge.connectors')
```

Always route through `CAPABILITY_RULES` and raise with `refuseCapability`: a config key spelled out inline silently stops denying when renamed, and a hand-written message drifts from the funnel's. `validatePublicFileSharing` and `validateChatDeployAuth` in `lib/permission-groups/permission-check.ts` are the other examples. Return early on a missing `userId`: a group is a membership of users, so an actorless caller resolves none, and throwing turns a scheduled sync into a 500.

**Genuinely ungoverned**: write `capability: 'none'` with a `// permission-group-exempt: <reason>` comment directly above it. The reason names why no key applies *and* why a gate would be wrong: *"the executor's own per-run store; no group key names it, and refusing would fail runs the group allows"*.

### Surfaces that do not go through the funnel

**Take the subject from the helper for the identity you hold, never the nearest `userId`.** Each returns `null` for a caller no group governs (workspace key, internal JWT, executor delegation), and `null` is a *pass*.

| You hold | Helper |
|---|---|
| `Principal` | `capabilityGovernedPrincipalUserId` (`lib/core/application`), mirroring the funnel, executor exemption included |
| v1 `RateLimitResult` | `capabilityGovernedUserId(rateLimit)` (`app/api/v1/middleware.ts`), branching on `keyType`, never on the presence of `userId` |
| `TableAccessPrincipal` | `capabilityGovernedUserId(principal)` (`app/api/table/utils.ts`) |
| `AuthResult` from `checkSessionOrInternalAuth` | `capabilityGovernedAuthUserId` (same file); an internal JWT's `userId` is the run's actor, a bystander |

When the subject is **persisted and read back later** (the table dispatch pipeline stamps it on `table_run_dispatches` / `table_row_executions` so auto-fired cells run under the person the write was gated for), declare it `capabilityGovernedUserId: string | null`, required with an explicit `null`. An optional field with a fallback lets producers silently use `triggeredByUserId` (an *attribution* naming the billed account) as the subject. A persisted subject also has a lifecycle: `lib/users/account-deletion.ts` cancels the dispatches stamped with a deleted user.

- **`/api/v1`** authorizes in `app/api/v1/middleware.ts`. Every route threads a `V1RouteCapability` (`StaticPermissionGroupCapability | 'none'`, required and spelled out) matching what its v2 or internal counterpart declares. `check-capability-subject.ts` audits v1 subjects only; other surfaces rely on the `capabilityGoverned*` helpers.
- **Raw internal table routes** (`/api/table/**`) share one gate in `checkAccess` (`app/api/table/utils.ts`), taking a `TableAccessPrincipal` union (`{ kind: 'user'; userId }` or `{ kind: 'workspace_api_key'; keyCreatorUserId }`) so a bare id does not type-check. `tableAccessPrincipal(rateLimit)` builds it for v1.
- **The route-wrapper graph.** `withRouteHandler` imports `request-scope.server.ts` and nothing heavier. Import a resolver at the *call site*, never from the wrapper or `lib/core/application` (Step 6).

### Leave the action out of every page

A gate alone leaves a button that can only fail. Ask `usePermissionConfig().isCapabilityAllowed('<id>')` wherever a page offers the action, and omit the action when it is denied; `disabled` stays for workspace roles and in-flight work. Cover every entry point: header actions, the empty state, context menus, the command palette (an action's `allowed` field in `search-modal.tsx`), and URL params that open a modal. Never read `config.<key>` for this: the rule can honor more keys than the one you would name.

For an allowlist, filter the options with the parameterized form, `isCapabilityAllowed('knowledge.connectors', type)`, and end the list with `RequestMoreAccess`, which shows only when an admin lets members request more. Keep whatever a member needs to undo existing exposure, such as unsharing a file. Under `/o/[organizationId]` there is no workspace, so send the decision in `lib/organizations/surface.ts`.

`check:permission-group-enforcement` fails on a capability no page reads. `NO_PAGE_READS` in that script is for a capability whose decision reaches the page another way, or that no page offers, with the reason.

## Step 5: Add it to the coercion corpus

Add the key to **both** the `input` and `expected` objects of the `'a fully populated legacy config'` fixture in `lib/permission-groups/fields.test.ts`, set to a non-default value. That fixture is the pinned coercion corpus: a row that changes in a later diff is a semantic decision someone defends. The file's other tests derive from `DEFAULT_PERMISSION_GROUP_CONFIG` (the seeded fuzz, write/default/read key-set agreement, boolean-to-`PLATFORM_FEATURES` coverage) and pick your key up for free.

**Give the funnel test a real `workspaceOrganizationId`.** `requireCapability` (`lib/core/application/workspace-authorization.ts`) short-circuits when it is `null`, so a fixture leaving it null passes with the gate present *and* removed.

Add a case to `capabilities.test.ts` for any rule with logic beyond reading one key. For an allowlist assert all three states: `null` permits every member, a populated list only the named ones, `[]` permits **none**, as `capabilities.test.ts` does for `knowledge.connectors`.

## Step 6: Keep the graph light

`scripts/check-application-graph.ts` walks **runtime** `import` / `export … from` edges (`import type` is erased and allowed) out of five guarded roots:

| Guarded root | Forbidden |
|---|---|
| `lib/core/application/index.ts`, and `lib/permission-groups/` `capabilities.ts` / `capability-assertions.ts` / `config-scope.server.ts` | `providers/`, `blocks/`, `tools/`, `executor/`, `lib/uploads/`, `lib/workflows/` |
| `lib/core/utils/with-route-handler.ts` | those six **plus** `lib/billing/`, `lib/permission-groups/resolve.server`, `lib/auth`, `lib/mothership/`, `lib/knowledge/` |

`lib/billing/` stays allowed for the funnel roots because `resolve.server.ts` reads the subscription to decide whether an organization is on an enterprise plan; the wrapper only opens the memo scope. A broken edge shows up only indirectly (unrelated tests failing on partial mocks), so run this audit after adding any import.

## Step 7: Verify

```bash
bun run check:permission-group-enforcement
bun run check:application-graph
bun run check:capability-subject
cd apps/sim && bun run type-check
bun run --cwd apps/sim test lib/permission-groups
```

Also `bun run check:api-validation:strict` if you touched a contract or the group routes. `bun run check:audits` runs every `check:*` script (including the `:strict` variant) but not type-check or tests.

Read the success lines, not the exit codes, and check the counts grew by exactly what you added: an operation-declared capability adds one operation and one capability; a raw-route or parameterized capability adds one capability and no operation; an executor-gated or UI-only item adds neither.

```
✓ permission-group enforcement: <N> operations declare a capability, <M> capabilities all enforced
✅ Application graph clean: <N> roots reach none of <M> forbidden module trees
check:capability-subject — <N> v1 files, <M> capability subjects resolved through capabilityGovernedUserId.
```

The enforcement audit is all-or-nothing, with no migration mode that exits 0 with work outstanding. It reads source text, so it refuses success when its parsers come up empty or disagree; if a self-check fires, teach the parsers the new form rather than working around it.

The audits prove *reachability* (your capability is named somewhere, your key is read by some rule), not that the rule's logic is right or that every operation reaching the behavior declares it. Green is not proof the gate fires.

## Traps

**An operation carries exactly ONE capability, and a narrower capability must subsume the broader one it replaced.** `knowledge.create` (`disableKnowledgeBaseCreation`) and `knowledge.upload` (`disableKnowledgeBaseFileUpload`) each also OR `hideKnowledgeBaseTab` in `deniedBy`; otherwise a group that withheld the whole module could still create a KB through the API. Whenever you re-point an operation to a more specific capability, the specific rule reads both keys.

**`.catch()` on an array field is a fail-open security bug.** `z.array(item).catch(fallback)` is whole-value tolerant: one bad member discards every good one, and on an allowlist the fallback is `null`, which means **unrestricted**. `tolerantArray` in `fields.ts` filters element by element and fails closed. Never swap it for `.catch()` or hand-roll a parallel coercion path.

**`parsePermissionGroupConfig` must keep its `Array.isArray` guard.** `typeof [] === 'object'`, the column is `jsonb` so a row can hold `[]`, and `z.object().parse([])` throws; the guard returns the defaults instead of taking down the request. `tolerantArray` carries the mirror-image guard.

**An empty allowlist denies everything; `null` allows everything.** They must never collapse, in the parser, the editor, or a `deniedBy`. `allowlistDenies` encodes it as `allowed !== null && !allowed.includes(member)`; a `?? []` anywhere on this path inverts the unrestricted case.

**Canonicalize both halves of an integration allowlist *before* intersecting.** `allowedIntegrations` and the deployment's `ALLOWED_INTEGRATIONS` are written independently, so one can name `slack` and the other `slack_v2`; fold only case and they intersect to nothing, hiding an integration both allow. Compose `intersectAccessControlAllowlists` / `toAccessControlAllowlist` / `resolveAccessControlBlockType` from `integration-allowlist.ts`, never a hand-rolled `Set` intersection, and successor-resolve the type you test the same way. They resolve through `block-successors.generated.ts`, a projection of the block registry because `check:application-graph` forbids the funnel from importing `blocks/`; `check:block-successors` fails the build when it drifts. Read that map only through `Object.hasOwn`: the ids are admin-supplied jsonb, and a group naming `constructor` otherwise gets an inherited function and 500s every enforcement path that reads it.

**Not everyone goes through the funnel.**

| Principal | Rule |
|---|---|
| **Workspace API key** | Authorizes as the workspace: no user, so no group resolves and `operation.capability` does not apply. **Never substitute the key's creator** (not in the funnel, `checkAccess`, v1, or the log projection): it applies a bystander's group to every caller of a shared key and breaks the key when that person leaves. Minting a workspace key is itself capability-gated |
| **Delegated `executor` with a `sim_user` subject** | **Role only** (`requireCurrentHumanRole`). A capability names what a *person* may reach, while a run reaches resources because a block does; applying capabilities would make "hide Tables" break every workflow with a Table block |
| **Actorless deployment run** (delegated executor, `mode: 'deployment'`, no subject) | Passes through: a deployed workflow acts with the workspace's authority. Denying would 403 every scheduled run, webhook and public-API call the moment a group withheld anything |
| **Copilot** | **NOT exempt.** A delegated principal with a `sim_user` subject whose `serviceId` is not `executor` takes the full `requireCurrentHumanAccess`, capability check included. Copilot acts *as the person* |

What a run *does* is still governed by `assertPermissionsAllowed`; an item that must bind a deployed run belongs at `enforcement: 'executor'`.

**Capability is checked after the role check, on purpose.** `requireCurrentHumanAccess` runs `requirePermission` first. The v2 surface conceals `NoWorkspaceAccessError` as a 404 so a non-member cannot learn the resource exists; refusing on capability first would hand an outsider an oracle for which capabilities the organization withholds. Do not reorder, and do not add a capability check upstream of the role check in a raw route; the v1 middleware states the same rule in its TSDoc.

Audit the finished item with the `validate-permission-group-item` skill.
