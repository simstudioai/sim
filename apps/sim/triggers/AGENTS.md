# Triggers Scope

Applies to trigger definitions under `apps/sim/triggers/**`. Build triggers with the `/add-trigger` skill and audit them with `/validate-trigger`; hard rules shared with tools and blocks are in `.claude/rules/sim-integrations.md`.

- **Never guess a webhook payload.** Map only fields the docs or a real delivery show; otherwise ask for a sample payload or a test source, or report which fields are unknown.
- Trigger `outputs` and the handler's `formatInput` are two sources of truth for one shape: every key `formatInput` returns is declared in `outputs` and vice versa, at the same depth, with `null` for missing data and no wrapper object. A mismatch shows tags that resolve to nothing, or data nobody can discover.
- Trigger outputs take `type`, `description`, nested objects, `nullable`, and `condition`; not `optional` or `items` (those are tool-output fields).
- Exactly one trigger per service sets `includeDropdown: true` in `buildTriggerSubBlocks`; the others omit it.
