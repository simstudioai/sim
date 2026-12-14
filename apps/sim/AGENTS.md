# Sim App Scope

Every frontend file follows [the frontend contract](app/(product)/AGENTS.md): the Platform routes, the EMCN packages, the desktop renderer and legacy screens. Build or review UI with `$implement-platform`, and write React with `$react-best-practices`.

Applies to `apps/sim/**` on top of the root [AGENTS.md](/AGENTS.md), which holds the repo-wide rules. Before editing in an area, read its rule file under `.claude/rules/`:

- API routes, contracts, route builders, boundary annotations, `requestJson`: `sim-api-contracts.md`
- `'use client'` server boundary, app/worker runtime env, feature folder layout: `sim-architecture.md`
- Imports: `sim-imports.md`
- Every frontend file (UI, styling, copy, settings pages, EMCN): `frontend.md`, which loads the frontend contract
- Caching: `sim-caching.md`
- Tools, blocks, triggers: `sim-integrations.md`; isolated-vm sandbox worker: `sim-sandbox.md`
- Anything that returns stored file, run-file, knowledge or table content to Chat: `sim-content-delivery.md`
- Workflows and workspaces as code (workflow and workspace source, the workflow SDK, the Code tab): `sim-workflow-code.md`
- Tests: `sim-testing.md` and the `test-audit` skill
- Product language for docs, metadata and emails: `constitution.md`. The public website is `simstudioai/site`; the platform keeps `/` (it serves the website's homepage to anonymous Sim Cloud visitors, `app/route.ts`), and on Sim Cloud a path no page matched gets the website's 404 page (`app/website-not-found/route.ts`)

For a common task, start from its skill (`.agents/skills/<name>/SKILL.md`):

- New or migrated API route, tool command, or protected operation: `migrate-application-operation`, then `sim-api-contracts.md`; a `/api/v2` route also follows `v2-api-conventions`
- Schema change or migration: `db-migrate`
- Integration (tools, block, trigger): `add-integration`; a knowledge connector: `add-connector`
- Feature flag: `add-feature-flag`; a page, component or settings page: `implement-platform`; React hooks, queries, stores and URL state: `react-best-practices`; table column type: `add-column-type`; model: `add-model`

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
