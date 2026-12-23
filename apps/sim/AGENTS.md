# Sim App Scope

Applies to `apps/sim/**` on top of the root [AGENTS.md](/AGENTS.md), which holds the repo-wide rules. Before editing in an area, read its rule file under `.claude/rules/`:

- API routes, contracts, route builders, boundary annotations, `requestJson`: `sim-api-contracts.md`
- React Query hooks and server prefetch: `sim-queries.md`
- `'use client'` server boundary, app/worker runtime env, feature folder layout: `sim-architecture.md`
- Components, hooks, stores, imports, render performance: `sim-components.md`, `sim-hooks.md`, `sim-stores.md`, `sim-imports.md`, `sim-react-performance.md`
- Any UI (the one sanctioned form per need, tokens, states), the emcn catalogue, UI copy, settings pages: `sim-styling.md`, `emcn-components.md`, `sim-ui-copy.md`, `sim-settings-pages.md`
- URL state, list and menu order, caching: `sim-url-state.md`, `sim-list-ordering.md`, `sim-caching.md`
- Tools, blocks, triggers: `sim-integrations.md`; isolated-vm sandbox worker: `sim-sandbox.md`
- Anything that returns stored file, run-file, knowledge or table content to Chat: `sim-content-delivery.md`
- Workflows and workspaces as code (workflow and workspace source, the workflow SDK, Download as code): `sim-workflow-code.md`
- Tests: `sim-testing.md` and the `test-audit` skill
- Product language for docs, metadata and emails: `constitution.md`
- The public website is `simstudioai/site`; the platform keeps `/` (it serves the website's homepage to anonymous Sim Cloud visitors, `app/route.ts`), and on Sim Cloud a path no page matched gets the website's 404 page (`app/website-not-found/route.ts`)

For a common task, start from its skill (`.agents/skills/<name>/SKILL.md`):

- New or migrated API route, tool command, or protected operation: `migrate-application-operation`, then `sim-api-contracts.md`; a `/api/v2` route also follows `v2-api-conventions`
- Schema change or migration: `db-migrate`
- Integration (tools, block, trigger): `add-integration`; a knowledge connector: `add-connector`
- Feature flag: `add-feature-flag`; settings page: `add-settings-page`; table column type: `add-column-type`; model: `add-model`

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
