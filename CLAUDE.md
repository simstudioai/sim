# Sim Development Guidelines

This file (also `AGENTS.md`) holds only what the checks cannot catch. Everything mechanical is enforced by biome, `tsc`, or a `check:*` audit: when one fails, its message and its script's header say what the rule protects and how to fix it. Fix the code, never the check, and never add an annotation (`// boundary-raw-fetch:`, `// double-cast-allowed:`, …) to silence a fixable finding. Area guidance lives in `.claude/rules/*.md` (indexed in `apps/sim/AGENTS.md`; Claude loads each by path) and in nested `AGENTS.md` files. Skills live in `.agents/skills/`.

## Working here

- `bun`/`bunx`, never `npm`/`npx`.
- Log messages are static text; ids and values go in metadata (`logger.info('Sync started', { documentId })`).
- Name things so the code explains itself. TSDoc on exported APIs and non-obvious modules; an inline `//` only for a terse, non-obvious *why*. History goes in the commit message.
- Before writing a helper, look in `lib/` and `@sim/utils/<module>`. The audits can't see these, so reach for them yourself: `toArray` and `toStringOrNull`/`toNumberOrNull`/`toBooleanOrNull` for untyped payloads, `compareStrings` (never `localeCompare`) for hashes and cross-process ordering, `backoffWithJitter`/`parseRetryAfter` for retries. Keep an inline `Array.isArray` where the source is typed (it narrows), and a local helper that deliberately differs. Inline a helper with one consumer; a shared `utils.ts` needs 2+ consumers.
- `_` prefixes only a parameter that must hold its position or a type parameter kept for API shape.
- Cache the gate, never the credential (`.claude/rules/sim-caching.md`).
- State ownership: React Query owns server data (never `useState` + `fetch`), shareable view state (tabs, filters, search, pagination, selected id) lives in the URL via `nuqs`, Zustand owns global client state, `useState` owns UI-only state.
- Clients never hand-write wire types: request/response shapes live in `apps/sim/lib/api/contracts/**` (`.claude/rules/sim-api-contracts.md`).

## Application operation boundary

- Every protected read, write, canonical resource lookup, or authorization-sensitive reference resolution enters through one authorized application use case, with its minimum role, workspace-key policy and allowed principal kinds. Internal APIs, v2 APIs, Copilot (`createCopilotApplicationAdapter`) and trusted tools all call the same use case for the same behavior.
- Surface adapters authenticate, build a `Principal`, apply rate policy, parse contracts and present results. They never decide authorization, run business transactions, or record semantic audit. Managers take canonical IDs and scope, never credentials or principals.
- A protected compound mutation is one top-level operation, never a sequence of independently committing mutations in an adapter.
- Never substitute a billing owner, uploader, creator, or API-key owner for the acting principal; fail fast when the identity model cannot express the caller.
- New or migrated protected endpoint, tool command, or resource method: use the `migrate-application-operation` skill.

## Testing

Most unit tests restate the code they test: they pass first time, break on every refactor, and catch nothing type-check, the build, the audits, or a real run would miss. Test for confidence, not coverage.

- Don't write unit tests after the code to describe it. When a change needs proof, prove it end to end against the real boundary (real Postgres/Redis `*.integration.ts`, the running app over HTTP via `apps/sim/scripts/test-*-e2e.ts`, or the packaged desktop app), writing a report to a caller-supplied `<SUITE>_REPORT_PATH` (`apps/sim/scripts/test-scim-e2e.ts` is the reference).
- Testing in isolation: list the failure modes first (bad input, boundary, concurrency, partial failure, permission denial, resource cap), then one test per mode that fails before the code exists. A regression test must fail on the pre-fix code: revert each guard and watch its test go red.
- Don't test declarations, assert only on mocks of every collaborator, or check rendered text or class names. Use the `test-audit` skill whenever you write, change, or review tests.

## Integrations

- Build order Tools → Block → Icon → optional Trigger, from the service's API docs, with `/add-integration`.
- A tool's `effect` is `read` only when the call changes nothing outside Sim; `write` otherwise, and whenever unsure.
- AWS SDK clients signing with customer credentials take `organizationAwsRequestHandler()` so a dedicated egress gateway keeps its static IPs. No audit catches a missing one.

## Before calling a change done

Run the gate from the repo root; CI fails on any of these:

```bash
bun run generate        # rewrites every committed generated artifact
bun run lint            # biome format + lint, autofixes (CI runs lint:check)
bun run type-check      # every workspace
bun run check:audits    # every check:* audit
bun run test            # script tests, then every workspace's Vitest suite
git fetch origin staging && bun run apps/sim/scripts/check-block-registry.ts origin/staging
```

Never regenerate an artifact from a test. A `packages/db` schema change or migration goes through the `db-migrate` skill and `bun run check:migrations` (not in `check:audits`).
