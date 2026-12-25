---
name: add-hosted-key
description: Add hosted API key support to a tool so Sim provides the key (metered and billed to the workspace) when a user has not brought their own. Use when adding a `hosting` config to a tool under `apps/sim/tools/{service}/`.
argument-hint: <service-name>
---

# Adding Hosted Key Support to a Tool

With hosted key support, Sim supplies its own API key when the workspace has none (BYOK or env
var), and meters the usage to the workspace.

| Step | What | Where |
|------|------|-------|
| 1 | Register the BYOK provider ID | `tools/types.ts`, `lib/api/contracts/byok-keys.ts` |
| 2 | Research pricing and rate limits | API docs / pricing page, before any code |
| 3 | Add the `hosting` config | `tools/{service}/{action}.ts` |
| 4 | Hide the API key field when hosted | `blocks/blocks/{service}.ts` |
| 5 | Add to the BYOK settings UI | `byok.tsx` |
| 6 | Summarize pricing and throttling | Output to the user, after all code changes |

The provider id must reach four places (Steps 1 and 5); only the first is compiler-checked, and a
provider missing from `PROVIDER_SECTIONS` is silently dropped from the settings page.
`bun run check:byok-providers` audits all four.

## Step 1: Register the BYOK Provider ID

Add the id to the `BYOKProviderId` union in `tools/types.ts`, and the same id to the
`byokProviderIdSchema` enum in `lib/api/contracts/byok-keys.ts` (what the byok-keys route validates
against).

## Step 2: Research Pricing and Rate Limits

Before writing `getCost` or `rateLimit`, read the service's official pricing and rate-limit docs
(WebSearch/WebFetch) and establish:

- **Pricing**: the billing unit (request, credit, token, step, minute); whether the response reports
  cost (`creditsUsed`, `costDollars`, `tokensUsed`, or a header); whether cost varies by endpoint or
  option (Firecrawl: 1 credit/page, +4 for JSON format, +4 for enhanced mode); the dollar rate per unit
  on our plan.
- **Rate limits**: the limits (RPM, TPM, concurrency) and every independent dimension; how they vary
  by plan tier; whether they are per key or per account (per-account limits mean more hosted keys
  add no throughput); what a rate-limited response looks like (429, `Retry-After`, body).

### Choosing our rate limits

The limiter (`lib/core/rate-limiter/hosted-key/`) is a token bucket applied per billing actor
(workspace), enforced before key selection, in one of two modes:

- **`per_request`**: `requestsPerMinute` only. For flat per-request pricing.
- **`custom`**: `requestsPerMinute` plus `dimensions` (e.g. `tokens`, `search_units`), each with its
  own `limitPerMinute` and an `extractUsage` that reads actual usage from the response. For variable
  metrics you also want to cap.

Hosted keys are shared by every workspace and round-robined, so the API sees `(total requests) / N`
per key. Set the per-workspace limit well below the per-key ceiling (60 RPM per key × 3 keys ≈ 180
RPM global, so 20–60 RPM per workspace). Start conservative: raising a limit later is easy; lowering
one users depend on is not.

## Step 3: Add the `hosting` Config to the Tool

```typescript
hosting: {
  envKeyPrefix: 'YOUR_SERVICE_API_KEY',
  apiKeyParam: 'apiKey',
  byokProviderId: 'your_service',
  pricing: {
    type: 'custom',
    getCost: (_params, output) => {
      if (output.creditsUsed == null) {
        throw new Error('Response missing creditsUsed field')
      }
      // $0.001 per credit — from https://example.com/pricing
      const cost = (output.creditsUsed as number) * 0.001
      return { cost, metadata: { creditsUsed: output.creditsUsed } }
    },
  },
  rateLimit: {
    mode: 'per_request',
    requestsPerMinute: 100,
  },
},
```

Keys come from `{envKeyPrefix}_COUNT` and `{envKeyPrefix}_1..N` (e.g. `YOUR_SERVICE_API_KEY_COUNT=3`,
`YOUR_SERVICE_API_KEY_1=sk-...`); adding a key needs only a bumped count and a new var. State these
env vars for the deployment in your summary.

Hosted keys are held to paid plans: a free payer is refused with a message to upgrade or add their
own key under Settings > BYOK, unless it holds prepaid credits. A Pro trial counts as paid; set
`refuseTrials: true` for a service too costly to give away before the first charge (Fal.ai).

### Pricing

- **Prefer API-reported cost** (as above): it accounts for tiers, modifiers, and plan discounts.
- **When the API reports none**, compute it from params/output per the pricing docs, still
  validating what you depend on:

  ```typescript
  getCost: (params, output) => {
    if (!Array.isArray(output.searchResults)) {
      throw new Error('Response missing searchResults, cannot determine cost')
    }
    // Serper: 1 credit for <=10 results, 2 credits for >10 — from https://serper.dev/pricing
    const credits = Number(params.num) > 10 ? 2 : 1
    return { cost: credits * 0.001, metadata: { credits } }
  },
  ```

- **Flat price per call**: `pricing: { type: 'per_request', cost: 0.04 }` (as
  `tools/brandfetch/get_brand.ts` does).

`getCost` must throw when it cannot determine cost; a silent default hides billing errors. Cite the
pricing source in a comment in `getCost`.

Pass the cost fields through in `transformResponse` (`creditsUsed: data.creditsUsed` alongside the
results) so `getCost` can read them from the output; for async/polling tools, set them in
`postProcess` when the job completes.

### Hosted keys for only some parameter combinations

Gate the config with `enabled: hostedKeyEnabledWhen<Params>({ field: 'provider', operator: 'equals',
value: 'falai' })` from `@/tools/hosting` (`operator: 'one_of'` takes `values`); `tools/image/generate.ts`
is the reference.

## Step 4: Hide the API Key Field When Hosted

Add `hideWhenHosted: true` to the block's `apiKey` subblock (`password: true`, `required: true`,
`placeholder: 'Enter your API key'`). `isSubBlockHidden()` in `lib/workflows/subblocks/visibility.ts`
applies it.

### Excluding operations from hosted key support

When some operations must not use a hosted key (deprecated, unsupported, or too costly):

1. Remove the `hosting` config from that operation's tool entirely.
2. Declare the `apiKey` subblock twice with the same `id` and opposing conditions: one with
   `hideWhenHosted: true` and `condition: { field: 'operation', value: 'unsupported_op', not: true }`,
   one without `hideWhenHosted` and `condition: { field: 'operation', value: 'unsupported_op' }`
   (an array value excludes several operations). The same value reaches the tool; users must always
   supply their own key for the excluded operation. This is the one sanctioned cross-condition
   duplicate `id`.

Reference: `blocks/blocks/google_maps.ts` (`speed_limits`, the deprecated Roads API).

## Step 5: Add to the BYOK Settings UI

In `app/workspace/[workspaceId]/settings/components/byok/byok.tsx`, add
`{ id: 'your_service', name: 'Your Service', icon: YourServiceIcon }` (icon from
`components/icons.tsx`) to `PROVIDERS`. Add `description` only when it states a non-obvious use of
the key (`LLM calls and knowledge base OCR`), and `placeholder` only for a key-prefix example
(`sk-…`); copy rules: `.claude/rules/sim-ui-copy.md`. Add the id to exactly one section's `ids` in
`PROVIDER_SECTIONS` (same file), then run `bun run check:byok-providers`.

## Step 6: Summarize Pricing and Throttling

After all code changes, give the user a structured summary covering: the API's pricing model and
rates (and whether responses report cost); our `getCost` approach and its assumptions; the API's
rate limits (tier, per key or per account); our `rateLimit` values and why; key pooling (expected
key count, effective per-key rate); and gaps or risks (unmetered charges, unenforced dimensions,
estimates that may be off). Example:

```
### Pricing
- **API charges**: $X per 1M tokens (input), $Y per 1M tokens (output) — varies by model
- **Response reports cost?**: No — only token counts in `usage` field
- **Our getCost**: Estimates cost at $Z per 1M total tokens based on median model pricing
- **Risk**: Actual cost varies by model; our estimate may over/undercharge for cheap/expensive models

### Throttling
- **API limits**: 300 RPM per key (paid tier), 60 RPM (free tier)
- **Per-key or per-account**: Per key — more keys = more throughput
- **Our config**: 60 RPM per workspace (per_request mode)
- **With N keys**: Effective per-key rate is (total RPM across workspaces) / N
- **Headroom**: Comfortable — even 10 active workspaces at full rate = 600 RPM / 3 keys = 200 RPM per key, under the 300 RPM API limit
```
