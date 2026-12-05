---
name: validate-integration
description: Validate an existing Sim integration (tools, block, registry, and resolved-secret/model-input boundaries) against the service's API docs and Sim execution conventions
argument-hint: <service-name> [api-docs-url]
---

# Validate Integration

The rules live in the authoring guidance; this skill is the audit procedure. Measure against `apps/sim/tools/AGENTS.md`, `apps/sim/blocks/AGENTS.md`, `/add-tools` (effect, resolved secrets), `/add-block` (credentials, BlockMeta), and `/add-integration` (auth, deployment availability, docs intro, versioning).

## 1. Read everything

Every file in `apps/sim/tools/{service}/`, the block `apps/sim/blocks/blocks/{service}.ts`, its registry entries, its icon, the OAuth service in `apps/sim/lib/oauth/oauth.ts`, and, for OAuth or service-account integrations, `packages/deployment-config/src/env-capabilities.ts` `packages/deployment-config/src/service-account-metadata.ts`, `apps/sim/lib/oauth/utils.ts` (scopes), `apps/sim/lib/auth/connectors/providers.ts`, `apps/sim/lib/core/config/env.ts`, and `packages/sim-setup/src/capability-config.ts`. If anything uses a `selectorKey`, also run the `validate-selector` skill; if the service has triggers, run `validate-trigger`.

## 2. Pull the API docs

The official docs are the source of truth for URLs, methods, auth headers, params (required, types, allowed values), response fields, pagination names, and error formats. A claim the docs don't settle is reported as unverified, never guessed.

## 3. Tools

For each tool, compare against the docs:

- URL, path params, method, auth header format, `Content-Type`, and body: required fields always sent, optional ones only when provided.
- Response traversal (`data.data` vs `data.results`), every mapped field, error checks before data access with specific messages.
- Param requiredness and types; `visibility` (`hidden` only for injected tokens, `user-only` for keys and account ids, `user-or-llm` otherwise); descriptions.
- `effect` by `/add-tools` → Declaring the effect.
- Request fields that reach a model or a Sim-durable sink, by `/add-tools` → Resolved Secrets and Provenance Boundaries.
- Pagination: param and response names match the docs, endpoints with different names get separate subblocks, the next-page token is an output.
- Anything that lists, downloads, uploads, batches, or reads bodies: apply the `memory-load-check` skill, and check every file-producing path, including attachment fetches inside `transformResponse` and old and new block versions, not only download-named tools.

## 4. Block

- Each operation maps to the right tool, every required param has a subblock under exactly the operations that use it, subblock types match param types, and `dependsOn` covers cascades.
- `tools.config.params` converts strings to numbers and booleans, turns empty optional dropdowns into `undefined`, and renames only optional or `user-or-llm` params.
- Outputs cover the key fields of all tools, with specific descriptions (never "Response data") and `properties` on known `json` shapes.
- Credentials, BlockMeta, placeholders, modes, `wandConfig`, and canvas sentences per `/add-block` and `apps/sim/blocks/AGENTS.md`.
- Scopes: none hardcoded, none beyond what the tools need, each with a `SCOPE_DESCRIPTIONS` entry.
- Deployment availability per `/add-integration` §6; a missing capability is critical, since runtime availability deliberately throws rather than exposing an unusable integration.

## 5. Report and fix

Report findings as **Critical** (wrong runtime behaviour: endpoint, method, required params, response mapping, tool id mismatches, coercion in `tools.config.tool`, missing capability, or a broken auth, provenance, or selector security boundary), **Warning** (conventions and usability: visibility, `?? null`, missing `optional`, opaque json, advanced mode, `wandConfig`, hardcoded scopes, condition gaps), and **Suggestion** (descriptions, naming, polish). Fix every critical and warning, and suggestions where cheap.

Then run the root gate, `bun run apps/sim/scripts/check-block-registry.ts origin/staging`, and for OAuth or service-account changes `bun run --cwd apps/sim test lib/integrations/availability.server.test.ts`. Review the regenerated diff (`/add-integration` §7), confirm the docs intro still matches what the block ships, and report any response shape that remains unverified.
