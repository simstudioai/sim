---
description: Sim app boundaries — the use client server boundary, the app/worker runtime env split, and feature layout
paths:
  - "apps/sim/**"
---

# Sim App Architecture

## The `'use client'` server boundary

Server-evaluated code (pages, layouts, `prefetch.ts`, routes, blocks, triggers) can render an export of a `'use client'` module but never call it: the call throws at runtime and `next build` doesn't catch it. Keep anything a server module calls (key factories, fetchers, mappers, constants) in a non-`'use client'` module. `check:client-boundary` checks only direct imports from prefetch files, routes, triggers, and blocks; transitive imports and pages/layouts are unchecked, so check those yourself.

## The app/worker runtime boundary

Server code runs in two runtimes with different environments. The app container loads its env from the app's env-vars secret. Trigger.dev workers, which run every block handler and tool call, get theirs from the Trigger.dev environment: a deploy to an environment in `TRIGGER_ENV_SYNC_TARGETS` mirrors the app secret minus Trigger-owned keys (`packages/runtime-secrets/src/trigger-env.ts`: Redis, internal base URL, AWS keys, …); any other environment holds only what was set there plus the `FUNCTION_EXECUTION_ENV` list in `apps/sim/trigger.config.ts`. Sync only adds or updates, so a key removed from the secret lingers in Trigger.dev.

- Before replacing a worker's HTTP call to our own API with an in-process call, confirm the worker env has every var the moved code reads. `require*Capability` helpers throw when a var is absent, and the throw may be reported as something unrelated: an in-worker OAuth refresh missing a client pair (`OAUTH_CLIENT_CAPABILITIES` in `packages/deployment-config/src/env-capabilities.ts`) reports every expired credential as `Failed to refresh access token`, and a still-valid token hides the bug until it lapses. Trigger-owned keys differ by design, so code depending on them must work with the worker's value.
- An in-process conversion is safe when the same work already runs in that runtime (the agent block calls `executeProviderRequest` in-process; connector sync refreshes OAuth in-worker) or when caller and callee are both the app. Never on reasoning alone: verify the env, then convert.

## Feature layout

Features live in `app/workspace/[workspaceId]/<feature>/`: `components/`, `hooks/`, `utils/` (2+ consumers), `<feature>.tsx`, and `page.tsx`.
