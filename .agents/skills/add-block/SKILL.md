---
name: add-block
description: Create or update a Sim integration block with correct subBlocks, conditions, dependsOn, modes, canonicalParamId usage, outputs, and tool wiring. Use when working on `apps/sim/blocks/blocks/{service}.ts` or aligning a block with its tools.
argument-hint: <service-name>
---

# Add Block

A block is `apps/sim/blocks/blocks/{service}.ts`. Per-file block rules (subblocks, placeholders, modes, outputs, canvas sentences) are in `apps/sim/blocks/AGENTS.md`; rules shared with tools and triggers are in `.claude/rules/sim-integrations.md`. Copy structure from the exemplars named there, and read every tool in `tools.access` before writing the block.

## Credentials

- A new block takes a pasted key or token through a saved credential, never an inline `password` field. Write the picker inline directly under the operation dropdown, as `higgsfield.ts` does: an `oauth-input` with `serviceId`, `credentialKind: 'service-account'`, `canonicalParamId: 'oauthCredential'`, `mode: 'basic'`, plus a `manualCredential` `short-input` with the same `canonicalParamId` in `mode: 'advanced'`. `isSavedCredentialPicker` matches only this shape.
- Browser OAuth pickers take `requiredScopes: getScopesForService('{service}')`. A picker that also accepts service accounts must not require scopes broader than every supported connection needs; per-connection permissions live on the credential.

### Credential-only successor (replacing inline secrets)

An existing block that takes a secret inline keeps running for existing workflows, and its inline fields stay unchanged. The saved-credential version is a new type that spreads it, as `InfisicalV2Block` in `infisical.ts` does: `...LegacyBlock`, a new `type`, `authMode: AuthMode.OAuth`, `hideFromToolbar: false`, `sunset: undefined`, and `...withSavedCredential(LegacyBlock, { id: 'credential', type: 'oauth-input', serviceId, title })`. Keep it an object literal with the picker written inline: the docs generator reads the source text.

- The legacy block changes only by `hideFromToolbar: true` and `sunset: { status: 'legacy', replacedBy }`, and keeps its name (no "(Legacy)" suffix for this case). Register both types.
- `withSavedCredential` (`blocks/utils.ts`) swaps exactly the fields its `SAVED_CREDENTIAL_OAUTH` policy supplies, inherits their `condition` and `required`, and leaves trigger-mode fields alone. Pass `required` when the replaced fields disagree (an optional host), and `params` only when the legacy params builder validates the secret: extract that builder so the legacy block calls it unchanged (`blocks/legacy-builders.test.ts`) and the successor skips the check.
- Add the pair to `serializer/saved-credentials.test.ts` (`optionalIds` for replaced fields the legacy block never required), and grep for code that hard-codes the legacy type (`getBlock`, `integration.type ===`, availability lookups): it now resolves to the successor.

## BlockMeta

Export `{Service}BlockMeta` beside the block (`as const satisfies BlockMeta`, see `higgsfield.ts`):

- `tags`: every applicable `IntegrationTag`.
- `url`: the service's real homepage (verify it resolves), never `docs.sim.ai`.
- At least 7 `templates`. Each prompt names a concrete trigger, transformation, and output taken from the service's real use cases, not a description of the service.
- `skills`: 3–5 mainstream and 2–3 niche, each with a unique verb-led kebab-case `name` (≤64 chars), a one-line `description` (≤1024 chars), and markdown `content` with a `# Title` and `## Steps`.

## Wiring and finish

- Credential, KB, and table selectors, plus anything that `dependsOn` them, follow the option-list rules in `.claude/rules/sim-integrations.md`; a new remote list needs the `add-selector` skill.
- Validate the block against each tool in `tools.access`: coverage of required params under the right operations, type coercions in `tools.config.params`, outputs matching what the tools return. A mislabelled tool `effect` is fixed in the tool, never the block. List any tool outputs still unknown rather than guessing.
- Trigger wiring is in `/add-trigger`; versioning and the rest of the integration flow are in `/add-integration`.
