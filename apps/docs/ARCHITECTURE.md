# Sim docs architecture decisions

Sim owns the content catalog, rendering, navigation, search, and machine interfaces; Next.js prerenders public pages from that catalog. The decisions below are the ones the code does not make obvious.

## Catalog

- One catalog (built by `scripts/compile-content.ts` into `lib/content/`) owns HTML, canonical metadata, heading citations, per-page Markdown, JSON, MCP, and sitemap identity. Page order and labels live only in `meta.json`; never add another page list in a consumer.
- Only navigation metadata and headings reach the client. Document bodies, the full catalog, the compiler, specifications, embedding credentials, and the syntax highlighter never enter a client component (no check covers `apps/docs`). Client islands are limited to navigation, search, tabs, disclosure reveal, clipboard, media viewing, theme choice, and workflow examples; pass rendered server content into them.
- Markdown GET handlers use `dynamic = 'force-static'` because their responses depend only on the build-time catalog; `generateStaticParams` with `dynamicParams = false` makes unknown slugs 404. Search and MCP stay request-time. Cache Components is not enabled; adopting it means migrating these route settings together.
- The aggregate `llms-full.txt` deliberately excludes generated operation bodies; per-operation Markdown is complete. Public contracts and search freshness: `MACHINE_ACCESS.md`.

## Compatibility

`content:verify-compatibility` checks preserved routes, anchors, code fences, and media against `scripts/fixtures/content-baseline.json` and writes `test-results/compatibility.json` (or `DOCS_COMPATIBILITY_REPORT_PATH`). CI does not run it, so run it when you change pages. Never regenerate the fixture from the implementation under test to silence a failure; review intentional public-contract changes explicitly.

Keep the API heading aliases (`authorization`, `parameters-path`, `parameters-query`, `parameters-header`, `parameters-cookie`, `request-body`, `response-body`, `callbacks`) when changing the reference layout.

## Components

Dimensions, tokens, and intentional differences from platform components: `DESIGN_SYSTEM.md`. A new MDX component needs a compiler allowlist entry in `lib/content/compile.ts`, a meaningful serializer in `lib/content/markdown.ts` (tabs and disclosures serialize every panel), and its states in `/design-system`, checked for keyboard, touch, light, and dark.

## Assets and references

Keep platform screenshots and original integration logos in `public/static/` with meaningful alt text, through the shared `Image` component. Workflow fixtures stay data; the shared preview renders the real graph, inspector, and outputs. Request examples are inert: they never execute an API call or accept credentials.

## Review and rollback

Review the compatibility report, the `/design-system` gallery, representative pages, and HTTP/browser reports. Build once without embedding credentials to verify the local search fallback. Production search index publication is a separate deployment step and must pass its freshness check.

Search publication changes `docs_embeddings` separately: before publishing, back up that table and record its paired docs deployment and source revision. Rollback holds queued publishers, restores the paired deployment and index, and checks freshness and citations from the restored source. The workflow neither creates the backup nor can select an older publisher (it checks out current `main`).

The move to `https://sim.ai/docs` needs a coordinated path-aware build and infrastructure cutover: see `DOMAIN_MOVE.md`. The build stays on `docs.sim.ai` until that is verified.
