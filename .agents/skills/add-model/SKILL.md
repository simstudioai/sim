---
name: add-model
description: Add a new LLM model to apps/sim/providers/models.ts with specs verified against the provider's live API docs (no hallucination)
argument-hint: <provider> <model-id> [docs-url]
---

# Add Model Skill

Add a model entry to `apps/sim/providers/models.ts`. Pricing, context windows, and capability lists
from memory or marketing copy are routinely wrong, so every value comes from a live fetch.

## Hard rules

1. **Live-fetch or refuse.** WebFetch the provider's official models/pricing page in this session
   before writing the entry. A field you cannot reach an authoritative source for is marked
   UNVERIFIED in the report, and you ask the user before guessing. Never fill pricing or
   capabilities from memory.
2. **Two-source rule for pricing.** Cross-check input/output/cached pricing against at least one
   secondary source (OpenRouter, Artificial Analysis, CloudPrice). If they disagree, the provider's
   own docs win; flag the disagreement.
3. **Read the code before setting capability flags.** A flag is dead unless the provider's code under
   `apps/sim/providers/{provider}/` consumes it (Consumption Matrix). Setting an ignored flag is a
   silent bug.
4. **Cite every fact.** The report lists the URL each value came from. No URL, not verified.

## Step 1: Live source-of-truth lookup

Fetch every page that exists for the provider, plus at least one secondary source
(`openrouter.ai/<provider>/<model>`, `artificialanalysis.ai/models/<model>`,
`cloudprice.net/models/<provider>-<model>`):

| Provider | Models index | Pricing | Reasoning/parameter caveats |
|---|---|---|---|
| OpenAI | platform.openai.com/docs/models | openai.com/api/pricing | platform.openai.com/docs/guides/reasoning |
| Anthropic | platform.claude.com/docs/en/about-claude/models/overview | claude.com/pricing (API section) | platform.claude.com/docs/en/build-with-claude/extended-thinking |
| Google (Gemini) | ai.google.dev/gemini-api/docs/models | ai.google.dev/pricing | ai.google.dev/gemini-api/docs/thinking |
| xAI | docs.x.ai/developers/models | docs.x.ai/developers/models (per-model detail page) | docs.x.ai/developers/model-capabilities/text/reasoning |
| Mistral | docs.mistral.ai/getting-started/models/models_overview | mistral.ai/pricing | n/a |
| DeepSeek | api-docs.deepseek.com/quick_start/pricing | same | api-docs.deepseek.com/guides/reasoning_model |
| Groq | console.groq.com/docs/models | groq.com/pricing | n/a |
| Cerebras | inference-docs.cerebras.ai/models | cerebras.ai/pricing | n/a |

WebFetch prompt: *"Extract for {model_id}: exact model id string, context window in tokens, input
price per 1M, cached input price per 1M, output price per 1M, max output tokens, supported reasoning
effort levels, accepted parameters (temperature, top_p), release date. Do not fill in fields you
cannot find."*

## Step 2: Consumption Matrix (which provider honors which capability)

| Capability | Honored by | Effect if set elsewhere |
|---|---|---|
| `temperature` | All providers (passed through if set) | Safe but inert on always-reasoning models that reject it |
| `toolUsageControl` | All providers (provider-level default) | Override per model only when that model differs |
| `forcedToolUse` | `anthropic/core.ts` (anthropic, azure-anthropic, kie) defaults it to `toolUsageControl` and reads `thinking.forcedToolUse` for forcing while thinking; `openai/core.ts` and `bedrock/index.ts` treat only an explicit `false` as "cannot force" | Ignored by every other provider; set `false` only on a model that cannot force tools |
| `promptCaching` | Caller-placed cache breakpoints | Set only where the vendor charges for opt-in caching (absent for OpenAI/Gemini implicit caching) |
| `reasoningEffort` | `openai/core.ts`; `azure-openai`, `xai`, `deepseek`, `groq`, `zai`, `kimi`, `cerebras`, `meta`, `alibaba`, `minimax`, `vercel-ai-gateway`, `litellm` | Not read by anthropic/gemini (they use `thinking`) or by mistral, openrouter, fireworks, vertex |
| `verbosity` | `openai/core.ts`, `azure-openai/index.ts` only | Dead elsewhere |
| `thinking` | `anthropic/core.ts`, `gemini/core.ts`; `bedrock`, `deepseek`, `groq`, `zai`, `kimi`, `alibaba`, `vercel-ai-gateway` read the resolved `thinkingLevel` | Dead elsewhere |
| `thinking.streamed` | Docs generator + `getThinkingStreamVisibility` (`models.ts`); `anthropic/core.ts` uses `'summary'` to request `display: 'summarized'` on agent-events runs | **Mandatory on Anthropic-family thinking models** (`check:agent-stream-docs` fails without it); other families fall back to provider defaults |
| `nativeStructuredOutputs` | `anthropic/core.ts`, `bedrock/index.ts` (via `models.ts` `supportsNativeStructuredOutputs`, which reads the flag), `nebius/index.ts`, `nvidia/index.ts` (via `getModelCapabilities`) | Dead elsewhere: fireworks/baseten/together/openrouter call their own provider-level `supportsNativeStructuredOutputs` that ignores the model flag |
| `maxOutputTokens` | UI + executor token estimation | Always meaningful; set if the provider documents a cap |
| `inputs` | Attachment routing (Auto routing, editor, run); provider sets it for the family | Set on a model only where it differs; a missing kind is refused everywhere |
| `computerUse` | `providers/utils.ts` (`getComputerUseModels` → `computerUseModels` routing) | Set only on actual computer-use SKUs |
| `evaluation` | `providers/evaluation/` (native state and questions) | Set only on evaluation models |
| `memory: false` | Conversation persistence opt-out | Set only when the model genuinely cannot maintain history |

The codebase moves, so re-grep the target provider before relying on the table:

```bash
rg "reasoningEffort|reasoning_effort" apps/sim/providers/<provider>/
rg "verbosity" apps/sim/providers/<provider>/
rg "request\.thinking|thinking:" apps/sim/providers/<provider>/
rg "supportsNativeStructuredOutputs|nativeStructuredOutputs" apps/sim/providers/<provider>/
```

## Step 3: Match the provider's existing entry pattern

Read 2–3 sibling entries in `PROVIDER_DEFINITIONS[<provider>].models` and match their field order:

```ts
{
  id: '<exact-api-id>',
  pricing: {
    input: <number>,
    cachedInput: <number>,  // omit if provider doesn't offer caching
    output: <number>,
    updatedAt: '<today YYYY-MM-DD>',
  },
  capabilities: {
    // only flags the provider actually consumes — see matrix
  },
  contextWindow: <tokens>,
  releaseDate: '<YYYY-MM-DD>',
  recommended: true,        // only if new flagship; ask user before swapping
  speedOptimized: true,     // only on smallest/fastest tier
}
```

- `pricing.updatedAt` is today; never copy a sibling's. `cachedInput` is an explicit documented
  number, never derived from `input`.
- Insert newest first within a family; flagship families at the top.
- At most one or two `recommended: true` per provider (the current flagships). Ask the user before
  removing it from the previous flagship.
- `speedOptimized: true` only on the smallest/fastest tier (nano, flash-lite, haiku class).
- A retired model gets `sunset: { status: 'deprecated', replacedBy }`, where `replacedBy` is a
  current model of the same provider, or `null` when nothing can stand in
  (`providers/models.test.ts` checks it); `status: 'legacy'` marks a superseded but callable model.

### Reseller providers (azure-openai, azure-anthropic, vertex, bedrock, openrouter)

The id is prefixed: `azure/`, `azure-anthropic/`, `vertex/`, `bedrock/`, `openrouter/`. Verify pricing
on the reseller's own pricing page.

When `openai`, `anthropic`, or `google` already declares the model, list it on `azure-openai`,
`azure-anthropic`, `vertex`, or `bedrock` as a mirror instead of a second copy (`ModelMirror` in
`apps/sim/providers/model-mirrors.ts`):

```ts
{ mirrorOf: 'gpt-6-sol', id: 'azure/gpt-6-sol', pricing: { updatedAt: '<today YYYY-MM-DD>' } },
```

- `pricing` with only `updatedAt` means you checked that the reseller charges the same rates today. If any rate differs, write the full `pricing` object, tiers included: it replaces the upstream one.
- `capabilities` lists only the keys that differ. Each replaces the upstream value whole; `undefined` removes it.
- `contextWindow` and `releaseDate` are inherited unless set. `sunset`, `recommended`, `featured`, and `speedOptimized` are never inherited: set them when they hold on that reseller.
- Write a full entry when the reseller shares little with the upstream model (as the OpenAI models on Bedrock do).
- Editing an upstream entry also changes its mirrors (`rg "mirrorOf: '<id>'" apps/sim/providers/models.ts`). Check each reseller, and pin the old value on any that did not change.

## Step 4: Repo-side touchpoints beyond the entry

Most consumers read `PROVIDER_DEFINITIONS` and pick the model up automatically (query helpers in
`models.ts` / `providers/utils.ts`, the docs model catalog in `lib/model-catalog/catalog.ts`, the
agent-block dropdown, copilot's `isKnownModelId`). Check each exception below.

### Hosted = auto-billed, by provider

`getHostedModels()` in `apps/sim/providers/models.ts` lists the models served with Sim's rotating
hosted key and billed via `shouldBillModelUsage()` (`providers/utils.ts`). It expands whole providers
(`getProviderModels('openai')`, `'anthropic'`, `'google'`, and others) plus the static Fireworks
catalog, so a model added under one of them is hosted automatically. Read the function first; the
set changes.

- A BYOK-only / never-billed model must not go under a provider `getHostedModels()` expands (Ollama
  Cloud is a separate `isReseller` provider for exactly this). Confirm hosting intent with the user,
  then verify with `getHostedModels().includes('<new-model-id>')` (a `bun -e` one-liner).
- A hosted model needs the provider's `{PREFIX}_COUNT` / `{PREFIX}_1..N` env vars set in the
  deployment, or hosted runs fail at execution time.

### Tests with hardcoded model IDs

`providers/utils.test.ts` (hosted/billing membership), `providers/index.test.ts`, and serializer
tests name concrete model IDs. Run `rg "<new-model-id>|getHostedModels|shouldBillModelUsage" apps/sim/providers/*.test.ts`;
if anything matches, run those tests and update assertions.

### New API behavior is not data-driven

If the model needs request handling the provider lacks (a new beta header, a new thinking encoding,
a Responses-API quirk), edit `apps/sim/providers/<provider>/core.ts` / `index.ts`; a flag alone is a
silent no-op. Reuse the shared helpers: `createStreamingExecution` (`@/providers/streaming-execution`)
for streaming, `adaptOpenAIChatToolSchema` / `adaptAnthropicToolSchema`
(`@/providers/tool-schema-adapter`) for tool schemas.

### Thinking/reasoning models

An entry with `capabilities.thinking` or `capabilities.reasoningEffort` appears in the generated
"Streamed thinking and tool calls" table on the Agent block docs page.

- Anthropic-family (`anthropic`, `azure-anthropic`) thinking models must declare
  `capabilities.thinking.streamed` (`'full' | 'summary' | 'none'`; `check:agent-stream-docs` fails
  without it). Current Claude thinking models use `'summary'`: visible thinking returned by the API is
  summarized, including when Sim opts models whose default display is `omitted` into
  `display: 'summarized'` on agent-events runs. Use `'full'` only if official API docs explicitly
  guarantee raw thinking deltas; verify against Anthropic's current thinking-display docs.
- Other families usually omit it and inherit the provider default in `getThinkingStreamVisibility`;
  set it only when the model deviates from its family.

### Wrong family entirely?

- **Embedding or rerank model**: not in `models[]`; use `EMBEDDING_MODEL_PRICING` /
  `RERANK_MODEL_PRICING` in `models.ts`.
- **Brand-new provider**: a much larger surface (`ProviderId` in `providers/types.ts`, a registry
  entry in `providers/registry.ts`, an implementation under `providers/<id>/` using the shared
  streaming and tool-schema helpers, an icon in `components/icons.tsx`, the `PROVIDER_DEFINITIONS`
  block). Beyond this skill: tell the user.

## Step 5: Generate and lint

```bash
bun run generate:model-docs          # public model reference pages
bun run generate:agent-stream-docs   # only when the entry has thinking/reasoningEffort; commit apps/docs/content/docs/workflows/blocks/agent.mdx
bun run lint
```

Lint must pass before you report done; fix the entry, never delete it to make lint pass.

## Step 6: Verification report (mandatory format)

End with this exact structure:

```markdown
### Verification — <model-id>

| Field | Value | Source URL | Status |
|---|---|---|---|
| `id` | `grok-4.3` | https://docs.x.ai/... | ✓ verified |
| `contextWindow` | 1,000,000 | https://docs.x.ai/... + https://openrouter.ai/... | ✓ verified (2 sources agree) |
| `input` | $1.25/M | https://docs.x.ai/... | ✓ verified |
| `cachedInput` | $0.20/M | https://cloudprice.net/... | ⚠️ single source |
| `output` | $2.50/M | https://docs.x.ai/... + https://openrouter.ai/... | ✓ verified |
| `capabilities.temperature` | `{ min: 0, max: 1 }` | matches sibling entries | — pattern-match only |
| `capabilities.reasoningEffort` | NOT SET | provider docs say API rejects it for this model | ✓ correctly omitted |
| `releaseDate` | 2026-04-30 | https://docs.x.ai/... announcement | ✓ verified |
| hosted/billing | hosted (`getHostedModels().includes(id)`) or BYOK-only | `providers/models.ts` | — confirmed intent |

**Disagreements**
- _none_ OR _OpenRouter says X, provider docs say Y — used Y per provider rule_

**Unverified fields**
- _none_ OR _<field>: could not find authoritative source — left as <X> based on sibling pattern; please confirm_
```

Include the `thinking.streamed` value and its source URL when set. If any row is ⚠️ single-source
or unverified, say so plainly and ask whether to proceed.

## If you cannot find a source

Omitting a field is not verifying it. A field you cannot confirm from a live fetch is both omitted
from the entry and listed as ❓ UNVERIFIED with the URLs attempted; ask the user before merging. For
pricing and context window, ask the user for the value or docs URL. An uncertain capability is
omitted (safer than a dead or wrong flag).
