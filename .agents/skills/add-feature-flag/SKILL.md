---
name: add-feature-flag
description: Add a runtime feature flag (AppConfig-backed on prod, secret fallback off-prod), global by default or optionally gated by workspace id, org id, user id, or platform admin
argument-hint: <flag-name>
---

# Add Feature Flag

A **runtime feature flag** changes on prod with no redeploy (AWS AppConfig). Prefer a global on/off flag unless the rollout needs per-workspace, per-organization, per-user, or platform-admin targeting.

Use `@/lib/core/config/env-flags.ts` instead for a fixed per-deployment toggle or capability detection (`isProd`, `isHosted`, `isBillingEnabled`): those are module-load booleans. Never add gated flags there.

## The flag model

A flag's gating rule lives only in the hosted AppConfig document (`AppConfigGateRule` in `@/lib/core/config/appconfig-rules.ts`). It is ON for a context when any clause matches:

```ts
{
  enabled?: boolean       // global default for everyone
  workspaceIds?: string[] // allowlisted workspace ids
  orgIds?: string[]       // allowlisted organization ids
  userIds?: string[]      // allowlisted user ids
  adminEnabled?: boolean  // platform admins
}
```

None of this is expressible in code, so no environment can grant access from a code literal. Off AppConfig (self-hosted, OSS, local), a flag is on or off from its fallback secret, or always off when `fallback` is `null`.

## Steps

1. **Confirm the granularity before editing code.** If the user has not said, stop and ask:

   > Should `<flag-name>` be a global on/off flag (recommended), or does it need rollout targeting by workspace, organization, user, and/or platform admin?

   - Recommend **global**. Don't infer scoped gating because the call site already has a workspace, user, or organization id.
   - If the user picks scoped gating without naming dimensions, ask which of workspace, organization, user, and platform admin. Wire only those.

2. **Define the flag.** Add one entry to `FEATURE_FLAGS` in `apps/sim/lib/core/config/feature-flags.ts`, keyed by the kebab-case name:

   ```ts
   '<flag-name>': {
     description: '<what this gates>',
     fallback: '<FLAG_SECRET>', // or null for AppConfig-only
   },
   ```

   `fallback` is typed `keyof typeof env | null`, so add `<FLAG_SECRET>` to `apps/sim/lib/core/config/env.ts` (and the deployment's secret store) first; a truthy value turns the flag on globally off AppConfig. Use `null` for a flag that must stay off outside AppConfig. Never add workspace/org/user/admin defaults here. The entry makes `<flag-name>` a valid `FeatureFlagName`.

3. **Gate the call site at the chosen granularity.** Global mode passes no context, and never fetches or threads ids just for the flag:

   ```ts
   import { isFeatureEnabled } from '@/lib/core/config/feature-flags'

   if (await isFeatureEnabled('<flag-name>')) {
     // gated behavior
   }
   ```

   Scoped mode passes only the selected dimensions: `isFeatureEnabled('<flag-name>', { workspaceId, userId, orgId })`.

   - Workspace targeting uses `workspaceId`, organization targeting `orgId`; user and platform-admin targeting need `userId` (admin status is resolved internally, so pass `userId`, not a role).
   - A missing id skips its clause; with no `userId` the admin clause is `false` without a DB read.
   - Admin routes that already know the caller is an admin may pass `{ userId, isAdmin: true }` to skip the lookup.
   - A decision that must not be made on a guess uses `isFeatureKnownEnabled`, which returns `null` when the AppConfig document could not be read instead of answering from the fallback.
   - **Client/UI flags:** resolve server-side (server component, route, or loader) and pass the boolean down as a prop. There is no client AppConfig.

4. **(Prod) configure in AppConfig.** The infra `feature-flags` profile schema is permissive, so a new flag needs **no infra change**. Operators add the flag to the hosted `feature-flags` document with `enabled` for global rollout or only the selected `workspaceIds`/`orgIds`/`userIds`/`adminEnabled` clauses, then start a `sim-<env>-fast` deployment (the AppConfig runbook in the infra README, same flow as `access-control`).

5. **Test only new evaluation logic.** A flag reusing the existing clauses is already covered by `apps/sim/lib/core/config/feature-flags.test.ts`; add no per-flag case. When you change how flags evaluate (a new clause kind, a new fallback path), add a case there that passes the `test-audit` authoring gate.

6. **Clean up after rollout.** When the feature ships to everyone, delete the `FEATURE_FLAGS` entry, the `<FLAG_SECRET>` env entry, the AppConfig entry, and the call sites. Dead flags are the main failure mode of flag systems.

## Rules

- Read flags only through `isFeatureEnabled` / `isFeatureKnownEnabled` / `getFeatureFlags`, never a raw `fetch` or a new AppConfig client.
- The fallback is a single boolean secret; workspace/org/user/admin scoping is AppConfig-only.
- Add or propagate request context only when the user chose scoped rollout.
- The admin check is lazy and reads the DB replica, so an admin-gated flag costs at most one cheap read, only when `adminEnabled` is the deciding clause.
