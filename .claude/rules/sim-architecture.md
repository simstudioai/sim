---
description: Sim app boundaries — the use client server boundary, the app/worker runtime env split, and feature layout
paths:
  - "apps/sim/**"
---

# Sim App Architecture

The `'use client'` boundary and the app/worker env split below hold for all of `apps/sim`, the Platform included. Platform views, its data seam and its styling follow `apps/sim/app/(product)/AGENTS.md`.

Repository layout, package boundaries, the application operation boundary, naming, and utils placement are in the root `CLAUDE.md`. This file holds the app-internal boundaries.

## The `'use client'` server boundary

Server-evaluated code (RSC pages/layouts, `prefetch-*.ts` modules, route handlers, block definitions, triggers) can render an export of a `'use client'` module but never call it; the call throws at runtime and `next build` does not catch it. Keep anything a server module calls (key factories, fetchers, mappers, constants) in a non-`'use client'` module. Detail and the escape hatch: `.agents/skills/react-best-practices/references/react-query.md`. `bun run check:client-boundary` checks the direct imports of `prefetch*.ts`, API route handlers, triggers, and blocks; it does not follow transitive imports, and nothing checks pages and layouts.

## The app/worker runtime boundary

Server code runs in two runtimes with **different environments**. The app container loads the
full env from `SIM_ENV_SECRET_ID` (Secrets Manager). Trigger.dev workers — which execute
workflows, so every block handler and every tool call — get their env from the Trigger.dev
dashboard; `trigger.config.ts` additionally syncs `DB_APP_NAME`, `TRIGGER_DEV_ENABLED`, and the
`FUNCTION_EXECUTION_ENV` vars. The repo cannot see what the dashboard holds.

So before replacing a worker's HTTP call to our own API with an in-process call, ask what env
that work reads *on the app side*. Anything gated by a `require*Capability` helper is the sharp
case: those **throw** when the variable is absent (`requireOAuthClientCapability` →
`EnvCapabilityConfigurationError`), and the throw may be caught and reported as something
unrelated — an in-worker OAuth refresh missing a provider's client pair reports every expired
credential as `Failed to refresh access token`, while a still-valid token hides the bug until it
lapses. The required step before such a conversion is verifying the dashboard env holds every
variable the moved code reads (for OAuth refresh: the `OAUTH_CLIENT_CAPABILITIES` key pairs in
`packages/deployment-config/src/env-capabilities.ts`).

An in-process conversion is safe when the same work already runs in that runtime (the agent
block has always called `executeProviderRequest` in-process, so router and evaluator joining it
is proven; connector sync refreshing OAuth tokens in-worker is what proved credential-token
resolution could move in-process), or when the caller and the callee are both the app (a route
calling a lib module, an RSC prefetch reading the data layer). It is not safe on reasoning
alone — verify the env, then convert.

## Feature Organization

Product pages live in the `app/(product)/` route group: organization pages under
`o/[organizationId]/`, workspace pages under `workspace/[workspaceId]/`. A route keeps its
`page.tsx` thin and colocates each feature component with its CSS Module and private helpers:

```
<segment>/
├── _components/
│   └── <component>/
│       ├── <component>.tsx         # Entry
│       └── <component>.module.css  # Styles owned by this component
└── page.tsx                        # Next.js page entry
```

Parts shared by several routes go in the nearest common `_components/` (`app/(product)/_components/`
for the shell and both surfaces). Data and logic live in `apps/sim/app/(product)/_lib/data`; the full
contract is `apps/sim/app/(product)/AGENTS.md`. Legacy features outside the product keep their
`components/<feature>/` folders.
