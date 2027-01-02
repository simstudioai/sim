---
description: Sim app boundaries — the use client server boundary, the app/worker runtime env split, and feature layout
paths:
  - "apps/sim/**"
---

# Sim App Architecture

Repository layout, package boundaries, the application operation boundary, naming, and utils placement are in the root `CLAUDE.md`. This file holds the app-internal boundaries.

## The `'use client'` server boundary

Server-evaluated code (RSC pages/layouts, `prefetch.ts`, route handlers, block definitions, triggers) can render an export of a `'use client'` module but never call it; the call throws at runtime and `next build` does not catch it. Keep anything a server module calls (key factories, fetchers, mappers, constants) in a non-`'use client'` module. Detail and the escape hatch: `.claude/rules/sim-queries.md`. `bun run check:client-boundary` checks the direct imports of `prefetch*.ts`, API route handlers, triggers, and blocks; it does not follow transitive imports, and nothing checks pages and layouts.

## The app/worker runtime boundary

Server code runs in two runtimes with **different environments**. The app container loads the full env from `SIM_ENV_SECRET_ID` (Secrets Manager). Trigger.dev workers, which execute workflows (every block handler and tool call), get their env from the Trigger.dev environment. At deploy, `trigger.config.ts` adds or updates the app's env-vars secret in each environment listed in `TRIGGER_ENV_SYNC_TARGETS` (a key removed from the secret stays in Trigger.dev until deleted by hand), minus the worker-owned keys and prefixes (`TRIGGER_OWNED_KEYS` and `TRIGGER_OWNED_PREFIXES` in `packages/runtime-secrets/src/trigger-env.ts`, such as `REDIS_URL` and `INTERNAL_API_BASE_URL`), plus `TRIGGER_CONSTANT_VARS` (`DB_APP_NAME`, `SIM_DB_ROLE`); any other environment gets only those constants and the function execution vars, and the rest is set in the dashboard, which the repo cannot see.

Before replacing a worker's HTTP call to our own API with an in-process call, verify the worker env holds every variable the moved code reads on the app side (a key the deploy does not sync, as above, lives only in the dashboard). `require*Capability` helpers **throw** when a variable is absent (`requireOAuthClientCapability` → `EnvCapabilityConfigurationError`), and the throw may surface as something unrelated: an in-worker OAuth refresh missing a provider's client pair reports every expired credential as `Failed to refresh access token`, and a still-valid token hides it until it lapses. For OAuth refresh, check the `OAUTH_CLIENT_CAPABILITIES` key pairs in `packages/deployment-config/src/env-capabilities.ts`.

A conversion needs no env check when the same work already runs in that runtime (the agent block calls `executeProviderRequest` in-process; connector sync refreshes OAuth tokens in-worker), or when caller and callee are both the app (a route calling a lib module, an RSC prefetch reading the data layer).

## Feature Organization

Features live under `app/workspace/[workspaceId]/`:

```
feature/
├── components/          # Feature components
├── hooks/               # Feature-scoped hooks
├── utils/               # Feature-scoped utilities (2+ consumers)
├── feature.tsx          # Main component
└── page.tsx             # Next.js page entry
```

### Route boundaries

A route that renders under `workspace/[workspaceId]/` or `o/[organizationId]/` has its own `error.tsx` (or one in an ancestor below that root): `ErrorState` from `@/app/workspace/[workspaceId]/components/error`, titled `Couldn't load <lowercase noun>`. Only the root says `Something went wrong`. A record route's error (`files/[fileId]`) passes `ErrorState` a `backHref` to its list, which renders the Back link. A `loading.tsx` never returns `null` (a slow load would paint a blank page), and a loader's `searchPlaceholder`/`placeholder` is a constant imported from the page's module. A loader that paints a Back (`backHref`, or a Back `ChipLink`) has its own `error.tsx` whose `ErrorState` takes a `backHref`, so a failure keeps the way back the loader showed. `check:route-boundaries` enforces these; the routes that catch their own errors (the workflow editor) are listed in its script with the reason.

## Enterprise features (`ee/`)

Code under `apps/sim/ee/` is under the Sim Enterprise License (`apps/sim/ee/LICENSE`), not Apache 2.0. A feature folder groups its code by role (`api/`, `application/`, `components/`, `hooks/`, `internal/` for in-process tool surfaces, `lib/`), as `ee/workspace-forking` does. Next.js `page.tsx`, `layout.tsx`, and `route.ts` files stay under `app/` where routing needs them and import from `@/ee/...`.

Code a free feature runs stays Apache. New code follows this boundary: `ee/` may import core freely; core imports `@/ee/...` only from a surface the enterprise feature gates (its route, page, tool, contract, or a call made only when the organization has the feature). A helper both sides use lives in core, next to the domain it serves, and `ee/` imports it from there.

A module free users also load never imports `ee/` statically, even to render or call it conditionally: importing runs that code. It reaches the feature through code in core, or loads the `ee/` part with `import()` or `next/dynamic` behind the gate, as the settings sections, the outbox handlers, the Slack webhook dispatch, SCIM's loads in `lib/people`, and the Mothership settings tool's enterprise sections do. A module only an enterprise feature reaches (its route, page, task, or tool) may import `ee/` statically.

`check:ee-imports` lists every file outside `ee/` that imports it in `scripts/check-ee-imports.baseline.json`, and fails any import the list does not cover. Moving shared code out of `ee/` shrinks the list; a new gated surface is added with `bun run scripts/check-ee-imports.ts --update`, so its review happens in the PR diff.

Sim Search lives in `apps/sim/ee/sim-search` and Slack search in `apps/sim/ee/slack-search`: organization Search, its Assistant, Search MCP, experts, and approvals. Put new organization-only Search code there, not in `lib/` or `hooks/queries`: React Query hooks go in the feature's `hooks/`, and the in-process tool handler in `ee/sim-search/internal/` (audits scan both as they do `hooks/queries` and `lib/internal`). Core keeps what free features run: live search over a person's own connected accounts (`lib/knowledge/live`), the Slack app configuration, installation lookup, and revocation that the credential-group registry and the shared Slack webhook run for every app (`lib/slack-search`), connectors and the helpers they share with Search (`lib/knowledge/connectors`), ordinary knowledge-base search (`lib/knowledge/search`), the organization tool catalog the block and executor read (`lib/internal/organization-search/catalog.ts`), and route contracts (`lib/api/contracts`, Search's included).
