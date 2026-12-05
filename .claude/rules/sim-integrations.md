---
description: Adding new integrations (tools, blocks, triggers)
paths:
  - "apps/sim/tools/**"
  - "apps/sim/blocks/**"
  - "apps/sim/triggers/**"
---

# Integrations

Authoring detail (subBlock syntax, file handling, checklists) lives in `/add-integration`, `/add-tools`, `/add-block`, `/add-trigger`.

- Subblock ids collide silently (the last definition wins). The only sanctioned cross-condition reuse is the hosted-key `apiKey` pair (`/add-hosted-key`), where both fields deliberately share one value.
- A canonical pair carries one concept. For files that's upload (basic) + file reference (advanced) via `normalizeFileInput`, as in `blocks/blocks/gmail.ts`. Never overload the advanced side with alternate identifiers (URL, provider asset id): give those their own subblocks, mark mutually exclusive sources `required: false`, and enforce "exactly one" at execution.
- Option lists come from a registered `selectorKey` (the only way to load a remote list, and the only one that works off the canvas) or `options` (a static array, or a pure function of the block's own values). Never fetch from a block definition or read the workflow stores there.
- A credential subblock needs `canonicalParamId: 'oauthCredential'` for its dependants' selectors to resolve.
- Integration blocks export a `{Service}BlockMeta` with `tags`, and set `authMode` and `docsLink` (otherwise they fall back to a credential-subblock guess and the generated docs page). `BlockMeta.skills` must be grounded in operations in `tools.access` and in real, popular use cases found online, never invented.
