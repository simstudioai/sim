---
name: validate-model
description: Validate a model entry (or every model in a provider) in apps/sim/providers/models.ts against the provider's live API docs (no hallucination — reports what cannot be verified)
argument-hint: <provider> [model-id]
---

# Validate Model

Audit entries in `apps/sim/providers/models.ts` against the provider's live docs. With no `model-id`, validate every model of the provider. The `add-model` skill owns the rules (live-fetch, two-source pricing, cite every URL), the source URL table, which provider code reads which capability flag, and the field conventions: read it first.

## Procedure

1. Read each target entry: `id`, `pricing`, `capabilities`, `contextWindow`, `releaseDate`, `recommended`, `speedOptimized`, `sunset`.
2. Live-fetch the provider's models, pricing and reasoning pages (add-model Step 1) plus one secondary pricing source. A failed fetch (404, timeout, paywall) marks its fields UNVERIFIED with the URL attempted; never confirm from memory.
3. Grep `apps/sim/providers/<provider>/` for each flag the entry sets. A flag the code does not read is a dead-flag warning.
4. Per model, check:
   - `id` matches the API identifier exactly (reseller prefix included); `releaseDate`; `sunset.status` reflects any announced retirement (`deprecated` once calls fail, `legacy` once superseded).
   - `input` / `output` / `cachedInput` (or `cachedInput` correctly omitted); `pricing.updatedAt` older than 60 days is a suggestion to refresh.
   - `contextWindow` and `maxOutputTokens`.
   - Every capability is both documented as supported **and** read by the provider code. `reasoningEffort` must be omitted on a model whose API rejects it (grok-4.3), but kept on always-reasoning models that accept it (OpenAI o-series): verify per model. `thinking.streamed` per add-model.
   - At most one or two `recommended`; `speedOptimized` only on the smallest tier.
   - A model under a provider `getHostedModels()` expands is billed with Sim's key: confirm that is intended (a BYOK-only model there is a billing bug), and note that hosted runs need the deployment's `{PREFIX}_COUNT` / `{PREFIX}_1..N` key pool set; a validation pass can't see that.

## Report

Per model: field | repo | docs | URL | status (✓ / ✗ / ⚠️ single-source / ❓ unverified), then findings by severity and a one-line count (`N models · X critical · Y warnings · Z suggestions · W unverified`).

- **critical**: misleads about cost or breaks calls (wrong price, id, context window, a capability the API rejects).
- **warning**: dead flag, internal inconsistency, unintended hosting, missing `sunset` after retirement.
- **suggestion**: stale `updatedAt`, field order, a missing `speedOptimized`.
- **unverified**: no authoritative source found. Never mark the validation passed; say which URLs you tried and what third-party sources report, and ask.

## Fixing

Offer to fix critical and warning items. Print the diff and get confirmation before editing; edit in one pass, run `bun run lint` (and `bun run generate` if a `thinking`/`reasoningEffort` entry changed), then re-check only the failed rows.
