---
name: add-block-preview
description: Gate a block's visibility — ship an unreleased block as a preview (hidden until revealed via AppConfig/env), reveal it to admins/orgs, GA it, or kill-switch a shipped block
argument-hint: <block-type>
---

# Add Block Preview

Block visibility gating hides a block from every discovery surface (toolbar, search, Copilot, agent tool picker, Mothership, Access Control, docs) while **never** gating execution of placed instances. Levers, evaluated in `apps/sim/lib/core/config/block-visibility.ts`: `preview: true` on the `BlockConfig` (hidden everywhere until revealed, fail-closed), a per-block rule in the hosted `block-visibility` AppConfig document (`enabled`, `orgIds`, `userIds`, `adminEnabled`), and the `PREVIEW_BLOCKS` env list for self-hosters and local dev.

## Lifecycle

1. Author the block and set `preview: true`. Ship no `BlockMeta` and no docs until GA.
2. Local dev: `PREVIEW_BLOCKS=<block-type>`. Merging ships it live everywhere but visible nowhere.
3. Hosted preview: add a rule and start a `sim-<env>-fast` AppConfig deployment (no code deploy), e.g. `{ "enabled": false, "adminEnabled": true }` for admins or `{ "enabled": false, "orgIds": [...] }` for a design partner. `{ "enabled": true }` is GA via config; the " (Preview)" suffix disappears within ~30s.
4. GA cleanup: remove `preview: true` (self-hosters see it on their next upgrade), add `BlockMeta`, regenerate docs, drop the AppConfig entry. For a v2 upgrade, give v1 `hideFromToolbar: true` and `sunset: { status: 'legacy', replacedBy: '<v2-type>' }` in the **same commit**, and move its `BLOCK_DISPLAY_WORKFLOWS` entry (`apps/docs/components/workflow-preview/block-display-workflows.ts`), or `BlockPreview` silently renders nothing.

**Kill switch** for a shipped block: `{ "<block-type>": { "enabled": false } }` (allowlist clauses carve out exceptions). It stops new placement and discovery only; running workflows keep executing.

## Invariants

- **Execution is never gated.** The executor, serializer and access-control exemptions resolve via pure `getBlock`; add no visibility checks there.
- **Clone, don't remove**: gated blocks stay in `getAllBlocks()` as `hideFromToolbar` clones, because `.find`-by-type consumers rely on them.
- Rule keys are registry block types, never `custom_block_*` (custom blocks have their own lifecycle).
- Hide through `isHiddenUnder` (`apps/sim/blocks/visibility/context.ts`); never restate the rule at a new consumer.
- Process-global caches (`getExposedIntegrationTools`) build the ungated universe; filter per viewer at the consumer.
- Gating is **surface hiding, not secrecy**: the full config ships in the client bundle, so anything truly secret cannot be a registered block.
