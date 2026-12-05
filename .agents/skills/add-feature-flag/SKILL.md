---
name: add-feature-flag
description: Add a runtime feature flag (AppConfig-backed on prod, secret fallback off-prod), global by default or optionally gated by workspace id, org id, user id, or platform admin
argument-hint: <flag-name>
---

# Add Feature Flag

A runtime flag (`apps/sim/lib/core/config/feature-flags.ts`, read through `isFeatureEnabled`) changes on prod with no redeploy via the hosted AWS AppConfig `feature-flags` document; off-AppConfig (self-hosted, local) it is a single boolean fallback secret. A fixed per-deployment toggle or capability detection (`isHosted`, `isBillingEnabled`) belongs in `env-flags.ts` instead.

Gating (`enabled`, `workspaceIds`, `orgIds`, `userIds`, `adminEnabled`) exists **only** in the AppConfig document, so no environment can grant access from a code literal.

## Steps

1. **Confirm the granularity first.** If the user hasn't said, ask: "Should `<flag-name>` be a global on/off flag (recommended), or does it need targeting by workspace, organization, user, and/or platform admin?" Don't infer scoped gating because the call site happens to have an id. If they choose scoped without naming dimensions, ask which; wire only those.
2. **Define it**: one `FEATURE_FLAGS` entry (kebab-case key, `description`, `fallback`): a secret name added to `env.ts` and the deployment's secret store, or `null` for an AppConfig-only flag that stays off everywhere else.
3. **Gate the call site.** Global: `isFeatureEnabled('<flag-name>')` with no context; don't fetch or thread user/org context for a global flag. Scoped: pass only the chosen ids (`workspaceId`, `orgId`, `userId`; admin targeting needs `userId`, and an admin route may pass `isAdmin: true` to skip the replica lookup). Client flags are resolved server-side and passed down as props: there is no client AppConfig.
4. **Prod**: no infra change (the profile schema is permissive). Operators add the rule to the hosted document and start a `sim-<env>-fast` deployment (infra README AppConfig runbook).
5. **Tests**: none for a flag that reuses existing clauses; only for new evaluation logic, in `feature-flags.test.ts`.
6. **After rollout**, delete the entry, the secret, the AppConfig rule and the call sites. Dead flags are the main failure mode of flag systems.
