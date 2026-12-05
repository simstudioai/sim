---
name: validate-permission-group-item
description: Audit an existing enterprise permission-group item end-to-end — registry entry, schemas, type, defaults, tolerant parser, admin UI, capability rule, enforcement site, and tests — proving the gate actually refuses rather than assuming it. Use when checking a key in `PERMISSION_GROUP_FIELDS` or a capability in `CAPABILITY_RULES`.
argument-hint: <config-key-or-capability-id>
---

# Validate Permission Group Item

The question is not "does this key exist in the right places" (the registry makes most of that compiler-enforced). It is:

> **If an organization admin sets this, what refuses, and can I make that refusal happen?**

A key with an admin control but no server gate passes every structural audit. Assume nothing enforces until you have found the throw. Read `add-permission-group-item` first: it owns the invariants and their reasons; this skill is the audit procedure.

## Step 1: Registry entry and copy

Record the builder, `enforcement`, `scope` and position in `lib/permission-groups/fields.ts`.

- `git log -p` shows the key appended, never moved (wire order; no test catches a reorder).
- The name keeps the permissive value falsy (no `allowX` boolean).
- `scope` is true: an `organization` key read from a workspace group, or the reverse, misleads the admin about which group applies.
- **The hint, label and category tell the truth.** A `'capability'` key refuses at the API, so "Hide the … from the sidebar" is a lie an admin acts on; the same string is the active-restriction prose Copilot reads. An allowlist's `empty` phrasing says "none allowed", not "unrestricted". Rank a misleading hint with the enforcement findings.

## Step 2: Nothing bypasses the derivation

```bash
grep -rn "<configKey>" apps/sim --include='*.ts' --include='*.tsx' \
  | grep -vE 'lib/permission-groups/(fields|resolve\.server|config-scope\.server)\.ts'
```

Every hit should be a rule's `deniedBy`, an enforcement site, a UI binding, or a test. A route restating the key, a client re-deriving a default, a second coercion path, a config read not via `parsePermissionGroupConfig`/`resolvePermissionGroupConfig`, a `.catch()` on an array, a `?? []` on an allowlist, or a hand-rolled integration-allowlist comparison is a finding. Confirm `parsePermissionGroupConfig` keeps its `Array.isArray` guard and `CAPABILITY_RULES` keeps `satisfies`.

## Step 3: Admin UI (`ee/access-control/components/group-detail.tsx`)

- Booleans render from `PLATFORM_FEATURES`; check the category is in `PLATFORM_CATEGORY_ORDER`.
- A nested allowlist/denylist renders nothing unless it has an `AccessRequestTarget` kind and a `PermissionGrid` in `featureExtras` under the right parent feature id. No picker means no admin can set it. The four run-scoped lists render from the Providers and Blocks sections instead; don't report them for `featureExtras`.
- Allowlist writes (`ee/access-control/utils/access-state.ts`) collapse a full selection back to `null`; a denylist write must not.

## Step 4: Capability rule

- `kind` is right: a rule needing a request value is `'parameterized'`.
- A narrower capability that replaced a broader one also reads the broader key: check `git log` for a re-pointed `capability:` and verify the rule grew the key in the same commit.
- `detailCode` matches the remedy; `describe` reads as the subject of "… is not available under your organization's permission group". A call site writing the sentence itself is drift.

## Step 5: Prove the enforcement

The step this skill exists for. Find the **actual refusal**: file, line, and what the caller sees.

```bash
grep -rn "'<capability-id>'" apps/sim --include='*.ts' --include='*.tsx'
grep -rn "permission-group-enforced: <capability-id>" apps/sim
```

The second grep misses an annotation in a TSDoc block above the statement; read the surrounding function. Classify into exactly one:

1. **Declared on operations** (funnel: `requireCurrentHumanAccess` → `requireCapability`). Verify coverage is *complete*: enumerate every route and tool reaching the same behavior; one declaring `capability: 'none'` is the hole. A capability declared on an operation nothing routes to also satisfies the audit.
2. **Asserted at a call site**: must go through `capability-assertions.ts` / `isCapabilityWithheldForUser` or `CAPABILITY_RULES[id].deniedBy`, raise via `refuseCapability`, or wrap `capabilityRefusal(cap)` where the surface keeps its own error type (OAuth, MCP, `OrchestrationError`); a hand-written refusal message is the finding (the decision can look right while the message drifts). Raw routes render `capabilityRefusalResponse`. Examples: `assertConnectorTypeAllowed`, `app/api/logs/stats/route.ts`. `grep -rln "capabilityRefusal(" apps/sim/app --include=route.ts` lists raw routes still hand-rolling the 403: a finding when the capability carries a specific `detailCode`, otherwise a note. v1 renders its own envelope on purpose.
3. **Executor-gated** by `assertPermissionsAllowed` through the shared `lib/permission-groups/*-access.ts` primitives; a second copy of a match rule is a finding. Check the compared id is the vocabulary the admin UI writes (`deniedTools` holds `tools.access` ids verbatim, version suffix included), and that non-run paths reaching the third party are gated too (`assertSelectorIntegrationAllowed` for `allowedIntegrations`).
4. **A field projection** (`logs.trace_spans`, `logs.cost`): single owner `lib/logs/projection.ts`. A second redaction, or a query that filters/sorts on a withheld field, is the finding.
5. **Nothing.** Report: "an organization that sets this believes it applied a restriction that does not exist".

Principal-wide capabilities (`personal_api_key.use`, `oauth_apps.use`) fit none of these: their absence from every `capability:` field is correct.

**Then make the refusal happen**: write a failing case, or remove the gate and confirm an existing test goes red; restore afterward. Check the fixture's `workspaceOrganizationId` first: `requireCapability` short-circuits on `null`, so such a test proves nothing even before you touch it.

**Check the subject.** The gate's user id must come from the `capabilityGoverned*` helper for the identity held. Reading `rateLimit.userId` (a workspace key's creator), `auth.userId` (an internal JWT's run actor) or `triggeredByUserId` (a billing attribution) into a sink is a finding; `check:capability-subject` covers v1 only. A proposal to make a persisted subject optional, to drop the definition-time `capability` guard (test fixtures are the one construction site no static check reads), or to exempt Copilot is a finding.

## Step 6: Tests and checks

- `fields.test.ts`: key in both halves of `'a fully populated legacy config'`.
- `capabilities.test.ts`: a case for any rule with logic beyond one key (subsumption, allowlist `null`/list/`[]`, auth-mode membership). `features.test.ts`: a non-boolean key's `limited`/`empty` prose pinned.
- Run `check:permission-group-enforcement`, `check:application-graph`, `check:capability-subject`, and `bun run --cwd apps/sim test lib/permission-groups`; the success-line counts must include this item. The audits prove reachability, never correctness: Step 5 covers the rest.

## Known gaps: do not re-report

These are deliberate (reasons in `add-permission-group-item` Traps): a workspace API key resolves no group; an executor delegation is role-only; an actorless deployment run passes; capability is checked after the role check; nothing ships as `ui-only`. `allowedEgressHosts` does not exist: a request for one is a feature, not missing wiring.

## Report

1. **Kind and enforcement**, as declared and whether true.
2. **The refusal**: file, line, error, what the caller sees (status, `detailCode`, message); or its projection owner; or nothing.
3. **The subject**: whose user id the gate reads; a workspace key reaches it ungated, never as its creator.
4. **Proof**: the test that fails with the gate removed, or that none exists.
5. **Coverage gaps**: routes, tools, surfaces reaching the behavior without the gate.
6. **Findings**, ordered: unenforced key > key creator substituted for the acting principal > fail-open coercion > incomplete operation coverage > allowlist three-state confusion > admin copy that misstates enforcement > duplicated projection > missing admin UI > missing test > cosmetic.
