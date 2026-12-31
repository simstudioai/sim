# Better Auth OAuth resource preservation

`@better-auth/oauth-provider@1.6.27` strips the OAuth `resource` parameter from
its authorization endpoint's query schema. This loses the audience before the
provider signs the consent request and stores the authorization code.

The version-pinned patch adds one optional string field to that schema. It does
not change signature verification, consent, PKCE, token validation, or any other
provider behavior. Sim validates the canonical Search MCP URL at its authorization
and token boundaries, then binds it to the stored opaque tokens after the provider
verifies the code and PKCE.

The PostgreSQL token-route test exercises the native signed-consent flow, including
resource tampering, and verifies issuance, refresh, audience enforcement, and the
existing API OAuth flow. Run it when changing this patch.

Remove this patch when upgrading to a provider version with native authorization
resource preservation. Review its persisted resource model and migrate Sim's
opaque-token audience binding at the same time; preserving the query alone does
not enforce an access token's audience.

# Better Auth Stripe customer field

`@better-auth/stripe@1.6.27` declares the `stripeCustomerId` user field without
`input: false`. The version-pinned patch backports that one-line declaration from
upstream 1.7.16, so only the server assigns the field; no 1.6 release includes it.

The plugin's own `schema` option only renames columns, and plugin fields override
`user.additionalFields`, so neither can declare it.

`apps/sim/lib/auth/stripe-customer-binding.test.ts` exercises the installed plugin.
Remove this patch when upgrading to 1.7.16 or later, and keep the test.

# PostgreSQL driver

`postgres@3.4.11` carries four changes, each applied to the ESM, CommonJS and Cloudflare
entry points.

**Transaction closure.** The driver lets a transaction callback keep using its connection
object after PostgreSQL closes that transaction's session. Resuming the callback can crash on a
null socket or execute statements on a replacement session outside the transaction. The patch
carries the guard from [upstream PR #1155](https://github.com/porsager/postgres/pull/1155): it
records the closure in `begin()` and rejects later queries from that scope, including its
implicit COMMIT/ROLLBACK, before they reach the connection or pool.

This is required for cumulative billing's server-enforced holder deadline:
PostgreSQL 17+ uses `transaction_timeout`; older supported servers use
`idle_in_transaction_session_timeout` alongside the statement timeout. Both release
a stalled idle holder; the older fallback limits each idle interval and statement,
not the total elapsed transaction time.
`apps/sim/lib/billing/core/usage-log.integration.ts` tests real ESM/CommonJS driver
closure and reconnection, rollback after billing INSERT/UPDATE, and exact retry
accounting. CI runs it against PostgreSQL 17 and 16. Set `TEST_DATABASE_URL` to a
disposable local PostgreSQL 15+ database and run
`bun run --cwd apps/sim test --mode integration lib/billing/core/usage-log.integration.ts`.

**Ended transactions.** Once a transaction's or savepoint's callback settles, a query issued
through its `sql`, such as from a `Promise.all` branch still running after a sibling failed or
from a handle kept after commit, rejects with `UNSAFE_TRANSACTION`. Unpatched, it ran on the
released connection outside the transaction, so a write meant to roll back committed. Its own
COMMIT or ROLLBACK still goes through. postgres.js 4.0 does the same, with the same error.
`packages/db/ended-transactions.integration.ts` covers it.

**One round trip per query.** With `describe_unsafe: false` (set only on Sim's own pools in
`packages/db/db.ts`), an unprepared `unsafe()` query, which is how drizzle runs every query, is
sent with its parameters in one round trip instead of being described first. A query that binds
an array whose element type the driver can't tell is still described, so the array is encoded
for the server's type. The option defaults to `true`, the unpatched behaviour, so the client for
customers' own databases is unchanged.

**Clean connection state.** After a query fails partway through its rows, is cancelled, or loses
its connection, the next query on that connection starts with an empty result, and a cancelled
query is skipped only once it has been answered. Unpatched, a later query could receive another
query's rows. `packages/db/unprepared-queries.integration.ts` covers these.

Remove each change when the pinned driver includes it, keeping its tests. postgres.js 4.0
includes the transaction closure and ended-transaction behaviour, but also changes how
parameters are typed, so moving to it is a migration of its own.

# Drizzle development push policy

`drizzle-kit@0.31.11` prompts when it sees both additions and removals, even with
`--force`. Its PostgreSQL push path also catches errors and exits successfully,
which lets post-push work run against a schema that was not applied.

The pinned CLI patch adds an opt-in create/drop policy to the existing rename
resolvers and makes PostgreSQL push failures and cancellations return nonzero.
`packages/db/scripts/push.ts` enables the policy only in its Drizzle subprocess
using `SIM_DB_PUSH_RENAME_MODE=create`. `--interactive-renames` selects the native
chooser and requires a terminal. Normal migration generation keeps its rename
prompts. Data-loss confirmations, table filters, and generated SQL remain owned
by Drizzle; `--force` still controls data-loss approval. Introspection changes in
one place: PostgreSQL unique constraints read their columns from
`key_column_usage` in ordinal order, so a composite unique constraint is compared
by its own columns in declared order.

The same policy answers Drizzle's prompt to truncate a populated table before
adding a unique constraint with its non-destructive choice: the constraint is
added without truncating, and duplicate rows fail the push. Drizzle also adds
PostgreSQL unique constraints after the foreign keys of the same diff, so a
composite foreign key that references a new unique constraint on an existing
table (the folder ownership keys) always fails. The patch adds unique
constraints right after new columns, before every foreign key, for push and
generated migrations alike; a unique constraint never depends on a foreign key.

`packages/db/scripts/push.test.ts` covers argument forwarding and stopping before
reconciliation on failure. `packages/db/scripts/push.integration.ts` exercises
the installed CLI against PostgreSQL, including multiple column changes, table
and enum replacement, schema replacement, preservation of the excluded script
ledger, database errors, and a composite foreign key on a new unique constraint of
a populated table. Set `TEST_DATABASE_URL` to a disposable local
PostgreSQL database and run these tests with
`bun run --cwd packages/db test --mode integration`.

Remove the patch when Drizzle provides an explicit noninteractive create/drop
policy and propagates push failures. Keep Drizzle pinned until the replacement
passes these regression tests.

# Word line spacing

`docx-preview@0.4.1` reads a `w:spacing` that has a `w:line` but no `w:lineRule` as an exact
height. ECMA-376 gives `lineRule` the default `auto`, and most Word files rely on it: text
larger than that height then overlaps when it wraps.

For `auto` it also multiplies the font size, while Word multiplies the height of the font's own
line. CSS cannot multiply that height, so the patch scales by 1.15, the ratio of Arial and Times
New Roman. Other common Office fonts are between 1.13 and 1.22.

The version-pinned patch changes the ESM and CommonJS builds. The minified
builds are not used or patched. The parsed document no longer says whether a rule was there, so
this cannot be corrected after parsing.

`apps/sim/app/workspace/[workspaceId]/files/components/file-viewer/render-docx.test.ts`
exercises the installed package. Remove this patch when an upstream release does both, and keep
the test.

# Word fields, title pages, header rows and VML shapes

The same `docx-preview@0.4.1` patch fixes four parsing and rendering gaps that the viewer cannot
correct from outside the package:

- A `w:fldSimple` is a child of a paragraph, but the parser reads it only inside a run, so a
  paragraph-level one (python-docx writes `PAGE` this way) is dropped with its result. The patch
  parses it with its runs, and renders those runs. The viewer then replaces page-number fields.
- A section with `w:titlePg` and no first-page header or footer falls back to the default one on
  its first page. Word leaves that page without one, so the patch does too.
- `w:tblHeader` without `w:val` is read as off. ECMA-376 makes an absent value on, so header rows
  are found and the viewer repeats them on each page a table runs onto.
- A VML shape is sized in the next animation frame from its bounding box. The viewer's layout
  draft is off the page by then, so its box is empty, and a shape drawn above or left of its origin
  gets a negative size, which the browser reports as an error. The patch skips shapes that are no
  longer attached and sizes the rest no smaller than zero.

The tests under "page numbers of a document" and "headers of a document", and "split a table
between rows and repeat its header rows", in `render-docx.test.ts` exercise the first three. jsdom
cannot lay out SVG, so the VML change is checked in a browser. Remove each change when an upstream
release makes it, and keep the tests.

# ECharts rich-text tooltip fonts

`echarts@6.1.0` omits the configured font from its rich-text tooltip container
and the font family from generated name/value tokens. Custom formatter strings
therefore use the renderer's default font, and built-in tooltips lose the app's
font family. The patch applies the configured font and line height to the
container and preserves the family/style on generated tokens, so sizing and
drawing use the same typography. Authored font overrides still take precedence.

The patch covers the package's ESM source entry point and its full CommonJS and
ESM bundles. Sim uses the ESM source entry point; the optional common/simple and
minified distributions are not used or patched. It keeps tooltips in canvas
rich-text mode, preserving the chart document's untrusted-markup boundary.

`apps/sim/lib/charts/tooltip.test.ts` exercises actual ECharts tooltip rendering,
font overrides, generated tokens, and box sizing. Remove this patch when an
upstream release provides equivalent font handling and these tests pass.

# Mermaid event model text

`mermaid@11.16.1` sanitizes the text of an `eventmodeling` box, then replaces its spaces and adds
line breaks, and writes the result into the live document. Those edits can break a tag apart, so
an attribute's value becomes markup. The SVG Mermaid returns is sanitized, but only after that.

The version-pinned patch sanitizes the text where it is written, as Mermaid's other diagrams do.
It changes the ESM build that the package exports; the bundled and minified builds are not used or
patched.

`apps/sim/app/workspace/[workspaceId]/files/components/file-viewer/mermaid-live-document.test.tsx`
exercises the installed package. Remove this patch when upgrading to a release that
sanitizes last or draws this text without HTML, and keep the test.

# Next.js application Vary preservation

`next@16.5.3` replaces application `Vary` values when the Node App Page handler
sets its router cache dimensions. The docs proxy's `Vary: Accept` therefore
vanishes from the final HTML response, allowing downstream caches to confuse
HTML with negotiated Markdown.

The pinned patch applies the merging semantics of [upstream PR #98104](https://github.com/vercel/next.js/pull/98104)
at Next's native Node outgoing-header merger, which is used before the bundled
App Page handler. Both published CommonJS and ESM entry points preserve existing
Vary fields and add later fields without case-sensitive duplicates. Wildcards
remain intact, and native header validation still rejects invalid values.

Vary writes become cumulative across Node server responses in both the docs and
Sim workspaces; explicit header removal, cookie handling, other headers, router
selection, cache lifetimes, and authentication are unchanged. Edge SSR and direct
handlers outside Next's Node server are outside this patch's scope.

The `docs-negotiation` CI workflow builds and serves the actual docs,
then runs `apps/docs/scripts/test-negotiation-e2e.ts`. Its HTTP checks verify
HTML → Markdown → HTML at one URL, `Vary: Accept` on both representations, and
preservation of Next's router dimensions. It uploads a JSON report and server
log. The HTML checks fail with the unpatched dependency even when the proxy
already sets `Vary: Accept`. `test:headers:e2e` exercises the actual CommonJS and
ESM mergers over loopback HTTP for string/array fields, mixed casing, wildcards,
invalid values, other-header replacement, and middleware cookies. Its checks
fail independently when the merge or validation guard is removed. CI uploads
both reports.

To repeat against a running production docs server:

```bash
DOCS_E2E_BASE_URL=http://127.0.0.1:3001 \
DOCS_NEGOTIATION_REPORT_PATH=/tmp/docs-negotiation.json \
bun run --cwd apps/docs test:negotiation:e2e
```

Remove the patch when upgrading to a release with equivalent Vary preservation,
and retain the HTTP regression check.

# Zod collection size bounds

`zod@4.3.6` runs an array's `.max()`/`.length()` (and a set's or map's `.max()`/`.size()`)
only after it has parsed every element, so a small body against a bounded schema builds an
issue per malformed element before the bound is reported. An unauthenticated request to the
public chat endpoint can turn under a megabyte of JSON into gigabytes of issues
(GHSA-mrhx-c7xc-m3w5).

The version-pinned patch backports the leading size gate from
[upstream PR #6652](https://github.com/colinhacks/zod/pull/6652), released in 4.6.6, to the
ESM and CommonJS builds. A container larger than its leading upper bound skips its elements
and returns unchanged; its own size check then reports the single `too_big` issue. Any input
within its bounds parses exactly as before. The bound check is skipped, as upstream, for
`skipChecks` and backward (encode) parses.

Zod 4.6 is not a drop-in upgrade: it rejects absent `unknown`/`any` object keys, requires
seconds in ISO datetimes, and emits root `$ref` JSON Schema for schemas with an `id`.
`@trigger.dev/core`, which the root override puts on this zod, relies on the first.
Remove this patch when upgrading zod to 4.6.6 or later.
