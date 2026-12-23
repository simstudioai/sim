---
name: validate-permission-group-item
description: Audit an existing enterprise permission-group item end to end (registry entry, schemas, defaults, parser, admin UI, capability rule, enforcement site, tests), proving the gate actually refuses. Use when checking a key in `PERMISSION_GROUP_FIELDS` or a capability in `CAPABILITY_RULES`.
argument-hint: <config-key-or-capability-id>
---

# Validate Permission Group Item

The registry makes most placement compiler-enforced, so the question is:

> **If an organization admin sets this, what refuses, and can I make that refusal happen?**

A key with an admin control but no server gate passes every structural audit. Assume nothing enforces until you have found the throw.

`add-permission-group-item` owns the procedure and the reason for every invariant below; read it for *why*, and start from its "Read the system first" list. Paths are under `apps/sim/` unless noted.

## Step 1: Registry entry (`lib/permission-groups/fields.ts`)

Record the builder, the `enforcement`, the `scope`, and the position.

- **Default permissive?** The builders hardcode `false` / `null` / `[]`, so the risk is a *name* that inverts the meaning: an `allowX` boolean. The editor stores `!allowed` for a feature row (`withPermissionGroupAccessState` in `ee/access-control/utils/access-state.ts`), so a positively-named boolean reads backwards.
- **Position stable?** Declaration order is the wire order, and no test catches a reorder. If `git log -p` shows the key was ever *moved* rather than appended, report it.
- **Phrasing accurate?** An allowlist's `{ limited, empty }` and a denylist's string become the key's schema description. Confirm `empty` says "none allowed", not "unrestricted".
- **Does the `hint` tell the truth?** The highest-value read in this step. A `'capability'` key refuses at the API, so a hint saying it hides a tab, module, or nav item "from the sidebar" is a **lie an admin acts on**: they believe they are tidying chrome while withholding a module. Any "Hide the …" hint on a `'capability'` key is a finding, not a nit; check `label` and `category` the same way (a "Sidebar" or "Settings Tabs" section makes the claim structurally).
- **`scope` right?** An `'organization'` key is read only from the default group; confirm the enforcement site reads the group the scope claims.

## Step 2: Schemas, type, defaults, parser

All are derived by `collectFieldProperty` from the registry. **Do not hand-verify them.** Verify nothing bypasses the derivation:

```bash
grep -rn "<configKey>" apps/sim --include='*.ts' --include='*.tsx' \
  | grep -vE 'lib/permission-groups/(fields|resolve\.server|config-scope\.server)\.ts'
```

`capabilities.ts` stays in the output on purpose: its `CAPABILITY_RULES` entry is the authoritative read. Every hit should be a rule's `deniedBy`, an enforcement site, a UI binding, or a test. A route restating the key, a client re-deriving a default, or a second coercion path is a leak. Specifically:

- **`z.array(...).catch(...)` anywhere on this key's path**: fail-**open** on an allowlist. Rank it with the enforcement findings.
- **`?? []` applied to an allowlist**: collapses "allows everything" into "allows nothing".
- **A hand-rolled comparison against an integration allowlist** instead of `integration-allowlist.ts` (`intersectAccessControlAllowlists` / `toAccessControlAllowlist` / `resolveAccessControlBlockType`) on both halves before intersecting, or a bare bracket lookup into `block-successors.generated.ts` instead of `Object.hasOwn`.
- **Any config read not from `parsePermissionGroupConfig` or a `resolvePermissionGroupConfig` caller.**

Two structural guards must still be present; any weakening is a top-tier finding:

- `parsePermissionGroupConfig` still tests `Array.isArray(config)`, and `tolerantArray` its mirror image.
- `CAPABILITY_RULES` still uses `satisfies`, not an annotation (`AssertsStaticCapabilityResolves` catches it).

Confirm the assertions at the bottom of `fields.ts` still name a field of this kind (`AssertsAllowlistStaysPrecise`, `AssertsDenylistStaysPrecise`, `AssertsRestrictionStaysPrecise`, `AssertsAuthTypesStayPrecise`, `AssertsParserReturnsTheConfig`): a zod generic degrading to `unknown` is invisible at runtime and quietly loses every call site's narrowing.

## Step 3: Admin UI (`ee/access-control/components/group-detail.tsx`)

- **Boolean:** appears automatically via `PLATFORM_FEATURES`. Confirm its `category` is in `PLATFORM_CATEGORY_ORDER`; an unlisted one renders after every ordered section.
- **Nested allowlist / denylist** (one that qualifies a platform-feature boolean): renders **nothing** unless it is in the `featureExtras` map, keyed by the *parent boolean's feature id*, not the config key. No picker there means no admin can ever set it; report it. Top-level lists (`allowedIntegrations`, `allowedModelProviders`, `deniedModels`, `deniedTools`) render from the dedicated provider and block sections instead; check them there.
- Check the list's case in `withPermissionGroupAccessState`. An **allowlist** uses `setMember`, which collapses a full selection back to `null` (otherwise the allowlist freezes at today's members). A **denylist** filters and pushes and never collapses: an empty denylist denies nothing, and a full one is a real state.
- Check the parent is the right one (`allowedKnowledgeConnectors` under `hide-knowledge-base`, not `disable-knowledge-base-creation`).

## Step 4: Capability rule

A `'capability'` key must appear in some rule's `configKeys`; the audit asserts this and the converse (a key declared `'executor'` or `'ui-only'` that a rule reads is flagged). Then check what the audit cannot:

- **`configKeys` lists every key `deniedBy` reads.** The audit parses it textually and never reads the closure.
- **`kind` is right.** A rule needing a request value must be `'parameterized'`; a parameterized rule named on an operation cannot have run (`assertOperationCapability` throws at definition time), so something else is wrong.
- **A narrower capability subsumes the broader one it replaced.** Precedent: `knowledge.create` / `knowledge.upload` both read `hideKnowledgeBaseTab`. Check `git log` for a re-pointed `capability:` and verify the narrower rule grew the broader key in the same commit.
- **`detailCode` matches the remedy**: `PERMISSION_GROUP_CAPABILITY_BLOCKED` unless the remedy differs from "ask an organization admin". Any code in use needs a TSDoc-documented entry in `FORBIDDEN_DETAIL_CODES` (`lib/core/application/forbidden.ts`).
- **`describe` reads correctly** as the subject of `"<describe> is not available under your organization's permission group"`. Only `refuseCapability` and `capabilityRefusal` build that sentence; a call site writing it out is a drift finding.

## Step 5: Prove the enforcement, do not assume it

Find the **actual refusal**, name file and line, and say what a caller sees.

```bash
grep -rn "'<capability-id>'" apps/sim --include='*.ts' --include='*.tsx'
grep -rn "permission-group-enforced: <capability-id>" apps/sim
```

The second grep misses an annotation in a TSDoc block above the enclosing statement; read the surrounding function.

Classify into exactly one of:

1. **Declared on operations.** The funnel enforces in `requireCurrentHumanAccess` → `requireCapability`. Verify the set is *complete*: enumerate every route and tool reaching the same behavior. One declaring `capability: 'none'` is the hole.
2. **Asserted at a call site** with a `// permission-group-enforced: <id> — <reason>` annotation. Verify it decides through `capability-assertions.ts` (`assertWorkspaceCapability`, `isWorkspaceCapabilityWithheld`, `isOrganizationCapabilityWithheld`, `capabilityDeniedBy`), through `isCapabilityWithheldForUser` (`lib/permission-groups/user-scope.server.ts`; `cliHandoffRefusal` in `lib/cli-auth/authorization.ts` is the shape), or through `CAPABILITY_RULES['<id>'].deniedBy(...)`, never `config.disableX` inline. **And** verify it raises through `refuseCapability` / `capabilityRefusal(cap)` rather than its own `ForbiddenOperationError` with a hand-written message: the easy half to miss, because the decision looks right. Use-case shape: `validatePublicFileSharing`, `validateChatDeployAuth` (`lib/permission-groups/permission-check.ts`), `assertConnectorTypeAllowed` (`lib/knowledge/application/connectors.ts`). Raw-route shape: `app/api/workspaces/[id]/inbox/tasks/route.ts`, `app/api/table/[tableId]/export/route.ts`. A raw route renders through `capabilityRefusalResponse`, which carries `details.code`; a hand-rolled `NextResponse.json({ error: capabilityRefusal(cap) }, { status: 403 })` reports the four specifically-coded capabilities (`deploy.chat.auth_mode`, `file_share.publish`, `file_share.auth_mode`, `personal_api_key.use`) as the generic block. `grep -rln "capabilityRefusal(" apps/sim/app --include=route.ts` lists the routes still hand-rolling it (ignore `app/api/v1/middleware.ts`, `app/api/table/utils.ts`, and the v2 envelope). A route you add or touch converges; report an untouched one as a finding when its capability carries a specific code, otherwise as a note. v1 deliberately does not converge (`resolveCapabilityRefusal` in `app/api/v1/middleware.ts`).
3. **Executor-gated** by `assertPermissionsAllowed`, per block / tool / model, through the shared primitives in `lib/permission-groups/` (`block-access.ts`, `operation-access.ts`, `model-access.ts`, `integration-allowlist.ts`); a second copy of a match rule is a finding. Verify the branch throws a real error and compares the vocabulary the admin UI writes: `deniedTools` holds block `tools.access` ids verbatim, version suffix included. `allowedIntegrations` is also enforced off the run by `assertSelectorIntegrationAllowed` (`lib/selectors/server/integration-access.ts`), so check every non-run path that reaches the third party too.
4. **A field projection, not a gate.** `logs.trace_spans` and `logs.cost` withhold fields, so the logs routes correctly declare `capability: 'none'`. Single owner: `lib/logs/projection.ts` (`resolveLogFieldProjection`, `projectExecutionData`, `projectCostTotal`). A **second** implementation of the same redaction is the finding, as is a query that lets a caller filter or sort on a withheld field.
5. **Nothing.** Report as a defect: "an organization that sets this believes it applied a restriction that does not exist".

The principal-wide capabilities (`personal_api_key.use`, `oauth_apps.use`; `PRINCIPAL_WIDE_CAPABILITIES` in `lib/core/application/operation.ts`) fit none of these. They withhold a principal kind in the funnel's `personal_api_key` / `oauth_access_token` branches (`lib/core/application/workspace-authorization.ts`) and in `app/api/v1/middleware.ts`; their absence from every `capability:` field is correct.

Then **make the refusal happen**: write a failing case, or remove the gate (the `capability:` field, the `deniedBy` body, the assertion call) and confirm an existing test goes red. A test that still passes with the gate removed proves nothing. Restore afterward. Check the fixture's `workspaceOrganizationId` first: `requireCapability` short-circuits when it is `null`, so such a test proves nothing even before you touch it.

For an allowlist, test the three states separately: `null` permits every member, a populated list only the named ones, `[]` permits **none**. `capabilities.test.ts` pins all three for `knowledge.connectors`; less elsewhere is a gap.

### Who the gate runs against

Every capability sink takes its subject from the `capabilityGoverned*` helper for the identity the surface holds (`add-permission-group-item` → Surfaces that do not go through the funnel). Reading `rateLimit.userId`, `auth.userId`, `subjectUserId` or `triggeredByUserId` into a sink is the finding: for a workspace key the first is the key's *creator*, for an internal JWT the second is the run's actor, and the last is a billing *attribution*. `check-capability-subject.ts` audits **v1 only**, so every other surface is on you.

- A persisted subject (`capabilityGovernedUserId` on `table_run_dispatches` / `table_row_executions`) must stay required `string | null`; a proposal to make it optional is a finding.
- **`/api/v1`** authorizes in `app/api/v1/middleware.ts`, not `authorizeWorkspaceOperation`; each route threads a required, spelled-out `V1RouteCapability`.
- **Raw internal table routes** gate `tables.use` in `checkAccess` (`app/api/table/utils.ts`) via `TableAccessPrincipal`; `tableAccessPrincipal(rateLimit)` is the one place v1 builds it.
- **The definition-time `undefined` guard** (`assertOperationCapability`) stays even though `capability` is required on the `ApplicationOperation` base type: test files escape type-check and the audit, so a proposal to drop it is a finding.

### What the pages offer

Set the key for a member and open every page that offers the action. Report a control still shown that can only fail, and one hidden from a member the group does not restrict. The audit proves only that *some* page reads the capability, so check each entry point: header, empty state, context menu, command palette, and URL params that open a modal.

## Step 6: Tests

- **`fields.test.ts`**: the key is in both the `input` and `expected` halves of the `'a fully populated legacy config'` fixture. The rest of the file derives from `DEFAULT_PERMISSION_GROUP_CONFIG` and needs no per-key edit.
- **`capabilities.test.ts`**: a case for any rule with logic beyond reading one key (subsumption, allowlist three-state, auth-mode membership).
- **`config-scope.server.test.ts`**: the per-request memo. A gate resolving the config outside `resolvePermissionGroupConfig` is a Step 2 finding.

## Step 7: Run the checks

```bash
bun run check:permission-group-enforcement
bun run check:application-graph
bun run check:capability-subject
cd apps/sim && bun run type-check
bun run --cwd apps/sim test lib/permission-groups
```

Read the output, not the exit codes; the counts must include the item under audit:

```
✓ permission-group enforcement: <N> operations declare a capability, <M> capabilities all enforced
✅ Application graph clean: <N> roots reach none of <M> forbidden module trees
check:capability-subject — <N> v1 files, <M> capability subjects resolved through capabilityGovernedUserId.
```

| Audit | What it catches |
|---|---|
| `check:permission-group-enforcement` | Every operation declares a capability and every capability is enforced. All-or-nothing: there is no `pending enforcement:` list to look for |
| `check:application-graph` | The funnel roots and `with-route-handler.ts` reach no heavy module tree at *runtime*. A gate importing a resolver into a guarded root is a finding even if the gate is correct |
| `check:capability-subject` | Every v1 sink takes its subject from `capabilityGovernedUserId`, no v1 file outside the middleware imports the permission-group modules, and at least one governed sink was found |

Two ways the enforcement audit passes without proving what you want:

- **Vacuous parse.** It reads source with regexes, so it refuses success when the registries parse to nothing, cross-checks rule count against capability count, reports any unreadable `id`, fails a file that mints an operation but parses to **zero** declarations, and flags an exported `*Operations` registry member it read no operation from. If one fires the audit is broken, not the code: fix the parsers rather than leaving it green.
- **A capability declared on an operation nothing routes to.** The declaration alone satisfies it.

The audits prove *reachability*, never correctness; Step 5 covers the rest.

## Known gaps: recognize these, do not re-report them

Each is deliberate; `add-permission-group-item` → Traps carries the reasoning.

- A workspace API key resolves no permission group (never substitute its creator).
- An executor delegation carries role but not capabilities.
- An actorless deployment run passes through; `assertPermissionsAllowed` still governs what it does.
- Copilot is **not** exempt; a proposal to exempt it is a finding.
- Capability is checked after the role check, so a non-member gets a 404, not a capability oracle.
- `allowedEgressHosts` does not exist; a request for one is a feature, not missing wiring.
- Nothing ships as `ui-only`; its absence is not a gap.

## Report format

1. **Kind and enforcement**: as declared, and whether the declaration is true.
2. **The refusal**: file, line, error thrown, what the caller sees (status, `detailCode`, message). Or: it is a projection, and here is its single owner. Or: nothing refuses.
3. **The subject**: whose user id the gate reads, and that a workspace key reaches it ungated rather than as its creator.
4. **Proof**: the test that fails when the gate is removed, or that no such test exists.
5. **Coverage gaps**: routes, tools, surfaces reaching the same behavior without the gate.
6. **Findings**, ordered: unenforced key > key-creator substituted for the acting principal > fail-open coercion (`.catch()` on an array, a dropped `Array.isArray` guard, `CAPABILITY_RULES` annotated instead of `satisfies`) > incomplete operation coverage > allowlist three-state confusion > **admin copy that misstates the enforcement** > duplicated projection logic > missing admin UI > missing test > cosmetic.

A hint saying "hide" for a key that 403s is not cosmetic: an admin ticks it believing they hid a link, and members lose the module. Rank it with the enforcement findings.
