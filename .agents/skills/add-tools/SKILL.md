---
name: add-tools
description: Create tool configurations for a Sim integration by reading API docs
argument-hint: <service-name> [api-docs-url]
---

# Add Tools Skill

You are an expert at creating tool configurations for Sim integrations. Your job is to read API documentation and create properly structured tool files.

## Your Task

When the user asks you to create tools for a service:
1. Use Context7 or WebFetch to read the service's API documentation
2. Create the tools directory structure
3. Generate properly typed tool configurations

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

```typescript
import type { InternalToolConfig } from '@/tools/types'

export const {serviceName}{Action}Tool: InternalToolConfig<
  {ServiceName}{Action}Params,
  {ServiceName}{Action}Response
> = {
  id: '{service}_{action}',
  name: '{Service} {Action}',
  description: 'Brief description',
  version: '1.0.0',
  effect: 'write', // `read` only once you have verified the operation changes nothing outside Sim
  params: {
    // Same canonical metadata as an external tool.
  },
  operation: {
    input: (params) => ({
      // Map resolved tool params into the typed semantic operation input.
    }),
  },
  outputs: {
    // Define each output field.
  },
}
```

The registered handler accepts `InternalToolOperationCall`, validates `request.input`, uses only
trusted `request.context` for authority, forwards `request.signal`, and returns the same bounded
`Response` contract expected by the tool executor. It has no URL, method, request headers, fetch
fallback, or caller-controlled `_context` authority.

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

- **Ordinary provider/API input:** leave it unchanged. Explicit `{{...}}` references resolve and are
  sent with their normal request semantics. A URL, domain, resource ID, control field, or opaque
  payload is not model-visible merely because the provider is AI-backed or may process the
  referenced resource later.
- **Text or structured content consumed by an AI model:** declare `request.modelInput` for an
  external provider request or `operation.modelInput` for an in-process operation, with
  `mode: 'project'` and select only the exact model-visible fields. The shared executor replaces
  activated Sim secrets with canonical `{{NAME}}` labels before request formatting. For nested or
  JSON-string fields, use a small shared selector plus `applyProjected`; verify that selecting the
  rebuilt params reproduces the projected selection.
- **Serialized model content sent directly to an external provider:** include the serialized
  top-level param in `request.modelInput`. Project the private copy before the existing request
  formatter parses it; keep formatter behavior deterministic when a whole-value placeholder is not
  valid in the serialized grammar. Do not introduce a second hard-rejection path.
- **Opaque model input owned by an in-process operation** such as inline audio, image, video, or
  document bytes: add `privateInputPaths` to the `mode: 'project'` operation model-input
  declaration, or use `mode: 'private-provenance'` with `inputPaths` when there is no textual
  projection (see the `modelInput` union in `apps/sim/tools/types.ts`). Do not select storage keys,
  paths, signed URLs, or ordinary remote URLs as byte provenance; the owning operation must
  authorize stored bytes independently at model egress. The operation must call
  `validateOpaqueModelInputProvenance` before downloading or sending content to the model and must
  apply the workspace-file provenance guard before reading a persisted workspace file.
- **Sim-owned durable storage or internal execution handoff** that can later enter a workflow/model
  (table cells, Agent memory, knowledge documents/chunks, workspace-file contents, or child-workflow
  input): transport encrypted field-scoped provenance with `operation.secretProvenance`. The
  operation validates the exact selection and trusted scope, then persists, imports, or propagates
  it at the owning boundary. Preserve shared legacy behavior for rows/files whose provenance marker
  is `NULL`; never invent a tool-local migration rule.

Hard rules:

- Never substitute secret plaintext into source or serialize plaintext provenance.
- Never hand-roll private provenance headers/envelopes; the shared `executeTool` boundary owns
  transport and strips private metadata from functional results.
- Never attach private provenance to an external URL. Project proven
  model-visible external fields with `request.modelInput`; otherwise preserve ordinary request
  semantics. Use a registered in-process operation when encrypted provenance must cross the
  boundary.
- Never sanitize arbitrary third-party tool results. Projection applies only to secrets activated
  by Sim's resolved-secret provenance for that execution/tool call.
- Do not add provenance merely because a value is persisted, returned by a tool, or appears in a
  filename. Require a concrete Sim `{{...}}` resolution path and a later model/log boundary. If an
  unsupported field can resolve a secret but does not justify durable tracking (for example a
  `file_write` path), reject it at that exact ingress.
- At diagnostic boundaries, project only values carrying execution-scoped provenance. Ordinary
  provider responses, filenames, URLs, and errors remain unchanged when Sim did not resolve a
  secret into them.

Run the `test-audit` authoring gate, then cover these risks at the boundary that owns them: named projection, ordinary identical text without provenance, nested and
serialized shape handling, unchanged ordinary external inputs, malformed/incomplete private metadata
failing closed, headerless legacy requests, and absence of private metadata in the public tool result.
For durable sinks, also cover legacy `NULL` markers, exact-empty new writes, tracked secret writes,
stale/missing sidecars, and scope isolation.

## Critical Rules for Outputs

### File Downloads and Generated Files

Internal operations return `createInternalToolFileResult` / `createInternalToolFilesResult` from
`lib/internal/tool-operations/file-result.ts` with bounded Buffers and a callback that places the
stored descriptors in the response. Their handlers preserve this result through dispatch, using
`InternalToolOperationHandler<InternalToolOperationResult>`. Do not serialize file bytes as base64
JSON: the executor's 10 MiB response cap runs before ordinary file postprocessing or large-value
externalization. The shared executor stores files using trusted run or Copilot ownership.

External endpoints that return raw binary files explicitly declare `request.responseType: 'binary'`
and return `output.file` with `{ name, mimeType, data: buffer, size }` from `transformResponse`.
The executor applies the bounded file-transfer budget and persists the descriptor. This opt-in is
for raw binary responses, not provider JSON containing base64 or tools that fetch attachments later.
Keep provider-specific limits and bounded reads; a file declaration is not permission to enlarge
arbitrary JSON responses.

Attachment readers that download files inside `transformResponse` need their own bounded reads:
the first response cap does not cover subsequent fetches. Accept `ToolResponseContext` as the third
transform argument, forward its `signal`, and share one `AttachmentDownloadBudget` across sequential
downloads. Prefer raw provider endpoints over base64 metadata. Return the same file object in the
declared `file` / `file[]` output and nested message associations; `FileToolProcessor` stores it once
and replaces every alias with the same `UserFile` in both workflow and Copilot execution.

When a transform receives an already-stored `UserFile`, return it unchanged (keep `id`, `key`, `url`,
`context`, `type`, `name`, `size`). Building a new `{ name, mimeType, data, size }` object from it
discards the stored reference; that shape is only for fresh raw-binary responses. File outputs do not
need duplicate inline text/base64 aliases; the file system handles content materialization. When
an existing tool explicitly exposes content aliases in its contract, preserve its legacy version and
use the existing block/tool version pattern for a file-only output. Test a file over 10 MiB through
executor admission, single persistence, trusted ownership, and the unchanged JSON cap. Avoid adding
top-level filename, size, MIME type, URL, or success fields that merely repeat the canonical file or
tool result; keep additional provider fields only when they convey distinct information.

### Output Types
- `'string'`, `'number'`, `'boolean'` - Primitives
- `'json'` - Complex objects (use this, NOT 'object')
- `'array'` - Arrays with `items` property
- `'object'` - Objects with `properties` property
- `'file'` / `'file[]'` - Stored files; the executor persists them (see File Downloads above)

### Optional Outputs
Add `optional: true` for fields that may not exist in the response:
```typescript
closedAt: {
  type: 'string',
  description: 'When the issue was closed',
  optional: true,
},
```

### Typed JSON Outputs

When using `type: 'json'` and you know the object shape in advance, **always define the inner structure** using `properties` so downstream consumers know what fields are available:

```typescript
// BAD: Opaque json with no info about what's inside
metadata: {
  type: 'json',
  description: 'Response metadata',
},

// GOOD: Define the known properties
metadata: {
  type: 'json',
  description: 'Response metadata',
  properties: {
    id: { type: 'string', description: 'Unique ID' },
    status: { type: 'string', description: 'Current status' },
    count: { type: 'number', description: 'Total count' },
  },
},
```

For arrays of objects, define the item structure:
```typescript
items: {
  type: 'array',
  description: 'List of items',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Item ID' },
      name: { type: 'string', description: 'Item name' },
    },
  },
},
```

Only use bare `type: 'json'` without `properties` when the shape is truly dynamic. Unknown is not the same as dynamic — see the Hard Rule above.

## Critical Rules for transformResponse

### Handle Nullable Fields
Use `?? null` for fields that may be undefined:
```typescript
transformResponse: async (response: Response) => {
  const data = await response.json()
  return {
    success: true,
    output: {
      id: data.id,
      title: data.title,
      body: data.body ?? null,           // May be undefined
      assignee: data.assignee ?? null,   // May be undefined
      labels: data.labels ?? [],         // Default to empty array
      closedAt: data.closed_at ?? null,  // May be undefined
    },
  }
}
```

### Never Output Raw JSON Dumps
DON'T do this:
```typescript
output: {
  data: data,  // BAD - raw JSON dump
}
```

DO this instead - extract meaningful fields:
```typescript
output: {
  id: data.id,
  name: data.name,
  status: data.status,
  metadata: {
    createdAt: data.created_at,
    updatedAt: data.updated_at,
  },
}
```

## Types File Pattern

Create `types.ts` with interfaces for all params and responses:

```typescript illustrative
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

// Export types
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

After registering in `tools/registry.ts`, also update the block definition at `apps/sim/blocks/blocks/{service}.ts`: a tool is usable from the UI only once the block wires it.

### 1. Add to `tools.access`

```typescript
tools: {
  access: [
    // existing tools...
    'service_new_action',   // Add every new tool ID here
  ],
  config: { ... }
}
```

### 2. Add operation dropdown options

If the block uses an operation dropdown, add an option for each new tool:

```typescript
{
  id: 'operation',
  type: 'dropdown',
  options: [
    // existing options...
    { label: 'New Action', id: 'new_action' },   // id maps to what tools.config.tool returns
  ],
}
```

### 3. Add subBlocks for new tool params

For each new tool, add subBlocks covering all its required params (and optional ones where useful). Apply `condition` to show them only for the right operation, and mark required params with `required`:

```typescript illustrative
// Required param for new_action
{
  id: 'someParam',
  title: 'Some Param',
  type: 'short-input',
  placeholder: 'e.g., value',
  condition: { field: 'operation', value: 'new_action' },
  required: { field: 'operation', value: 'new_action' },
},
// Optional param — put in advanced mode
{
  id: 'optionalParam',
  title: 'Optional Param',
  type: 'short-input',
  condition: { field: 'operation', value: 'new_action' },
  mode: 'advanced',
},
```

### 4. Update `tools.config.tool`

Ensure the tool selector returns the correct tool ID for every new operation. The simplest pattern:

```typescript
tool: (params) => `service_${params.operation}`,
// If operation dropdown IDs already match tool IDs, this requires no change.
```

If the dropdown IDs differ from tool IDs, add explicit mappings:

```typescript
tool: (params) => {
  const map: Record<string, string> = {
    new_action: 'service_new_action',
    // ...
  }
  return map[params.operation] ?? `service_${params.operation}`
},
```

### 5. Update `tools.config.params`

Add any type coercions needed for new params (runs at execution time, after variable resolution):

```typescript
params: (params) => {
  const result: Record<string, unknown> = {}
  if (params.limit != null && params.limit !== '') result.limit = Number(params.limit)
  return result
},
```

Name each subBlock (or its `canonicalParamId`) exactly after the tool param it fills. A required
`user-only` param that is only renamed in `tools.config.params` fails
`bun run apps/sim/scripts/check-block-registry.ts origin/staging`; remap only optional or `user-or-llm` params.

### 6. Add new outputs

Add any new fields returned by the new tools to the block `outputs`:

```typescript illustrative
outputs: {
  // existing outputs...
  newField: { type: 'string', description: 'Description of new field' },
}
```

### 7. Add new inputs

Add new subBlock param IDs to the block `inputs` section:

```typescript illustrative
inputs: {
  // existing inputs...
  someParam: { type: 'string', description: 'Param description' },
  optionalParam: { type: 'string', description: 'Optional param description' },
}
```

### Block wiring checklist

- [ ] New tool IDs added to `tools.access`
- [ ] Operation dropdown has an option for each new tool
- [ ] SubBlocks cover all required params for each new tool
- [ ] SubBlocks have correct `condition` (only show for the right operation)
- [ ] Optional/rarely-used params set to `mode: 'advanced'`
- [ ] `tools.config.tool` returns correct ID for every new operation
- [ ] `tools.config.params` handles any ID remapping or type coercions
- [ ] New outputs added to block `outputs`
- [ ] New params added to block `inputs`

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
- [ ] All optional outputs have `optional: true`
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
