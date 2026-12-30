# Sim Development Guidelines

This file (also `AGENTS.md`) holds the repo-wide rules: Global Standards, Architecture (incl. the Application Operation Boundary), Code Conventions, API Contracts and Routes, Testing, Integrations, How your work is checked (the local gate to run before calling a change done), Before opening a PR, and Tickets. Area detail lives in `.claude/rules/*.md`, indexed in `apps/sim/AGENTS.md`: Claude loads each one by path, and any other agent reads the file a section points to before editing in that area. Skills live in `.agents/skills/`.

Most rules here are enforced by a `check:*` audit or `bun lint`. When one fails, its message and its script's header say what the rule protects and how to fix it: fix the code, never the check, and never add an annotation (`// boundary-raw-fetch:`, `// double-cast-allowed:`, …) to silence a fixable finding. Guidance itself is checked: `check:guidance-refs` fails a path, script, skill, import or cited section (`sim-styling.md "Never"`, `"Tailwind" 3`) that does not exist.

## Global Standards

- **Package manager**: `bun` and `bunx`, never `npm` and `npx`.
- **Logging**: `createLogger` from `@sim/logger`, never `console.log`. Messages are static text and ids go in metadata (`logger.info('Sync started', { documentId })`); inside `withRouteHandler` every line already carries the request ID. `check:source-conventions` fails a request-id tag (`log-message-tag`) and ratchets any other interpolated message (`log-message-static`).
- **Comments**: name things so the code explains itself. TSDoc on exported APIs and non-obvious modules; an inline `//` only for a terse, non-obvious *why* or a script-enforced `// <tag>: <reason>` annotation. History goes in the commit message. No `====` separators, commented-out code, or `biome-ignore` directives (waive a `bun lint` rule with `// eslint-disable-next-line <rule> -- <reason>`) (`check:comment-hygiene`).
- **Common utilities**: use the `@sim/utils/<module>` helpers (`id`, `random`, `errors`, `object`, `coerce`, `string`, `helpers`, `retry`) over inline versions. IDs are `generateId()` (default) or `generateShortId()` from `@sim/utils/id`, never `randomUUID`, `nanoid`, or `uuid`: the helpers also work in non-secure (HTTP) browsers. `check:utils` bans the inline forms and names the replacement. It cannot catch these, so reach for them yourself: `toArray` and `toStringOrNull`/`toNumberOrNull`/`toBooleanOrNull` for untyped payloads, `compareStrings` (never `localeCompare`) for hashes and cross-process ordering, and `backoffWithJitter`/`parseRetryAfter` for retries. Where the source is already typed, keep an inline `Array.isArray` check (it narrows; `toArray` asserts), and keep a local helper that deliberately differs (returns `undefined` instead of `null`, or a stricter `Number.isFinite` check).
- **Deployment flags in the browser**: client code reads `hosted`, `billingEnabled`, `chatEnabled`, and enterprise flags through `useDeploymentShape()` / `getDeploymentShape()` from `@/lib/core/config/deployment-shape`, never `env-flags` (its values freeze wrong on 404 and error shells). Server code keeps `env-flags` (`check:client-boundary`).
- **Type-checking**: `bun run type-check` at the root checks every workspace with `bun check` (inside a workspace it checks just that one). `apps/sim` excludes `*.test.ts(x)` from it; CI's `check:test-types` ratchets their errors per file instead. Keep the unused `@typescript/native` root devDependency: it makes the bare `tsc` that still emits declarations the native compiler, at the TypeScript minor `bun check` embeds (`check:native-typecheck`).

## Architecture

- **Layout**: `apps/sim` is the Next.js app (UI, API routes, executor; use cases live in `lib/<domain>/application`), `apps/realtime` the collaborative Socket.IO server, `apps/desktop` an Electron shell around the hosted web app, `apps/docs` the docs site, and `apps/pii` a Python service outside the JS/turbo build. Shared code is in `packages/*` (`@sim/*`).
- **Desktop bridge compatibility**: an installed shell and the web build it loads can be a release apart. Removing a bridge method or preference keeps an inert optional stub for one release, whose TSDoc says it is inert and when it goes, so a web build older than the shell still finds what it calls without a guard (`onDefaultZoomChanged` and `terminalTheme` in `packages/desktop-bridge` are examples); `check:desktop-bridge` guards the other direction.
- **Package boundaries**: `apps/* → packages/*` only; packages never import from `apps/*`. `apps/realtime` (a Bun Socket.IO server) avoids Next.js, React, the block/tool registry, provider SDKs, and the executor, and calls `apps/sim` only over internal HTTP with `INTERNAL_API_SECRET` (`check:boundaries`, `check:realtime-prune`). Both apps share Better Auth sessions through `@sim/db` and the same `BETTER_AUTH_SECRET`.
- `'use client'` boundary, app/worker env split, and feature folder layout: `.claude/rules/sim-architecture.md`.

### Application Operation Boundary

- Every protected read, write, canonical resource lookup, or authorization-sensitive reference resolution enters through one authorized application use case with its minimum role, workspace-key policy, and allowed principal kinds. Internal APIs, v2 APIs, Copilot (via `createCopilotApplicationAdapter`), and trusted tools call the same use case for the same domain behavior.
- Surface adapters authenticate, build a `Principal`, apply rate policy, parse contracts, and present results. They never query protected data, decide authorization, run business transactions, or record semantic audit (`check:source-conventions` ratchets value imports of `@sim/db` under `app/api/`). Managers accept canonical IDs and scope, never credentials or principals. Application code stays surface-neutral (`check:boundaries`): no `next/server`, `app/api/**`, or runtime import of a route contract object, presenter, or Copilot handler (contract types, schemas, and constants are fine).
- A protected compound mutation is one top-level operation, never a sequence of independently committing mutations in an adapter.
- Never substitute a billing owner, uploader, creator, or API-key owner for the acting principal; fail fast when the identity model cannot express the caller.
- Use the `migrate-application-operation` skill for any new or migrated protected endpoint, tool command, or resource method.

## Code Conventions

- **Naming**: components PascalCase, hooks `use*`, files kebab-case, constants SCREAMING_SNAKE_CASE, interfaces with a suffix (`WorkflowListProps`), stores at `stores/<feature>/store.ts`. Inside `lib/`, `executor/`, `providers/`, `stores/`, `hooks/`, `serializer/`, and a package's `src/`, a file never starts with its folder's name (`logs/views.ts`, not `logs/log-views.ts`; `feature/feature.tsx` stays the component convention), and a file in `utils/` or `helpers/` never repeats that role (`date.ts`, not `date-utils.ts`) (`check:file-names`).
- **Imports**: absolute (`@/...`) only; a folder with 3+ exports gets an `index.ts` barrel, and nothing re-exports from a non-barrel file; `import type` for type-only imports (`.claude/rules/sim-imports.md`).
- **TypeScript**: no `any` (use precise types or `unknown` with guards), no non-null `!`, no export nothing imports (`check:explicit-any`, `check:unused-exports`). Unused bindings fail `bun lint` with no autofix: delete them and update callers, and write `catch {}` when the error is unused. `_` only for a parameter that must hold its position or a type parameter kept for API shape; `const { a, ...rest } = obj` is fine.
- **Utils**: check `lib/` and the `@sim/utils/<module>` helpers before writing a helper. Inline a helper with one consumer; create `utils.ts` (in `lib/` or `feature/utils/`) only when 2+ files share it.
- **Caching**: `lru-cache` with a `max` ceiling, never a hand-rolled TTL `Map`; cache the gate, never the credential (`.claude/rules/sim-caching.md`).
- **State ownership**: React Query owns server data (never `useState` + `fetch`); shareable view-state (tabs, filters, search, pagination, selected id) lives in the URL via `nuqs`; Zustand owns global client state; `useState` owns UI-only state. Hooks, queries, stores, URL state, components, lists and menus, and render performance each have a rule file in `.claude/rules/`.
- **UI**: Tailwind and the `@sim/emcn` chip family (`.claude/rules/sim-styling.md`); product copy `.claude/rules/sim-ui-copy.md`; marketing copy `.claude/rules/constitution.md`.

## API Contracts and Routes

- Request/response shapes for every route under `apps/sim/app/api/**` live in `apps/sim/lib/api/contracts/**` via `defineRouteContract`. Routes never import `zod`; clients never hand-write wire types.
- Handlers use the shared builders (`defineInternalJsonRoute`, `defineV2JsonRoute`, binary/stream variants), which already apply `withRouteHandler`; never double-wrap or export a bare handler.
- Same-origin JSON calls use `requestJson(contract, ...)` from `@/lib/api/client/request`. A raw `fetch` is only for streaming, binary, multipart, signed URLs, OAuth redirects, or external origins, and carries `// boundary-raw-fetch: <reason>`.
- `bun run check:api-validation:strict` must pass. Full rules: `.claude/rules/sim-api-contracts.md`.

## Testing

Most unit tests restate the code they test: they pass first time, break on every refactor, and catch nothing type-check, the build, the audits, or a real run would miss. Test for confidence, not coverage.

- Never write unit tests after the code: a test written to describe existing code restates it and proves nothing. When a change needs proof, prove it end to end against the real boundary (real Postgres/Redis `*.integration.ts`, the running app over HTTP (`apps/sim/scripts/test-*-e2e.ts`), or the packaged desktop app), ending in a report artifact written to a caller-supplied `<SUITE>_REPORT_PATH` (`apps/sim/scripts/test-scim-e2e.ts` is the reference).
- Testing in isolation: first list the failure modes (bad input, boundary, concurrency, partial failure, permission denial, resource cap), then write one test per mode that fails before the code exists. A regression test must fail on the pre-fix code: revert each guard of the fix and watch its test go red.
- Never test declarations, mock every collaborator and assert on the mocks, check rendered text or class names, or hand-roll a mock that `apps/sim/vitest.setup.ts` or `@sim/testing` provides (`check:test-patterns`).
- Every test names the specific bug it catches that type-check, the build, the audits and the integration suites would not. Snapshots (`check:test-patterns` bans them), "renders without crashing", "was it called" as the main assertion, tests of trivial code, and a second test of a path another test already covers name none: do not write them.

Use the `test-audit` skill whenever you write, change, or review tests; mechanics are in `.claude/rules/sim-testing.md`.

## Integrations

Build order **Tools** → **Block** → **Icon** → optional **Trigger**, from the service's API docs, using `/add-integration` (or `/add-tools`, `/add-block`, `/add-trigger`).

- **Tool IDs are `snake_case`** (`service_action`), registered in `tools/registry.ts`; blocks register alphabetically in `blocks/registry-maps.ts`.
- **Every tool declares `effect: 'read' | 'write'`**: `read` only when the call changes nothing outside Sim, `write` otherwise and whenever unsure (`ToolEffect` in `tools/types.ts`; `check:tool-effects`; rules in `/add-tools` → Declaring the effect).
- **Type coercions go in `tools.config.params`** (runs at execution), never `tools.config.tool` (runs at serialization, where `Number()` destroys `<Block.output>` references).
- **Requests made for a workspace use `outboundFetch`** (`@/lib/core/network/outbound-fetch.server`), never the global `fetch` or another imported `fetch`, so an organization with a dedicated egress gateway keeps its static IPs; `check:organization-egress` enforces this, and a request that rightly goes direct (Sim's own infrastructure, an operator-local server) takes `// egress-direct: <reason>`. AWS SDK clients signing with customer credentials take `organizationAwsRequestHandler()`: no audit catches a missing one, so reviewers check it.
- A surface listing integrations to a viewer reads `useIntegrationAccess`, never a raw catalog (`check:integration-access`).
- Table column types are registry entries in `apps/sim/lib/table/column-types/`; never add a per-type `case` elsewhere except the one documented import-path switch (`coerceValue` in `lib/table/import.ts`), which every new type extends (its exhaustive `switch` fails to compile until it does). Use `/add-column-type`.

## How your work is checked

Before declaring a change done, run the local gate from the repo root; CI fails on any of them:

```bash
bun run generate        # rewrites every committed generated artifact (docs, metadata, fixtures, …)
bun run lint            # bun lint --fix + format (CI runs lint:check)
bun run type-check      # every workspace
bun run check:audits    # every check:* audit (except migrations, sdk-names-frozen, test-types), generated-artifact checks included
bun run test            # script tests, then every workspace's Vitest suite
git fetch origin staging  # the block-registry check diffs against it
bun run apps/sim/scripts/check-block-registry.ts origin/staging
```

A generated artifact gets a `generate:<x>` / `check:<x>` pair in the root package.json; `bun run generate` and `check:audits` pick it up from there (`check:generators`), so never regenerate one from a test. The two exceptions are file snapshots a test owns: the workflow-code goldens (`.claude/rules/sim-workflow-code.md`) and `copilot-content-routes.json` (`.claude/rules/sim-content-delivery.md`), each refreshed with the test's `-u`.

Author a `packages/db` schema change or migration with the `db-migrate` skill and run `bun run check:migrations` (not in `check:audits`). Ratchet baselines (`scripts/*baseline.json`) only shrink: regenerate one with `--update` after removing violations. The one exception is `check:tool-registry-boundary`, whose module-count baseline is re-recorded with `--update-baseline` when growth is deliberate (see the `tool-registry-boundary` skill).

## Before opening a PR

Aim for a PR that comes back from review with little or nothing to fix: every review round costs a teammate's time and a paid bot run. This applies to draft PRs and to subagents (put it in their brief). Where a command below is Claude Code only, do the same by hand.

1. Finish the work, then run `/simplify`, and `/cleanup` if UI code changed.
2. Review the whole diff, reading every changed line and the code it affects, for correctness, edge cases, security, compatibility with existing users and data, these rules, and the checklist below. Fix what you find and review again: at least two rounds, until one finds nothing worth fixing. Make one round a fresh look by a subagent or new session given only the diff, the goal and the checklist. For an integration, run `/validate-integration` and the matching trigger, connector or selector skill in each round.
3. Open the PR with `/ship`, then run `/babysit` until review is clean. Review each round of fixes yourself before its one push.

These are the findings review keeps sending back, most frequent first. Check the diff against each:

- **Read under the write's lock.** Whatever a write depends on (permission, limit, existence, the "before" value an audit records) is read inside the same transaction or row lock, and locks are taken in the order sibling code takes them.
- **Every sibling path.** A new guard, limit, flag, stamp or audit reaches every path to the same effect (single and batch, GET and POST, queued jobs and workers, other routes), and a mutation invalidates every query it changes: grep the callers.
- **Fail closed and keep failures visible.** An error, null or missing row never becomes success, an empty list, "no limit" or "unrestricted"; a rethrow keeps the status and `cause`; an error state renders differently from an empty one.
- **Caps never hide rows.** Filter before the limit, report truncation (`hasMore`) truthfully, and bound every list read.
- **Clean up on every exit.** Timers, listeners, observers, in-flight requests and reservations are released on early return, failure, unmount, sign-out and state change, and a late result cannot overwrite newer state.
- **Prose matches the code.** For every claim in a comment, description, doc or skill the diff touches or makes stale, read the code that implements it.
- **Tests can fail.** Each assertion fails when its regression returns (never a bare `toThrow()`, `toBeTruthy()` on a result, or `not.toBe(403)` alone), and fixtures and integration tests that encode a changed default, column or shape are updated: integration tests run only in the merge queue.
- **Checks check something.** A new audit or gate fails when it found nothing to check, and has a fixture for every form it claims to catch.

## Tickets

For Sim team members, when the Linear MCP is connected to Sim's workspace (team `SIM`). Everyone else: skip this section and use GitHub issues.

- Before creating, picking up or updating a ticket, read the Linear document "How we use tickets" and follow it.
- Claim a ticket before starting it, and put `Fixes SIM-123` in the PR description.
- This repo is public: only the ticket ID goes in branches, commits, PRs, and code, never ticket text, customer names, or internal links.
