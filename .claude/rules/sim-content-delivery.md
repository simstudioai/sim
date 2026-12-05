---
description: How stored content (workspace files, run files, knowledge, table rows) reaches Chat's model, and the per-path policy. Read before changing a use case, route or Chat surface that returns such content.
paths:
  - "apps/sim/lib/core/application/**"
  - "apps/sim/lib/mothership/content-delivery/**"
  - "apps/sim/lib/workspace-files/application/**"
  - "apps/sim/lib/knowledge/application/**"
  - "apps/sim/lib/table/application/**"
  - "apps/sim/lib/workflows/application/**"
  - "apps/sim/lib/mothership/chat/application/**"
  - "apps/sim/lib/**/application/operations.ts"
  - "apps/sim/lib/mothership/agent-cli/**"
  - "apps/sim/lib/mothership/tools/**"
  - "apps/sim/app/api/v2/**"
---

# Content Delivery to Chat

Content derived from a provenance-bearing store (workspace files and versions, run files, knowledge documents and chunks, table rows) reaches Chat's model only after each item it came from is admitted by the gate of the surface it leaves through. "Derived" covers bytes, text, excerpts, chunks, cells, previews, base64, archives, rendered or compiled output, error text quoting content, and public links. Counts, ordering, and match locations are ordinary metadata: the boundary protects literal secret values, not inference. Intentional human uploads aren't scanned.

Only Copilot principals (`delegated`/`organization_delegated`/`resource_delegated` with `serviceId: 'copilot'`) are classified; every other caller (UI, API keys, MCP, executor) sees byte-identical results. The primitive and its gates are documented in `lib/core/application/content-delivery.ts`.

## Rules

- Classify before loading bytes, and exclude refused items per item. Withhold a whole result only when its items can't be separated (one file, one render, one compile).
- Don't reach a store's bytes around a use case for Chat: go through the gated use case, or call `observeContentOutsideModel` and name why.
- Pagination and aggregate totals keep their database meaning even when an item is withheld; never scan unrelated rows or collections to conceal counts.
- A refused requested mount stops code before it runs (otherwise an older file at the same sandbox path would be read). Registry admission commits only when the whole item fits capacity; a refused item must not consume capacity or disable the parent registry.

## Policy

U = `unknown`, E = exact with secret entries, R/C = unrecorded or clean. Each item is decided on its own unless noted.

| Path | U | E | R / C |
|---|---|---|---|
| File download (CLI `files get`) | Delivered once; invocation withheld from the model; workbench copy stays unknown | Opaque: into a chat workbench with entries imported, so output is redacted; refused without one | Delivered |
| File download (run_code proxy) | Refused before bytes enter workbench history | Recorded in workbench history | Delivered |
| Requested mounts | Refused before code executes, listed in `excludedInputs` | Recorded in workbench history | Delivered |
| File text, version text, `files read`, grep | 403 | Redacted (grep redacts before clipping) | Delivered |
| Bulk download zip | Left out, reported in the manifest | Left out (opaque), reported | Included |
| `files search` | Match location kept; preview withheld | Same | Returned |
| File edit (`PATCH` content) | 403 before reading | Diagnostics redacted | Unchanged |
| Public share activation, seeing an existing link | 403 | 403 (a link leaves every gate) | Shares |
| Rendered view, streamed image, inline attachments | Refused | Refused (opaque) | Delivered |
| Doc compile | File read refused | Evidence imported before bytes/errors return | Compiles |
| Run file download | 403 | Redacted | Delivered |
| Run read / execute / resume `base64` | `base64` removed, descriptor kept | Same | Inlined (sync runs only) |
| KB chunks, search, documents, tags | Item dropped (single read: 403) | Redacted | Delivered |
| KB export | Stream fails before refused bytes | Refused (opaque) | Streams with per-source admission |
| Table rows, query, read, `table_selection` | Row dropped (single read: 403) | Redacted | Delivered |
| Row search | Locations without cell values | Same | Returned |
| Table import from a file | Rows stored unknown | Per-cell entries; a row whose coercion rewrote a secret, or whose cells can't be checked, is stored unknown | Exact-empty |
| `tools execute` | Settled result withheld, no automatic retry | Named masking through the registry | Returned |
