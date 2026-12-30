# Proving Effect Labels with a Dry Run

Rules for the last step of Declaring the effect in `../SKILL.md`.

- Prove the labels with a dry run, against a test account or test resource (a `read` runs for real,
  so a write mislabelled `read` is sent): put the block in a workflow and run
  `sim workflows run <workflowId> --dry --input '{…}'`. Each `write` call must appear in the result's
  `sideEffects.stubbed` with the request you expect (an HTTP tool's `method`, `url` and `body`, or an
  in-process operation's input, credentials redacted), and each `read` must run for real and return
  live data; a read listed there is labelled `write`, unless its entry has `reason: "placeholder"`
  (it would have sent a stubbed write's placeholder id, so give it a real id) or
  `reason: "mcp-read-only"` (an MCP server's tool, not a Sim tool). A write missing
  from `stubbed` may not have been reached (an untaken branch, or a block answered by `--mock`),
  so first confirm its block ran in the trace: a reached write is absent only when its block was
  `--allow`ed and sent it for real, or when the tool's `readsWhen(params)` is true for that call (a
  `write` tool sends such a call like a read), so a reached, unallowed write missing from `stubbed`
  whose `readsWhen` is false or absent is labelled `read`. `stubbed` keeps at most
  50 entries and counts the rest in `sideEffects.omitted.stubbed`, so a write past the cap is
  counted, not missing: test one tool per run, or few enough to fit. An entry's `request` is `null`
  when the run cannot vouch that no secret remains in it, or cannot build it once secrets are
  masked (a URL that is wholly a secret); then check the tool label alone and compare the request
  fields only on entries that carry one.
- A dry run answers a `write` with a sample of its `outputs`. When downstream blocks read output the
  request alone determines (a table write's `row.data`, a file write's requested name), declare a
  pure `dryRunOutput(params)` returning just those fields; it gets params with secrets masked. It is
  laid over the sample by the declared schema: field by field where an output declares `properties`,
  item by item where an array declares `items` (undeclared fields are dropped), and whole anywhere
  else, so return an undeclared shape (a `json` row) complete, with placeholders for what the request
  cannot know. Never guess at what the provider or stored state would add (a collision suffix on a
  file name, an id, a key resolved to an id, a default the provider picks): an id it would assign is
  `dryRunId(kind, n)` from `@/tools/dry-run` (`dry_run_record_1`), and anything else is left out so
  the sample stands. When the request builder normalises a param (parses a JSON string, builds rows
  from objects), move that into a named helper the `body`/`operation.input` and the hook both call
  (`appendSheetRows`, `parseHubSpotProperties`); never re-derive the request in the hook. Echoing a
  secret is safe only because params arrive masked: never read credentials from anywhere else.
