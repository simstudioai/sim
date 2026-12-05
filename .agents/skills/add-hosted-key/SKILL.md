---
name: add-hosted-key
description: Add hosted API key support to a tool so Sim provides the key (metered and billed to the workspace) when a user has not brought their own. Use when adding a `hosting` config to a tool under `apps/sim/tools/{service}/`.
argument-hint: <service-name>
---

# Adding Hosted Key Support to a Tool

Paths are under `apps/sim/`. Exemplars: `tools/firecrawl/hosting.ts` (API-reported cost, shared across a service's tools), `tools/brandfetch/get_brand.ts` (flat `per_request` price), `tools/tinyfish/hosting.ts` (`custom` rate-limit dimensions), `tools/image/generate.ts` (partial hosting).

## 1. Register the provider id

Add it to `BYOKProviderId` (`tools/types.ts`) and `byokProviderIdSchema` (`lib/api/contracts/byok-keys.ts`).

## 2. Research before writing code

Read the vendor's pricing and rate-limit docs: billing unit (request, credit, token, page), whether cost varies by option (Firecrawl: +4 credits for JSON format), whether the response reports cost, per-key vs per-account limits, plan tier, and the 429 shape. Cite the pricing URL in a comment beside the price.

## 3. Add `hosting` to the tool

- `envKeyPrefix` names `{PREFIX}_COUNT` plus `{PREFIX}_1..N`; adding keys is bumping the count.
- Set `byokProviderId` to the step 1 id. It is optional in the type, but without it a workspace's own key is never used and rate limits key by tool id.
- **Prefer API-reported cost** (`creditsUsed`, `costDollars`): it captures tiers, modifiers and plan discounts. Pass the field through `output` in `transformResponse` (or `postProcess` for async jobs) so `getCost` can read it; never name it `cost`. Otherwise compute from params per the docs, validating what you depend on. A flat price per call is `pricing: { type: 'per_request', cost }`.
- **`getCost` throws when it cannot determine cost.** Never fall back to a default: it hides billing errors.
- Hosting only some calls (one provider of several): `enabled: hostedKeyEnabledWhen(...)` from `@/tools/hosting`.
- **Rate limit** is a per-workspace token bucket (`lib/core/rate-limiter/hosted-key/`) applied before key selection. Hosted keys are shared by every workspace, so set the per-workspace RPM well below the vendor's per-key ceiling times the key count (60 RPM/key × 3 keys ≈ 180 global: a 20–60 RPM per-workspace limit lets many coexist). Use `custom` mode with `dimensions` when the vendor charges or limits a variable metric (tokens, credits). Start conservative: raising later is easy, clawing back is not.

## 4. Block and settings

- Add `hideWhenHosted: true` to the block's `apiKey` subblock.
- To exclude an operation from hosting, drop `hosting` from its tool and split the block `apiKey` into two same-id subblocks: one with `hideWhenHosted` and `condition: { field: 'operation', value: '<op>', not: true }`, one without it for `<op>` (an array value excludes several). Reference: `blocks/blocks/google_maps.ts` (`speed_limits`).
- Add a `PROVIDERS` entry (with icon) and the id to exactly one `PROVIDER_SECTIONS` section in `app/workspace/[workspaceId]/settings/components/byok/byok.tsx`.

## 5. Reviewer summary

Finish with a short reviewer summary: vendor pricing (URL) vs our `getCost`, vendor limits (per-key/account) vs our `rateLimit`, expected key count and headroom, and unmetered gaps.
