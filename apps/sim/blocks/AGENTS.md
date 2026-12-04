# Blocks Scope

Applies to block definitions under `apps/sim/blocks/**`. Build a new block with the `/add-block` skill; hard rules shared with tools and triggers (subblock ids, canonical file pairs, option lists, BlockMeta) are in `.claude/rules/sim-integrations.md`.

Exemplars: `apps/sim/blocks/blocks/google_tasks.ts` (browser OAuth, canonical selector pairs) and `apps/sim/blocks/blocks/higgsfield.ts` (saved token credential, wand-assisted JSON input).

## Subblocks and wiring

- Every required tool param has a subBlock shown under the same operations, and its `condition` lists every operation that uses it. A new tool's outputs go into the block's `outputs`, and new param ids into `inputs`.
- Match the subBlock type to the param: `dropdown` for enums, `switch` for booleans (a Yes/No dropdown only when the tool needs an "unset" state), `long-input` for long text.
- Every `short-input`, `long-input`, `code`, and selector has a `placeholder`: secrets read `Enter your API key`, free text names what to type, formatted values show the shape (`2023-01-01T00:00:00Z`), and an optional field with a server default names it (`Defaults to the database region`).
- Rarely filled optional fields (pagination tokens, time ranges, sort, limits, reply settings) go `mode: 'advanced'`; required and commonly filled fields never do.
- Put `wandConfig` on fields that are hard to type (timestamps with `generationType: 'timestamp'`, JSON, ID lists, query strings); end the prompt with `Return ONLY the <format>`.
- Prefer tool ids as operation option ids so `tools.config.tool` is `(params) => params.operation`.
- Block outputs cover the key fields of every tool, with `condition` for operation-specific ones. Declare `properties` on a `json` output (and `items` on an `array`) when the shape is known; block outputs have no `optional`.

## Canvas sentences

A block's card replaces its label/value rows with one line of prose, declared under `canvasPresentation.sentences` (`byOperation` keyed by operation option id, or `default`). Validate with `bun run apps/sim/scripts/check-canvas-sentences.ts --block=<type>`, for every registry type the file exports: a spread V-block inherits `canvasPresentation`, which is wrong when its operation dropdown differs.

Start from the spec, which resolves the fields each operation can show and every canonical group:

```bash
bun run apps/sim/scripts/canvas-sentence-spec.ts --block=slack --pretty
```

When `hasCatalogEntry` is `false`, read `apps/sim/tools/{name}/*.ts` for each operation's meaning (the `enrichment` block's prose is on each `EnrichmentConfig` `description`). For intent a tool description does not settle, read the `MANUAL-CONTENT-START:intro` in `apps/docs/content/docs/integrations/{service}.mdx`.

### What to write

- `core: true` clauses always render (the field's noun when empty); the rest appear once filled. Mark what the sentence is *about*, not every clause, or a configured card becomes a wall of placeholders.
- If an empty id means "all" ("Leave empty to list all"), don't make it core; write copy true both ways: `['Read contacts', { text: 'matching', field: 'contactId' }]`.
- The validator can't catch this one: if dropping an optional clause changes the action (`Remove user ⟨id⟩` vs removing from a group, `Delete records from ⟨index⟩`), mark that clause core.
- Imperative, leading with the verb and ending on the value: `List channels`, not `Channels`; never repeat the service name the header already shows.
- One clause per fact, most important first: the card is 250px wide and wraps at about two lines. At most three chips, two read best; an operation with nothing worth showing is a literal (`['List all channels']`).
- Sentence case, no trailing period, drop articles you can (`Read schema of`).
- A chip renders a dropdown's label, so it is a noun, never the verb: `Set thread ⟨id⟩ to ⟨Archive⟩`, not `Apply ⟨Archive⟩ to thread ⟨id⟩`.
- A `field` array also covers alternates that are not a canonical pair (a channel *or* a DM id); first available wins.
- Set `canvasNoun` on a subblock whose title can't be read mid-sentence rather than working around it in the copy.
- Dropdowns with a default are a judgement call: `level` defaulting to `All` spends a chip to say nothing.
- Seed the operation dropdown with the operation a user most likely wants: a read, not a mutation.

### Trigger cards and titles

- Usually omit `triggerSentences`: the card derives `Run on <trigger name>`. Declare one only when the configuration is the meaning (Schedule's frequency). A trigger sentence names what starts the run (`Run on an email arriving in ⟨INBOX⟩`), not the action.
- `defaultTitle` is the block's name minus any "(Legacy)" suffix. Don't add `typeLabel` or `operationSubBlockId` in a sentence change: they alter titles of existing workflows.

### Worked example

```ts
canvasPresentation: {
  defaultTitle: 'Table',
  sentences: {
    byOperation: {
      query_rows: [
        { text: 'Query rows from', field: ['tableSelector', 'manualTableId'], core: true },
        { text: ', where', field: ['filterBuilder', 'filter'] },
        { text: ', up to', field: 'limit', after: 'rows' },
      ],
      get_schema: [
        { text: 'Read schema of', field: ['tableSelector', 'manualTableId'], core: true },
      ],
    },
  },
}
```

Renders `Query rows from ⟨orders⟩, where ⟨status = open⟩, up to ⟨100⟩ rows`, shortens to `Query rows from ⟨orders⟩`, and reads `Query rows from ⟨a table⟩` on an untouched card.
