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

Features live under `app/workspace/[workspaceId]/`:

```
feature/
├── components/          # Feature components
├── hooks/               # Feature-scoped hooks
├── utils/               # Feature-scoped utilities (2+ consumers)
├── feature.tsx          # Main component
└── page.tsx             # Next.js page entry
```

## Enterprise features (`ee/`)

Code under `apps/sim/ee/` is under the Sim Enterprise License (`apps/sim/ee/LICENSE`), not Apache 2.0. A feature folder groups its code by role (`api/`, `application/`, `components/`, `hooks/`, `internal/` for in-process tool surfaces, `lib/`), as `ee/workspace-forking` does. Next.js `page.tsx`, `layout.tsx`, and `route.ts` files stay under `app/` where routing needs them and import from `@/ee/...`.

Code a free feature runs stays Apache. New code follows this boundary: `ee/` may import core freely; core imports `@/ee/...` only from a surface the enterprise feature gates (its route, page, tool, contract, or a call made only when the organization has the feature). A helper both sides use lives in core, next to the domain it serves, and `ee/` imports it from there.

Core code that predates this boundary still imports `ee/` on free paths, mainly these. Don't extend them; move the shared part to core when you touch one:
- `ee/access-control/components/access-control`: the organization and workspace settings pages load it with `dynamic()` only when the Access Control section is opened
- `ee/access-requests`: filing and approval hooks in workspaces, invitations, access grants, permission groups, billing, integrations, settings, the outbox, and the access boundary on workspace pages
- `ee/scim`: directory-managed membership in organizations, workspaces, invitations, billing, people sync, the outbox, and the SCIM route builder
- `ee/workspace-forking`: fork receipts and events in workspaces, workflows, and the outbox, chat forking's reference rewrite, and settings access
- `ee/sso/constants` in `lib/auth/auth.ts`
- `ee/slack-search/lib/{app-configuration,shared-app,shared-app-env}`: loaded with the credential-group registry (`lib/credential-groups`), which live search's managed accounts reach, and on demand by `lib/oauth/credential-service.ts` for a bot on a configured Slack app

Sim Search lives in `apps/sim/ee/sim-search` and Slack search in `apps/sim/ee/slack-search`: organization Search, its Assistant, Search MCP, experts, and approvals. Put new organization-only Search code there, not in `lib/` or `hooks/queries`: React Query hooks go in the feature's `hooks/`, and the in-process tool handler in `ee/sim-search/internal/` (audits scan both as they do `hooks/queries` and `lib/internal`). Core keeps what free features run: live search over a person's own connected accounts (`lib/knowledge/live`), connectors and the helpers they share with Search (`lib/knowledge/connectors`), ordinary knowledge-base search (`lib/knowledge/search`), the organization tool catalog the block and executor read (`lib/internal/organization-search/catalog.ts`), and route contracts (`lib/api/contracts`, Search's included).
