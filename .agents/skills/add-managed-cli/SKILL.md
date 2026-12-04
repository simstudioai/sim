---
name: add-managed-cli
description: Add or upgrade a curated, immutable managed CLI for Sim Function sandboxes, including client-safe catalog metadata, a pinned server-only installation recipe, checksum and executable verification, provider compatibility, PATH propagation, content-addressed image identity, and tests. Use when adding a CLI to the Sandbox managed-CLI selector or changing an existing managed CLI version or recipe.
---

# Add a Managed CLI

Managed CLIs are a curated registry of immutable artifacts and reproducible recipes; never turn the surface into arbitrary commands or package names (Debian/APT coordinates are the separate system-packages path). Files live in `apps/sim/lib/execution/remote-sandbox/`: client-safe metadata in `cli-tools.ts`, server-only recipes and helpers in `cli-tools.server.ts`, invariants in `cli-tools.test.ts`. Copy a neighbouring entry in each.

A normal addition needs no UI, API, database, resolver, provider, Function base image or Mothership Shell template edits: those derive from the registries. If a CLI seems to need special-casing there, extend the registry contract generically instead.

## 1. Verify the upstream release

From primary upstream sources, establish: exact version and stable Linux x86-64 artifact URL; SHA-256 (publisher-signed if available, otherwise download and compute it yourself); archive layout and executable paths; noninteractive, credential-free verification commands (normally `--version`) for every executable; PATH entries under `/opt/sim-cli`; E2B and Daytona compatibility (default to both only when the same recipe works on both).

With no version named, pick the current stable release, never a prerelease or a version from an unverified secondary source, and state it. Never put credentials, tokens or login commands in a recipe or build log: authentication is runtime-only.

## 2. ID and upgrades

IDs are `<tool>@<version>-r<revision>` (`-r1` for a new version, `-r2`… for a recipe-only change). Never mutate or delete an existing ID or recipe: persisted sandboxes must keep resolving to the bytes they selected, and the image hash (ID, revision, SHA-256) is only reproducible because old entries stay.

On the first upgrade of a tool family, add a generic retirement flag to `SandboxCliToolMetadata` (type, selector, contract) so the old ID stays resolvable but unselectable and both versions cannot be selected together. Fix that at the registry boundary, never per CLI, and never install two versions exposing the same executable. Add a regression test that the old ID resolves but is not selectable.

## 3. Metadata and recipe

- Metadata: unique selectable `label`, concise `description`, an existing `category` (a new one only if none fits, with at least one selectable entry), and executable/vendor aliases in `searchTerms`.
- Recipe: the narrowest helper (`defineBinaryRecipe`, `defineTarGzipRecipe`/`defineZipRecipe`, `defineVerifiedRecipe`; a direct typed entry only when none fits). Deterministic install into `/opt/sim-cli` with quoted fixed paths and temp cleanup. Commands run as root at image build and runtime provisioning.
- Verification proves the command is discoverable through `sandboxCliEnvironment`; it never authenticates or contacts an account.
- A new artifact host goes into `officialHosts` in `cli-tools.test.ts` as its exact official hostname: that edit is a supply-chain review, not a way to silence the test.

## 4. Validate

Add tests only for new behavior (a multi-executable recipe, custom PATH, restricted provider, important search aliases). An opt-in credentialed smoke test reads test-only env vars, skips by default, and tears the sandbox down. Never commit artifacts or credentials.

Run `bun run --cwd apps/sim test lib/execution/remote-sandbox 'app/workspace/[workspaceId]/settings/components/sandboxes/utils.test.ts'`. For a new recipe, also run its install and every verification command in a real E2B or Daytona sandbox when credentials allow; otherwise say only registry/unit validation ran.
