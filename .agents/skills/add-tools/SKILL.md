---
name: add-tools
description: Create tool configurations for a Sim integration by reading API docs
argument-hint: <service-name> [api-docs-url]
---

# Add Tools Skill

Read the service's API documentation (Context7 or WebFetch), then create the tools directory and properly typed tool configurations.

## Hard Rule: No Guessed Response Schemas

If the docs do not clearly show the response JSON for a tool, you MUST tell the user exactly which outputs are unknown and stop short of guessing.

- Do NOT invent response field names
- Do NOT infer nested paths from nearby endpoints
- Do NOT guess array item shapes
- Do NOT write `transformResponse` against unverified payloads

If the response shape is unknown, do one of these instead:
1. Ask the user for sample responses
2. Ask the user for test credentials so you can verify live responses
3. Implement only the endpoints whose outputs are documented
4. Leave the tool unimplemented and explicitly say why

## Directory Structure

Create files in `apps/sim/tools/{service}/`:
```
tools/{service}/
├── index.ts      # Barrel export
├── types.ts      # Parameter & response types
└── {action}.ts   # Individual tool files (one per operation)
```

## Tool Configuration Structure

### Choose the execution boundary first

Every tool must use exactly one of these configurations:

- **In-process operation (preferred):** use `InternalToolConfig` when the executor and the
  implementation run in the same Sim process/trust/runtime plane. Materialize typed
  `operation.input`, implement the handler under `apps/sim/lib/internal/{service}/execute-tool.ts`,
  and register every tool ID in `apps/sim/lib/internal/tool-operations/registry.server.ts`.
- **External provider request:** use `ToolConfig.request` only when the URL is an absolute external
  HTTP(S) provider endpoint.

Never set a tool URL to `/api/...`, construct an absolute URL back to Sim, declare
`request.internal`, add a `directExecution` property (it fails `bun run check:tool-request-boundary`), import a route module, or create an API route merely to normalize files,
authorize access, or reuse server code. A real browser/API route may remain as a thin adapter, but
the route and the tool must call the same operation directly. A true cross-process/capability
boundary uses an explicit server client and is not disguised as a tool self-hop.

For protected Sim resources, the internal handler calls the domain's authorized application use
case with trusted execution context; use the `migrate-application-operation` skill.

### External provider request

Use this structure only for an absolute external provider API:

```typescript illustrative
import type {
  {ServiceName}{Action}Params,
  {ServiceName}{Action}Response,
} from '@/tools/{service}/types'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const {serviceName}{Action}Tool: ToolConfig<
  {ServiceName}{Action}Params,
  {ServiceName}{Action}Response
> = {
  id: '{service}_{action}',           // snake_case, matches tool name
  name: '{Service} {Action}',         // Human readable
  description: 'Brief description',   // One sentence
  version: '1.0.0',
  effect: 'write',                    // 'read' only if it changes nothing outside Sim (see Declaring the effect)
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT, // matches the API's error body (see Error messages)

  // Required whenever the tool takes a saved credential — browser OAuth or service account
  oauth: {
    required: true,
    provider: '{service}',            // Must match the service id in OAUTH_PROVIDERS
    // credentialKind: 'service-account', // service-account-only integrations
  },
  // A token credential (API key, PAT, token + host) instead uses the service's shared policy from
  // tools/shared/saved-credentials.ts, built with tokenCredentialOAuth('{service}', { apiKey:
  // 'accessToken' }). Its keys are the tool's own token/host/account params, which the executor
  // fills after authorizing the credential.

  params: {
    // Hidden params (system-injected, e.g. the OAuth accessToken)
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token',
    },
    // User-only params (credentials, api key, IDs user must provide)
    someId: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'The ID of the resource',
    },
    // User-or-LLM params (everything else, can be provided by user OR computed by LLM)
    query: {
      type: 'string',
      required: false,                // Use false for optional
      visibility: 'user-or-llm',
      description: 'Search query',
    },
  },

  request: {
    url: (params) =>
      `https://api.service.com/v1/resource/${safeUrlPathSegment(params.someId, 'someId')}`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      // Request body - only for POST/PUT/PATCH
      // Trim ID fields to prevent copy-paste whitespace errors:
      // userId: params.userId?.trim(),
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        // Map API response to output
        // Use ?? null for nullable fields
        // Use ?? [] for optional arrays
      },
    }
  },

  outputs: {
    // Define each output field
  },
}
```

### In-process operation

Before writing an `InternalToolConfig` tool, read `references/in-process-operation.md`: it has the config template and the contract the registered handler must meet (typed `request.input`, trusted `request.context` only, forwarded `request.signal`, no URL or fetch fallback).

## Declaring the effect

Every tool declares `effect: 'read' | 'write'` (required by `ToolConfig`, so type-check fails a tool
without one). It is public catalog metadata: Assistant applies its read or write policy by it, and
`sim blocks get` and `sim workflows source params` show it to agents.
Labelling a write `read` is the one unsafe mistake, so classify from the provider's documented
semantics, never the name alone.

`read` means the call changes nothing outside Sim: no create, update, delete, send, post, trigger,
enqueue, consume, or mark-read; starts no asynchronous provider job or query execution (one with its own id that
can keep running), even a short-lived one; a synchronous read-only query is fine; leaves no run, conversation, history item, or other resource in an account; no contact data revealed for credits; no external delivery. Usage billing for the call
itself does not count. `write` is anything else.

**Contact reveals:** revealing a person's contact data (email, phone) for credits is `write`: an
email or phone finder, a person enrichment that returns an email or phone, and a domain search that
lists people's emails are `write` even over GET (carry `// tool-effect:`). Company/firmographic
lookups and verifications that only spend lookup credits are `read`: a company enrichment, a people
search that returns no email or phone, and an email verifier.

- `read`: GET/HEAD reads, and POST endpoints the docs define as search, query, list, get, lookup, or
  verify; LLM, embedding, transcription, TTS, and media-generation calls that leave nothing in the
  provider account; queries the server enforces as read-only (a read-only transaction or setting,
  never a client-side screen alone).
- `write`: an effect that depends on the params (a `method` param or function-valued
  `request.method` that can pick PUT/PATCH/DELETE or a mutating POST, raw SQL or Cypher the server
  does not restrict to reads, a generic RPC or command); a GET whose `transformResponse` or
  `postProcess` then writes; a read that consumes or acknowledges (a queue receive, mark-as-read);
  media generation, transcription, crawls, exports, and research or agent runs that leave a job,
  run, asset, or history item in the provider account; a chat that keeps a conversation; a reveal
  or enrichment that creates a resource or delivers to a webhook; anything that saves to the
  workspace. When unsure, `write`.
- PUT/PATCH/DELETE are `write`. A static GET/HEAD labelled `write`, or PUT/PATCH/DELETE labelled
  `read`, fails the audit unless the `effect` line carries `// tool-effect: <reason>` on one of the
  two lines above it; use it only for a genuine exception such as a GET that writes in `postProcess`.
- A factory that builds tools from definitions takes `effect` per definition and passes it through.
- Prove the labels with a dry run, against a test account or test resource (a `read` runs for real,
  so a write mislabelled `read` is sent): put the block in a workflow and run
  `sim workflows run <workflowId> --dry --input '{…}'`. Each `write` call must appear in the result's
  `sideEffects.stubbed` with the request you expect (an HTTP tool's `method`, `url` and `body`, or an
  in-process operation's input, credentials redacted), and each `read` must run for real and return
  live data; a read listed there is labelled `write`, unless its entry has `reason: "placeholder"`
  (it would have sent a stubbed write's placeholder id, so give it a real id). A write missing
  from `stubbed` may not have been reached (an untaken branch, or a block answered by `--mock`),
  so first confirm its block ran in the trace: a reached write is absent only when its block was
  `--allow`ed and sent it for real, so a reached, unallowed write missing from `stubbed` is
  labelled `read`. `stubbed` keeps at most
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

## Critical Rules for Parameters

### Visibility Options
- `'hidden'` - System-injected (OAuth tokens, internal params). User never sees.
- `'user-only'` - User must provide (credentials, api keys, account-specific IDs)
- `'user-or-llm'` - User provides OR LLM can compute (search queries, content, filters, most fall into this category)
- `'llm-only'` - Computed by the LLM only; never shown as a user field

A tool with a `credential` or `oauthCredential` param must declare `oauth: { required: true, provider }`, service-account-only integrations included: without it, token resolution rejects every credential at run time, and `bun run check:tool-param-reachability` fails.

A required `'hidden'` param needs an `oauth` declaration or `hosting.apiKeyParam` to supply it (`bun run check:tool-param-reachability`).

A declared `timeout` param is an ordinary tool input — put it in the request body or URL yourself if the provider expects it; it becomes Sim's millisecond request deadline only when the tool sets `timeoutParamIsDeadline: true` (e.g. `http_request`). A `method` param on a tool with a fixed `request.method` would be sent as the HTTP verb, so the same audit rejects it.

### Parameter Types
- `'string'` - Text values
- `'number'` - Numeric values
- `'boolean'` - True/false
- `'json'` - Complex objects (NOT 'object', use 'json')
- `'file'` - Single file
- `'file[]'` - Multiple files

### Required vs Optional
- Always explicitly set `required: true` or `required: false`
- Optional params should have `required: false`

## Resolved Secrets and Provenance Boundaries

Classify every request field before implementing the tool.

This is opt-in, not a blanket integration migration. Add a model-input declaration only when the
service's official documentation or an unambiguous local execution path proves that the exact
field is consumed by an AI model. If that cannot be established, preserve existing tool behavior
and leave the field unannotated.

Before implementing a field an AI model reads, or a tool that writes to Sim-owned storage (tables, Agent memory, knowledge documents, workspace files) or hands off to another workflow, read `references/resolved-secrets.md`: it has the rule for each field class (model-visible text, serialized model content, opaque in-process model input, Sim-owned durable storage or internal handoff), the hard rules, and the risks the tests must cover. In short:

- An ordinary provider/API field (URL, domain, resource ID, control field, opaque payload) stays unchanged and unannotated, even when the provider is AI-backed.
- Text or structured content proven to be consumed by an AI model is declared with `mode: 'project'` on `request.modelInput` (external) or `operation.modelInput` (in-process).
- Opaque model bytes owned by an in-process operation (audio, image, video, document) use `privateInputPaths` or `mode: 'private-provenance'`, and the operation calls `validateOpaqueModelInputProvenance` before downloading or sending them to the model.
- A value written to tables, Agent memory, knowledge documents, workspace files or child-workflow input carries `operation.secretProvenance` only when it has a concrete Sim `{{...}}` resolution path and can later reach a model or log boundary; persistence alone is not a reason. Keep the legacy behavior for rows/files whose provenance marker is `NULL`.
- Never substitute secret plaintext into source, serialize plaintext provenance, hand-roll provenance headers/envelopes, attach private provenance to an external URL, or sanitize arbitrary third-party tool results.

## Critical Rules for Outputs

### File Downloads and Generated Files

Before writing a tool that downloads, returns, or generates files (an internal operation's file result, `request.responseType: 'binary'`, attachment downloads in `transformResponse`, or a transform that receives a stored `UserFile`), read `references/file-outputs.md`. Never serialize file bytes as base64 JSON: the executor's 10 MiB response cap runs before file postprocessing.

### Output Types
- `'string'`, `'number'`, `'boolean'` - Primitives
- `'json'` - Complex objects (use this, NOT 'object')
- `'array'` - Arrays with `items` property
- `'object'` - Objects with `properties` property
- `'file'` / `'file[]'` - Stored files; the executor persists them (see `references/file-outputs.md`)

### Nullable and Optional Outputs
A field the API documents as `T | null`, which `transformResponse` maps with `?? null`, gets
`nullable: true`: the workflow-code catalog reads it to tell callers the value can be `null`
(`lib/workflows/code/catalog/project.ts`). `optional: true` is only for a field the response may omit.
```typescript
closedAt: {
  type: 'string',
  description: 'When the issue was closed',
  nullable: true,
},
```

### Typed JSON Outputs

When using `type: 'json'` and you know the object shape in advance, **always define the inner structure** using `properties` so downstream consumers know what fields are available; for arrays of objects, define the item structure under `items`. Only use bare `type: 'json'` without `properties` when the shape is truly dynamic. Unknown is not the same as dynamic — see the Hard Rule above.

## Critical Rules for transformResponse

- Use `?? null` for fields that may be undefined, and `?? []` for optional arrays.
- Never output a raw JSON dump (`output: { data: data }`); extract meaningful fields, grouping related ones (for example `metadata: { createdAt, updatedAt }`).

For BAD/GOOD code of each rule, see `references/output-examples.md`.

## Error messages

Set `errorExtractor` to the `ErrorExtractorId` from `@/tools/error-extractors` whose shape matches the
API's documented error body: `NESTED_ERROR_OBJECT` for `{ error: { message } }` or `{ error: '…' }`,
`STANDARD_MESSAGE` for `{ message }`, `OAUTH_ERROR_DESCRIPTION` for `{ error_description }`. Without
one, every non-`explicitOnly` extractor is tried in order and can pick the wrong field. If none fits,
add an entry and its id as the file header describes; if the provider echoes the credential in error
bodies, give the entry a `redactData` (PitchBook) so it is not kept on `output.data`.

## Types File Pattern

Create `types.ts` with interfaces for all params and responses:

```typescript
import type { ToolResponse } from '@/tools/types'

// Parameter interfaces
export interface {Service}{Action}Params {
  accessToken: string
  requiredField: string
  optionalField?: string
}

// Response interfaces (extend ToolResponse)
export interface {Service}{Action}Response extends ToolResponse {
  output: {
    field1: string
    field2: number
    optionalField?: string | null
  }
}
```

Each response interface is imported by its tool's config: `ToolConfig<Params, Response>` for an external API, `InternalToolConfig<Params, Response>` for in-process work. Never add an umbrella `{Service}Response` union of them: nothing imports it.

## Index.ts Barrel Export Pattern

```typescript illustrative
// Export all tools
export { serviceTool1 } from './{action1}'
export { serviceTool2 } from './{action2}'

// Export types (a barrel is the one place a relative re-export of siblings is allowed)
export * from './types'
```

## Registering Tools

After creating tools:
1. Import tools in `apps/sim/tools/registry.ts`
2. Add to the `tools` object with snake_case keys (alphabetically):
```typescript illustrative
import { serviceActionTool } from '@/tools/{service}'

export const tools = {
  // ... existing tools ...
  {service}_{action}: serviceActionTool,
}
```

3. Regenerate the tool metadata artifacts:

```bash
bun run generate:tool-metadata
```

Client code reads a tool's `params`/`outputs` from generated metadata rather than
importing the registry, so a tool you add, change or remove is invisible to the UI until
these are regenerated — and CI fails on stale artifacts. Commit the result. See
`.agents/skills/tool-registry-boundary/SKILL.md`.

## Wiring Tools into the Block (Required)

After registering in `tools/registry.ts`, also update the block definition at `apps/sim/blocks/blocks/{service}.ts`: a tool is usable from the UI only once the block wires it. Read `references/block-wiring.md` and follow its seven steps and checklist (`tools.access`, operation dropdown, subBlocks, `tools.config.tool`, `tools.config.params`, outputs, inputs). Name each subBlock (or its `canonicalParamId`) exactly after the tool param it fills: a required `user-only` param renamed only in `tools.config.params` fails `bun run apps/sim/scripts/check-block-registry.ts origin/staging`.

## V2 Tool Pattern

If creating V2 tools (API-aligned outputs), use `_v2` suffix:
- Tool ID: `{service}_{action}_v2`
- Variable name: `{action}V2Tool`
- Version: `'2.0.0'`
- Outputs: Flat, API-aligned (no content/metadata wrapper)

## Checklist Before Finishing

- [ ] All tool IDs use snake_case
- [ ] Every tool declares `effect`, classified by the rules in Declaring the effect, and
      `bun run check:tool-effects` passes
- [ ] Chose exactly one boundary: registered `InternalToolConfig.operation` or absolute external
      HTTP(S) `ToolConfig.request`
- [ ] No tool request points to `/api/...`, constructs a URL back to Sim, or declares
      `request.internal`
- [ ] No tool declares `directExecution`; in-process work uses a registered operation
- [ ] All params have explicit `required: true` or `required: false`
- [ ] All params have appropriate `visibility`
- [ ] All nullable response fields use `?? null`
- [ ] `T | null` outputs have `nullable: true`; only fields the response may omit have `optional: true`
- [ ] `errorExtractor` matches the API's error body
- [ ] No raw JSON dumps in outputs
- [ ] Types file has all interfaces
- [ ] Index.ts exports all tools and re-exports types (`export * from './types'`)
- [ ] Tools registered in `tools/registry.ts`
- [ ] `bun run generate:tool-metadata` run and the regenerated artifacts committed
- [ ] `bun run generate:docs` run and the refreshed docs committed — the integration's
      docs page is rendered from each tool's description, params, and outputs, and CI's
      `bun run check:docs` fails on stale pages
- [ ] Block wired: `tools.access`, dropdown options, subBlocks, `tools.config`, outputs, inputs
- [ ] Model, durable-storage, and internal-execution boundaries use the shared provenance mechanisms
      only where a concrete Sim `{{...}}` resolution path requires them
- [ ] Ordinary third-party inputs/results remain unchanged and private metadata never leaves Sim

## Final Validation (Required)

Before finishing, validate each tool file against the API docs:

1. **Re-read each tool file** you created
2. **Cross-reference with the API docs** to verify:
   - All required params are marked `required: true`
   - All optional params are marked `required: false`
   - Param types match the API (string, number, boolean, json)
   - For external tools, request URL, method, headers, and body match the provider API spec
   - For internal tools, `operation.input` matches the handler schema and the handler is registered
     with no HTTP fallback
   - `transformResponse` extracts the correct fields from the API response
   - All output fields match what the API actually returns
   - No fields are missing from outputs that the API provides
   - No extra fields are defined in outputs that the API doesn't return
   - Every output field and JSON path is backed by docs or live-verified sample responses
3. **Verify consistency** across tools:
   - Shared types in `types.ts` match all tools that use them
   - Tool IDs in the barrel export match the tool file definitions
   - Error handling is consistent (error checks, meaningful messages)
4. **If any response schema is still unknown**, explicitly tell the user instead of guessing
