# Derived artifacts: what each generator and check covers

Detail for the "Regenerate Derived Artifacts" part of Step 10. The commands themselves are in SKILL.md.

- **`generate:tool-metadata`** — required whenever a tool is added or removed, or its `name`, `description`, `version`, `effect`, `params`, `outputs`, `oauth`, `personalToken`, `assistant`, or `hosting` changes (`scripts/sync-tool-metadata.ts`). Then run `generate:docs` too: the integration `.mdx` action sections are rendered from these generated files. CI enforces this with `bun run check:tool-metadata`, which fails with *"Generated tool metadata is stale"*. This is the easiest gate to miss, because nothing in the tool file hints that a generated artifact mirrors it.
- **`generate:docs`** — required whenever block metadata changes (`bgColor`, `name`, `description`, operations, outputs). Regenerates the integration `.mdx`, `packages/deployment-config/src/integrations.json`, and the docs copy of `components/icons.tsx`.
- **`generate:deployment-config`** — required for OAuth or service-account changes. Regenerates provider-ID facts from the canonical OAuth registry and integration catalog; special deployment requirements remain handwritten policy.
- **`check:integration-catalog`** — loads the executable block registry, derives visible integration
  deployment fields, and compares them with the committed catalog. It catches missing/unexpected
  entries and stale auth/service IDs without loading the executable registry in client code.
- **`check:docs`** — check mode of `generate:docs`: renders every generated docs artifact in
  memory and fails listing any committed file that differs. Runs in CI via `check:audits`.

**Always diff the regen output before committing — but commit all of it.** These generators rewrite
every file they own, so they also true up drift that accumulated on the base branch (pages whose
source changed without a regen). That catch-up is correct output, not a regression: `check:docs`
fails CI on any page left stale, so reverting swept-in hunks with `git checkout --` reintroduces the
failure. Review the diff to confirm each hunk is explained by a real source change (yours or an
upstream PR that skipped regeneration), and investigate anything that looks like content loss — a
page losing a section usually means its source block moved or a generator input broke, not that the
hunk should be reverted.
