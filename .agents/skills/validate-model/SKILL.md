---
name: validate-model
description: Validate a model entry (or every model in a provider) in apps/sim/providers/models.ts against the provider's live API docs (no hallucination — reports what cannot be verified)
argument-hint: <provider> [model-id]
---

# Validate Model Skill

Audit model entries in `apps/sim/providers/models.ts` against the provider's official live docs.
Hallucinated pricing and capabilities are the top failure mode in this file, so every value is
re-derived from a live fetch in this session. With no `model-id`, validate every model of the provider.

## Hard rules

1. **Live-fetch or report unverified.** Each field is backed by a WebFetch in this session. A field
   with no reachable authoritative URL is ❓ UNVERIFIED, never confirmed from memory, and the
   validation does not pass while any remain.
2. **Cite every fact.** Every value in the report shows its source URL.
3. **Two-source rule for pricing.** Cross-check input/output/cached against at least one secondary
   source (OpenRouter, Artificial Analysis, CloudPrice). If they disagree, the provider's docs win;
   flag the disagreement.
4. **Inspect provider code before flagging capability mismatches.** A flag the provider's code under
   `apps/sim/providers/{provider}/` does not consume is a dead flag: a warning, not a critical.
5. **Never auto-fix without printing the diff** and getting the user's confirmation.

## Step 1: Read entries from `models.ts`

Capture per model: `id`, full `pricing`, full `capabilities`, `contextWindow`, `releaseDate`,
`recommended`, `speedOptimized`, `sunset`.

An entry with `mirrorOf` inherits from that model: audit the resolved values in
`PROVIDER_DEFINITIONS`, not the missing fields (`add-model` → Reseller providers).

## Step 2: Live-fetch authoritative sources

Fetch the models index, pricing, and reasoning/parameter pages for the provider from the URL table
in `add-model` → Step 1, plus at least one secondary source for pricing. If a fetch fails (404,
timeout, paywall), record the URL attempted and mark dependent fields ❓ UNVERIFIED.

## Step 3: Build the consumption map

Use the Consumption Matrix in `add-model` → Step 2 and run its re-grep commands for the target
provider. A flag set in `models.ts` that the provider's code does not read is **warning: dead flag**.

## Step 4: Run the checklist

Per model, every row gets a status: ✓ matches docs, ✗ disagrees, ⚠️ single-source, ❓ UNVERIFIED.

### Identity
- [ ] `id` exactly matches the provider's API model identifier (case, dots, dashes, reseller prefix)
- [ ] `releaseDate` matches the launch announcement
- [ ] A model the provider retired (or removed from its active list) has `sunset: { status: 'deprecated', replacedBy }`, naming a current model of the same provider or `null` when nothing can stand in

### Pricing (per 1M tokens, USD)
- [ ] `pricing.input` and `pricing.output` match the provider pricing page
- [ ] `pricing.cachedInput` matches the documented cached/prompt-cache rate, or is omitted when no caching is offered
- [ ] `pricing.updatedAt` is within 60 days

### Context & output limits
- [ ] `contextWindow` matches docs (in tokens)
- [ ] `capabilities.maxOutputTokens` matches the documented output cap (or is omitted for "no output limit")

### Capabilities (each must be documented as supported and consumed by provider code)
- [ ] `temperature`: the provider accepts it for this model (always-reasoning models often reject it)
- [ ] `reasoningEffort.values`: matches docs; omitted for always-reasoning models that reject the parameter (grok-4.3: xAI docs state `reasoning_effort` is not supported). Verify per model: some always-reasoning models (OpenAI's o-series) accept it and keep the flag
- [ ] `verbosity.values`: only on the OpenAI gpt-5.x family; values match docs
- [ ] `thinking.levels` + `thinking.default`: only on providers whose code reads `thinking`/`thinkingLevel`; values match docs
- [ ] `thinking.streamed`: required on Anthropic-family thinking models; current Claude thinking models use `'summary'`, `'full'` only if official API docs guarantee raw thinking deltas. After any change run `bun run generate:agent-stream-docs` (CI diffs the Agent block docs)
- [ ] `nativeStructuredOutputs`: only on providers whose code consumes it, and the provider documents Structured Outputs / JSON mode for this model
- [ ] `toolUsageControl`: the provider supports `tool_choice` semantics
- [ ] `inputs`: attachment kinds match what the provider documents for this model
- [ ] `computerUse`: the provider implements the computer-use loop and the model is a computer-use SKU
- [ ] `memory: false`: only when the model genuinely cannot maintain conversation history

### Flags
- [ ] `recommended: true` on at most one or two current flagships per provider
- [ ] `speedOptimized: true` only on the smallest/fastest tier (nano / flash-lite / haiku class)

### Hosting / billing
- [ ] If `getHostedModels()` includes the model (it expands whole providers, not just openai/anthropic/google, plus the static Fireworks catalog), it is served with Sim's rotating key and billed via `shouldBillModelUsage()`. Confirm that is intended; a BYOK-only model under a hosted provider is a billing bug (warning)
- [ ] A hosted model is expected to have its `{PREFIX}_COUNT` / `{PREFIX}_1..N` env vars set (ops concern; note it if it looks unset)

## Step 5: Report (mandatory format)

One table per model, one row per checklist item; every ✓ row has a URL.

```markdown
### Validation — <model-id>

| Field | Repo | Live docs | Source URL | Status |
|---|---|---|---|---|
| `input` | $1.25/M | $1.25/M | https://docs.x.ai/... | ✓ |
| `cachedInput` | $0.50/M | $0.20/M | https://cloudprice.net/... | ✗ stale (price cut not picked up) |
| `reasoningEffort` | low/medium/high | rejected by API | https://docs.x.ai/.../reasoning | ✗ inert — selecting silently no-ops |
| `contextWindow` | 1,000,000 | 1,000,000 | https://docs.x.ai/... + https://openrouter.ai/... | ✓ (2 sources) |
| `releaseDate` | 2026-04-30 | not found in scraped pages | _attempted: docs.x.ai, x.ai/news_ | ❓ UNVERIFIED |

**Findings**
- 🔴 critical — `cachedInput` is wrong: docs say $0.20/M, repo has $0.50/M
- 🟡 warning — `reasoningEffort` is set but provider rejects it for this model (xAI docs explicitly: "reasoning_effort is not supported by grok-4.3")
- 🔵 suggestion — `pricing.updatedAt` is 90 days old; refresh
- ❓ unverified — `releaseDate` could not be confirmed from any fetched page; ask user

**Disagreements between sources**
- _none_ OR _OpenRouter says $X, provider docs say $Y — went with provider docs_
```

End a multi-model run with: `N models checked · X critical · Y warnings · Z suggestions · W unverified`.

Severities:

- 🔴 **critical**: a wrong number or identifier that misleads users about cost or breaks API calls (pricing, model id, context window, a capability the API rejects).
- 🟡 **warning**: dead code or inconsistency (an ignored flag, more than two `recommended` per provider, `updatedAt` over 60 days, a retired model without `sunset`).
- 🔵 **suggestion**: style/consistency (field order, a missing `speedOptimized` on a clearly smallest tier).
- ❓ **unverified**: no authoritative source fetched. Surface it with the URLs attempted and ask the user for a docs URL before changing anything. Saying "I could not verify X; third-party sources say Y; confirm before I update" is correct; inventing a number is not.

## Step 6: Offer to fix

Ask: *"Want me to fix the critical and warning items? I'll print the diff first."* On yes:

1. Print the proposed diff without applying it, and get confirmation
2. Edit `models.ts` in a single pass. Correct a mirror with an override, never a full copy, and check an upstream model's mirrors before editing it
3. Run `bun run lint` (and `bun run generate:model-docs` if pricing, limits, or flags changed)
4. Re-run only the failed checklist rows against the new state
