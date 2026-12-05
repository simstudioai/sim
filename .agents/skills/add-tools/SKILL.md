---
name: add-tools
description: Create tool configurations for a Sim integration by reading API docs
argument-hint: <service-name> [api-docs-url]
---

# Add Tools

Read the service's API docs (Context7 or WebFetch) first. Per-file tool conventions (response shapes, the operation/request boundary, params, outputs, files) are in `apps/sim/tools/AGENTS.md`, which loads when you edit there; copy structure from its exemplars. One file per operation plus `types.ts` (one params and one response interface per tool) and an `index.ts` barrel.

## Declaring the effect

Every tool declares `effect: 'read' | 'write'`. It is public catalog metadata: Assistant applies its read/write policy by it and agents see it in `sim blocks get`. Labelling a write `read` is the one unsafe mistake, so classify from the provider's documented semantics, never the name alone.

`read` means the call changes nothing outside Sim: no create, update, delete, send, post, trigger, enqueue, consume, or mark-read; no asynchronous provider job or query execution with its own id (a synchronous read-only query is fine); no run, conversation, or history item left in the account; no contact data revealed for credits; no external delivery. Usage billing for the call itself does not count. Everything else is `write`, and so is anything you are unsure of.

- `read`: GET/HEAD reads; POST endpoints the docs define as search, query, list, get, lookup, or verify; LLM, embedding, transcription, TTS, and media calls that leave nothing in the account; queries the server enforces as read-only (a read-only transaction or setting, never a client-side screen).
- `write`: an effect chosen by params (a `method` param, raw SQL or Cypher the server does not restrict, a generic RPC); a GET whose `transformResponse` or `postProcess` writes; a read that consumes or acknowledges (queue receive, mark-as-read); generation, crawls, exports, and research or agent runs that leave a job, asset, or history item; a chat that keeps a conversation; anything that saves to the workspace.
- Contact reveals: an email or phone finder, a person enrichment returning email or phone, and a domain search listing people's emails are `write` even over GET (add a `// tool-effect:` reason). Company lookups, people searches without email or phone, and email verifiers that only spend lookup credits are `read`.
- A factory that builds tools from definitions takes `effect` per definition and passes it through.
- Prove the labels with `sim workflows run <workflowId> --dry` against a test account (a `read` runs for real). Every write must appear in `sideEffects.stubbed` with the request you expect, and every read must return live data. `stubbed` keeps 50 entries, so test one tool per run or few enough to fit. Never pass `--allow` while proving labels: it sends the named block's writes for real. A write missing from `stubbed` is mislabelled only if the trace shows its block ran without `--allow`; a read listed there with `reason: "placeholder"` just needs a real id. A `null` request means the run could not mask secrets in it: check the label alone.

## Resolved Secrets and Provenance Boundaries

Opt-in, never a blanket migration. Act only where the docs or an unambiguous local path prove a field reaches an AI model, and a concrete Sim `{{...}}` resolution path reaches a later model or log boundary. Otherwise leave the field unannotated. Classify each request field:

- **Ordinary provider input** (URLs, domains, ids, control fields, opaque payloads): unchanged, even when the provider is AI-backed.
- **Text a model consumes**: `request.modelInput` or `operation.modelInput` with `mode: 'project'`, selecting exactly the model-visible fields; for nested or JSON-string fields use a shared selector plus `applyProjected`, and check that selecting the rebuilt params reproduces the projection. A serialized param sent straight to the provider is projected before the formatter parses it, without adding a second rejection path.
- **Opaque bytes an operation sends to a model** (audio, image, document): `privateInputPaths` on the project declaration, or `mode: 'private-provenance'` with `inputPaths`. Never select storage keys, paths, or URLs as byte provenance. Call `validateOpaqueModelInputProvenance` and the workspace-file provenance guard before reading or sending bytes.
- **Sim-durable sinks or internal handoffs** (table cells, Agent memory, knowledge documents, workspace files, child-workflow input): `operation.secretProvenance`, validated and persisted at the owning boundary. Rows and files with a `NULL` marker keep legacy behaviour.

Never substitute plaintext secrets, hand-roll provenance envelopes (`executeTool` owns transport and strips private metadata), attach provenance to an external URL, or sanitize arbitrary third-party results. A field that can resolve a secret but doesn't justify tracking (a `file_write` path) is rejected at that ingress. Run the `test-audit` gate and cover: named projection, identical text without provenance, nested and serialized shapes, unchanged ordinary inputs, malformed private metadata failing closed, headerless legacy requests, no private metadata in the public result; for durable sinks also legacy `NULL` markers, exact-empty writes, stale sidecars, and scope isolation.

## Finish

A tool is usable from the UI only once a block wires it (`/add-block`). Before finishing, re-read every tool against the docs: URL, method, auth header, body fields, param types and requiredness, and every output path.
