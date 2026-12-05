---
name: add-model
description: Add a new LLM model to apps/sim/providers/models.ts with specs verified against the provider's live API docs (no hallucination)
argument-hint: <provider> <model-id> [docs-url]
---

# Add Model

Add one entry to `PROVIDER_DEFINITIONS[<provider>].models` in `apps/sim/providers/models.ts`. **Every numeric and capability fact must come from a live fetch of the provider's official docs in this session.** Announcements, training data and memory routinely get pricing, context windows and capability lists wrong.

## Hard rules

1. **Live-fetch or refuse.** WebFetch the provider's models and pricing pages before writing. A field you cannot source is omitted from the entry and listed as UNVERIFIED; ask the user before guessing.
2. **Two sources for pricing.** Cross-check input/cached/output against one secondary source (`openrouter.ai/<provider>/<model>`, `artificialanalysis.ai/models/<model>`, `cloudprice.net`). The provider's own docs win; flag the disagreement.
3. **A capability flag is dead unless some code reads it.** Grep all of `apps/sim` before setting one: the provider folder, plus shared routing (`providers/utils.ts`), UI and docs generators.
4. **Cite every fact** by URL in the report.

## Step 1: Sources

| Provider | Models | Pricing | Reasoning caveats |
|---|---|---|---|
| OpenAI | platform.openai.com/docs/models | openai.com/api/pricing | platform.openai.com/docs/guides/reasoning |
| Anthropic | platform.claude.com/docs/en/about-claude/models/overview | claude.com/pricing | platform.claude.com/docs/en/build-with-claude/extended-thinking |
| Google | ai.google.dev/gemini-api/docs/models | ai.google.dev/pricing | ai.google.dev/gemini-api/docs/thinking |
| xAI | docs.x.ai/developers/models | per-model page | docs.x.ai/developers/model-capabilities/text/reasoning |
| Mistral | docs.mistral.ai/getting-started/models/models_overview | mistral.ai/pricing | n/a |
| DeepSeek | api-docs.deepseek.com/quick_start/pricing | same | api-docs.deepseek.com/guides/reasoning_model |
| Groq | console.groq.com/docs/models | groq.com/pricing | n/a |
| Cerebras | inference-docs.cerebras.ai/models | cerebras.ai/pricing | n/a |

WebFetch prompt: *"Extract for {model_id}: exact model id, context window, input / cached input / output price per 1M, max output tokens, supported reasoning effort levels, accepted parameters (temperature, top_p), release date. Do not fill in fields you cannot find."*

## Step 2: Which capability flags are real

Re-grep `apps/sim/providers/<provider>/` for the flag before trusting any of this; the code moves. Non-obvious readers:

- `reasoningEffort`: read by `openai/core.ts`, `azure-openai`, `xai`, `deepseek`, `groq`, `zai`, `kimi`, `cerebras`, `meta`, `alibaba`, `minimax`, and LiteLLM via `openai-compat/self-hosted.ts`. Anthropic and Gemini use `thinking` instead.
- `verbosity`: OpenAI and Azure OpenAI only.
- `thinking`: `anthropic/core.ts`, `gemini/core.ts`, and the resolved `thinkingLevel` in deepseek/groq/zai/kimi.
- `forcedToolUse`: defaults to `toolUsageControl` in `anthropic/core.ts` (which also reads `thinking.forcedToolUse`); OpenAI and Bedrock honor only an explicit `false`. Set `false` only on a model that cannot force tools.
- `nativeStructuredOutputs`: read by anthropic, bedrock, nebius and nvidia. OpenRouter, Fireworks, Baseten and Together decide at the provider level and ignore the model flag.
- `promptCaching`: only where the vendor charges for opt-in caching; absent for OpenAI/Gemini implicit caching, since a switch would imply a control that does not exist.
- `computerUse`: only actual computer-use SKUs (it routes them). `memory: false` only when the model genuinely cannot hold history.
- `maxOutputTokens`: always set when documented (UI and executor token estimates).

If the model needs **net-new** request handling (a beta header, a new reasoning encoding), the flag alone is a silent no-op: edit `providers/<provider>/core.ts`/`index.ts`, reusing `createStreamingExecution` and the `tool-schema-adapter` helpers.

## Step 3: The entry

Copy the field order of 2–3 siblings.

- Reseller ids are prefixed (`azure/`, `azure-anthropic/`, `vertex/`, `bedrock/`, `openrouter/`); verify pricing on the reseller's own page.
- Newest first within a family; flagship at the top.
- `recommended`: the current flagship(s) only, one or two per provider. Ask before removing it from the previous flagship.
- `speedOptimized`: only the smallest/fastest tier (nano, flash-lite, haiku class).
- `pricing.updatedAt` is today; never copy a sibling's. `cachedInput` is a documented number, never derived from `input`.
- Lifecycle is `sunset: { status: 'legacy' | 'deprecated' }`: `legacy` = superseded but callable, `deprecated` = API calls now fail (hidden from pickers, still known so pinned workflows validate).
- Embedding/rerank models go in `EMBEDDING_MODEL_PRICING` / `RERANK_MODEL_PRICING`, not `models[]`. A brand-new provider is out of scope: tell the user.

**Thinking models.** Anthropic-family thinking models declare `thinking.streamed`: current Claude models use `'summary'` (visible thinking is summarized, including when Sim opts in with `display: 'summarized'`); `'full'` only if the official docs guarantee raw deltas. Other families inherit `getThinkingStreamVisibility` defaults; set it only when the model deviates.

## Step 4: Hosted or BYOK

`getHostedModels()` expands whole providers, so a model under a hosted provider is **automatically billed** to the workspace with Sim's key. Read the function before inserting.

- A BYOK-only model must not sit under a hosted provider (Ollama Cloud is a separate `isReseller` provider for exactly this). Confirm intent with the user and check `getHostedModels().includes(id)`.
- A hosted model needs the provider's `{PREFIX}_COUNT` / `{PREFIX}_1..N` env set in the deployment, or hosted runs fail at execution.

`rg "<model-id>|getHostedModels|shouldBillModelUsage" apps/sim/providers/*.test.ts` and run the affected tests. Run `bun run generate` when the entry has `thinking`/`reasoningEffort` (it regenerates the Agent block docs table).

## Step 5: Report

End with a table: field | value | source URL | status (verified / single-source / unverified), plus hosted-or-BYOK status and any source disagreements. Ask before proceeding on any non-verified row. Omitting a field is not verifying it: list every omitted field with the URLs you tried.
