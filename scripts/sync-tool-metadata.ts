#!/usr/bin/env bun
/**
 * Projects the executable tool registry down to its serializable metadata.
 *
 * `apps/sim/tools/registry.ts` is a ~9,000-line barrel importing all 4,300+
 * tools. Each `ToolConfig` mixes plain data (`params`, `outputs`, `name`) with
 * closures (`request.headers`, `transformResponse`,
 * `postProcess`), and it is those closures — and the SDK clients and API
 * helpers they reach — that make the barrel cost ~4,700 modules to compile.
 *
 * No client-reachable caller needs a closure. They need `outputs` (block output
 * inference), `params` (serialization and the tool-input panel), or merely
 * whether an id exists. So this script emits that data on its own, letting those
 * callers read tool metadata without pulling the registry.
 *
 * Two artifacts rather than one, because `outputs` is ~4 MB of the ~6 MB and has
 * a single consumer — keeping it separate means callers that only need `params`
 * or an id check don't pay for it:
 *
 *   tools/generated/tool-ids.ts        every registered tool id
 *   tools/generated/tool-metadata.ts   id -> { name, description, version, effect, params, oauth }
 *   tools/generated/tool-outputs.ts    id -> outputs
 *   tools/generated/assistant-tool-effects.ts
 *                                      name -> Assistant review effect
 *
 * Ids are their own artifact because resolving a possibly-unversioned tool name
 * needs only the key set, and an existence check needs nothing more — so those
 * callers load ~100 KB instead of ~4 MB.
 *
 * The Assistant effects are their own artifact because every chat surface asks
 * whether a tool call is Assistant-reviewed, and the shell that mounts the
 * composer on every product route must not pay ~4 MB of params to answer it.
 *
 * Each artifact holds its data as one JSON string parsed at runtime, written one
 * tool per line — see `serialize()` for why an imported `.json` or an object
 * literal is not viable at this size.
 *
 * Usage:
 *   bun run scripts/sync-tool-metadata.ts           # write artifacts
 *   bun run scripts/sync-tool-metadata.ts --check    # fail (exit 1) if stale
 *
 * Both modes also fail when a registry key differs from its tool's `id` or is not snake_case
 * (`assertRegistryIds`).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareStrings, stripVersionSuffix } from '@sim/utils/string'
import { deriveHostedApiKeySupport } from '../apps/sim/tools/hosted-api-key'
import { tools } from '../apps/sim/tools/registry'
import { getLatestToolIds, hasToolId } from '../apps/sim/tools/tool-ids'
import type { ToolConfig } from '../apps/sim/tools/types'
import { getLatestVersionTools, getTool } from '../apps/sim/tools/utils'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(SCRIPT_DIR, '..')
const GENERATED_DIR = resolve(ROOT, 'apps/sim/tools/generated')
const IDS_PATH = resolve(GENERATED_DIR, 'tool-ids.ts')
const METADATA_PATH = resolve(GENERATED_DIR, 'tool-metadata.ts')
const OUTPUTS_PATH = resolve(GENERATED_DIR, 'tool-outputs.ts')
const ASSISTANT_EFFECTS_PATH = resolve(GENERATED_DIR, 'assistant-tool-effects.ts')

/**
 * Fields copied into `tool-metadata.ts`. Every one must be plain data.
 *
 * Deliberately excluded: `request`, `transformResponse`,
 * `postProcess` (closures, and the whole reason the registry is expensive);
 * `hosting` and `schemaEnrichment` (contain predicates/`enrichSchema`, and are
 * only consumed server-side); `outputs` (emitted separately).
 *
 * `hosting` is excluded but not lost: `hostedApiKey` below carries the one bit
 * of it a caller needs, derived into plain data.
 */
const METADATA_FIELDS = [
  'name',
  'description',
  'version',
  'effect',
  'params',
  'oauth',
  'personalToken',
  'assistant',
] as const

type ToolRecord = Record<string, ToolConfig>

/**
 * Recursively locates any function value, which must never reach the artifacts.
 *
 * Unbounded in depth on purpose: param and output schemas nest arbitrarily, and
 * a depth cap would let a deeply-nested closure through — `JSON.stringify` drops
 * it silently, so the artifact would ship an incomplete schema while generation
 * reported success. `seen` guards the cycles that removing the cap exposes.
 */
function findFunctionPaths(
  value: unknown,
  path: string,
  found: string[],
  seen = new WeakSet<object>()
): void {
  if (found.length >= 10 || value == null) return
  if (typeof value === 'function') {
    found.push(path)
    return
  }
  if (typeof value !== 'object') return
  if (seen.has(value as object)) return
  seen.add(value as object)

  if (Array.isArray(value)) {
    value.forEach((item, i) => findFunctionPaths(item, `${path}[${i}]`, found, seen))
    return
  }
  for (const [key, item] of Object.entries(value as object)) {
    findFunctionPaths(item, `${path}.${key}`, found, seen)
  }
}

/**
 * Drops empty param entries so consumers may iterate params unguarded.
 *
 * The registry contains one (`stt_deepgram_v2`), which crashes any caller that
 * reads `param.type` while iterating. That entry is `undefined`, which
 * `JSON.stringify` would drop anyway; this guard additionally covers an explicit
 * `null` — which serializes faithfully and would reach consumers — and surfaces
 * either case as a warning rather than silently.
 */
function normalizeParams(toolId: string, params: ToolConfig['params'] | undefined) {
  const normalized: Record<string, unknown> = {}
  let dropped = 0
  for (const [paramId, config] of Object.entries(params ?? {})) {
    if (config == null) {
      dropped++
      continue
    }
    normalized[paramId] = config
  }
  if (dropped > 0) {
    console.warn(`[tool-metadata] ${toolId}: dropped ${dropped} empty param entr(y/ies)`)
  }
  return normalized
}

const SNAKE_CASE_TOOL_ID = /^[a-z0-9]+(_[a-z0-9]+)*$/

/**
 * Every registry key must equal its tool's `id`, in `snake_case` (`service_action`). Blocks,
 * the executor, and these artifacts all look a tool up by its key while logs, usage, and the
 * tool itself report `tool.id`, so a mismatch splits one tool into two names; `resolveToolId`
 * strips a `_vN` suffix, which only works on snake_case ids.
 */
function assertRegistryIds(registry: ToolRecord) {
  const errors: string[] = []
  for (const [key, tool] of Object.entries(registry)) {
    if (tool && tool.id !== key) errors.push(`"${key}" registers a tool whose id is "${tool.id}"`)
    if (!SNAKE_CASE_TOOL_ID.test(key)) errors.push(`"${key}" is not snake_case`)
  }
  if (errors.length > 0) {
    throw new Error(
      `Tool registry ids are inconsistent:\n  ${errors.join('\n  ')}\n` +
        'Key each tool in apps/sim/tools/registry.ts by its own snake_case `id` (service_action).'
    )
  }
}

function build(registry: ToolRecord) {
  assertRegistryIds(registry)
  const metadata: Record<string, unknown> = {}
  const outputs: Record<string, unknown> = {}

  // Sorted so the keyed artifacts are stable across runs regardless of registry order.
  for (const toolId of Object.keys(registry).sort()) {
    const tool = registry[toolId] as ToolConfig & Record<string, unknown>
    if (!tool) continue

    if (tool.assistant) {
      if (!Number.isSafeInteger(tool.assistant.version) || tool.assistant.version < 1) {
        throw new Error(`${toolId}: Assistant policy version must be a positive integer`)
      }
      const fields = new Set<string>()
      for (const field of tool.assistant.reviewFields ?? []) {
        const param = tool.params[field.name]
        if (!param || fields.has(field.name) || !field.label.trim()) {
          throw new Error(`${toolId}: invalid or duplicate Assistant review field ${field.name}`)
        }
        if (
          param.visibility === 'hidden' ||
          param.visibility === 'user-only' ||
          ['credential', 'credentialId', 'oauthCredential', 'impersonateUserEmail'].includes(
            field.name
          ) ||
          tool.oauth?.authoritativeParams?.some((name) => name === field.name) ||
          field.name === tool.personalToken?.tokenParam ||
          field.name === tool.personalToken?.hostParam ||
          (field.editable && (field.target || tool.effect !== 'write'))
        ) {
          throw new Error(`${toolId}: Assistant review cannot edit authority or targets`)
        }
        fields.add(field.name)
      }
    }

    const entry: Record<string, unknown> = { id: tool.id ?? toolId }
    for (const field of METADATA_FIELDS) {
      if (field === 'params') {
        entry.params = normalizeParams(toolId, tool.params)
      } else if (tool[field] !== undefined) {
        entry[field] = tool[field]
      }
    }
    /**
     * Derived, never copied. `hosting` itself holds closures and would trip
     * `findFunctionPaths`; this is the serializable answer to "does Sim supply
     * the API key", which is otherwise only discoverable by reading the tool's
     * source.
     */
    entry.hostedApiKey = deriveHostedApiKeySupport(tool.hosting)
    metadata[toolId] = entry
    if (tool.outputs !== undefined) outputs[toolId] = tool.outputs
  }

  const assistantEffects = assistantEffectsByName(registry)

  const offenders: string[] = []
  findFunctionPaths(metadata, 'metadata', offenders)
  findFunctionPaths(outputs, 'outputs', offenders)
  if (offenders.length > 0) {
    throw new Error(
      `Refusing to emit tool metadata: found non-serializable values at:\n  ${offenders.join('\n  ')}\n` +
        `Add the offending field to the exclusion list in ${'scripts/sync-tool-metadata.ts'}.`
    )
  }

  return {
    /**
     * Declaration order, not sorted: `getLatestToolIds` and `resolveToolId` walk this list the way
     * `@/tools/utils` walks the registry, so the order of the exposed integration catalog (and any
     * tie between versions) matches the registry's.
     */
    ids: serializeValue(
      Object.keys(registry).filter((toolId) => Object.hasOwn(metadata, toolId)),
      'toolIds',
      '/** Every registered tool id, including versioned variants. */',
      'string[]'
    ),
    metadata: serialize(
      metadata,
      'toolMetadata',
      '/** Serializable metadata for every built-in tool, keyed by tool id. */'
    ),
    outputs: serialize(
      outputs,
      'toolOutputs',
      '/** Declared output shapes for every built-in tool, keyed by tool id. */'
    ),
    assistantEffects: serializeValue(
      assistantEffects,
      'assistantToolEffects',
      '/** Assistant review effect of every tool name that resolves to an Assistant-reviewed tool. */',
      "Record<string, 'read' | 'write'>"
    ),
    toolCount: Object.keys(metadata).length,
  }
}

/**
 * Keys every name `getToolMetadata(name)?.assistant` answers for: each reviewed id, plus each
 * unversioned name that resolves onto a reviewed newest version (`gmail_send` ->
 * `gmail_send_v2`). Each maps to the reviewed tool's own `effect`. Sorted so the artifact is
 * stable.
 */
function assistantEffectsByName(registry: ToolRecord): Record<string, 'read' | 'write'> {
  const reviewedEffect = (toolId: string) => {
    const tool = registry[toolId]
    return tool?.assistant ? tool.effect : undefined
  }
  const effects: Record<string, 'read' | 'write'> = {}
  for (const toolId of Object.keys(registry).sort()) {
    const effect = reviewedEffect(toolId)
    if (effect) effects[toolId] = effect
  }
  for (const latestId of Object.keys(getLatestVersionTools(registry))) {
    const baseName = stripVersionSuffix(latestId)
    const effect = reviewedEffect(latestId)
    if (effect && baseName !== latestId && !Object.hasOwn(registry, baseName)) {
      effects[baseName] = effect
    }
  }
  return Object.fromEntries(Object.entries(effects).sort(([a], [b]) => compareStrings(a, b)))
}

/**
 * Escapes JSON text for the inside of a single-quoted JavaScript string literal.
 *
 * Single quotes rather than double: JSON is dense with `"`, which would need
 * escaping inside a double-quoted literal and inflates the file by ~90%.
 */
function escapeForSingleQuotes(json: string): string {
  return (
    json
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      // Valid raw inside a JSON string, but line terminators in a JS literal.
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029')
  )
}

/** A backslash before a newline continues a string literal without adding to its value. */
const LINE_CONTINUATION = '\\\n'

/**
 * Writes the JSON of `value` as a single-quoted string literal with one top-level
 * entry (`"tool_id":{\u2026}`, or an array element) per source line.
 *
 * Git conflicts when two branches change neighbouring lines, so the comma between
 * entries sits on a line of its own: two PRs that change different tools merge
 * cleanly even when those tools sort next to each other, and adding a tool never
 * edits another tool's line.
 */
function toPerEntryStringLiteral(value: Record<string, unknown> | string[]): string {
  const open = Array.isArray(value) ? '[' : '{'
  const close = Array.isArray(value) ? ']' : '}'
  const entries = Array.isArray(value)
    ? value.map((item) => JSON.stringify(item))
    : Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}:${JSON.stringify(item)}`)
  if (`${open}${entries.join(',')}${close}` !== JSON.stringify(value)) {
    throw new Error('Per-entry serialization differs from JSON.stringify; refusing to emit it.')
  }
  const lines = entries.flatMap((entry, index) => {
    const line = escapeForSingleQuotes(entry)
    return index === 0 ? [line] : [',', line]
  })
  return `'${[open, ...lines, close].join(LINE_CONTINUATION)}'`
}

/**
 * Emits the data as a string parsed at runtime, rather than as an object
 * literal or an imported `.json`.
 *
 * Both of the obvious alternatives are unusable at this size. A `.json` import
 * (with `resolveJsonModule`, which this repo enables) makes TypeScript infer a
 * literal type for all 4,300+ entries: it took `tsc --noEmit` from **12.6s to
 * 8m07s**, a 38x regression, and an ambient `declare module` does not
 * short-circuit it. A generated object literal costs the same, since it is the
 * same inference work.
 *
 * A single string literal is one cheap token for the compiler and the bundler,
 * and `JSON.parse` on a large payload is faster at runtime than evaluating the
 * equivalent object literal.
 *
 * The literal spans one line per tool (`toPerEntryStringLiteral`) so that PRs
 * changing different tools don't conflict here. Its value is still exactly
 * `JSON.stringify(entries)`: the line breaks are continuations, and bundlers drop
 * them.
 */
function serialize(entries: Record<string, unknown>, exportName: string, doc: string): string {
  return serializeValue(entries, exportName, doc, 'Record<string, unknown>')
}

function serializeValue(
  value: Record<string, unknown> | string[],
  exportName: string,
  doc: string,
  type: string
): string {
  const literal = toPerEntryStringLiteral(value)
  return `// Generated by scripts/sync-tool-metadata.ts — do not edit.
// Regenerate with: bun run generate:tool-metadata

${doc}
const ${exportName}: ${type} = JSON.parse(
  ${literal}
)

export default ${exportName}
`
}

/**
 * Asserts the two tool-id resolvers agree, and that both pick the same latest versions in the
 * same order.
 *
 * `@/tools/utils` resolves against the live registry; `@/tools/tool-ids` against
 * the generated id list. Both exist deliberately — the registry-backed one keeps
 * a newly-added tool resolvable before regeneration, the list-backed one lets
 * client code resolve without importing 4,300 tools. Nothing structurally keeps
 * the two in step, so it is checked here rather than left to trust.
 *
 * Runs only after the staleness check passes, since a stale id list would
 * otherwise report a divergence that is really just a missing regeneration. It
 * cannot live in a vitest suite: `vitest.setup.ts` globally mocks
 * `@/tools/registry` to an empty map, so `getTool` resolves nothing there.
 */
function assertResolverParity() {
  const ids = Object.keys(tools)
  const probes = new Set([...ids, ...ids.map((id) => id.replace(/_v\d+$/, '')), '__not_a_tool__'])
  const divergent: string[] = []
  for (const probe of probes) {
    if (Boolean(getTool(probe)) !== hasToolId(probe)) divergent.push(probe)
  }
  if (divergent.length > 0) {
    throw new Error(
      `Tool id resolvers disagree on ${divergent.length} of ${probes.size} names ` +
        `(e.g. ${divergent.slice(0, 5).join(', ')}).\n` +
        'resolveToolId in apps/sim/tools/utils.ts and apps/sim/tools/tool-ids.ts have drifted.'
    )
  }
  const fromRegistry = Object.keys(getLatestVersionTools(tools)).join('\n')
  if (getLatestToolIds().join('\n') !== fromRegistry) {
    throw new Error(
      'getLatestToolIds in apps/sim/tools/tool-ids.ts no longer matches getLatestVersionTools ' +
        'over the registry (same ids in the same order).'
    )
  }
}

async function main() {
  const checkOnly = process.argv.includes('--check')
  const { ids, metadata, outputs, assistantEffects, toolCount } = build(tools as ToolRecord)

  if (checkOnly) {
    const [existingIds, existingMetadata, existingOutputs, existingAssistantEffects] =
      await Promise.all([
        readFile(IDS_PATH, 'utf8').catch(() => null),
        readFile(METADATA_PATH, 'utf8').catch(() => null),
        readFile(OUTPUTS_PATH, 'utf8').catch(() => null),
        readFile(ASSISTANT_EFFECTS_PATH, 'utf8').catch(() => null),
      ])
    if (
      existingIds !== ids ||
      existingMetadata !== metadata ||
      existingOutputs !== outputs ||
      existingAssistantEffects !== assistantEffects
    ) {
      throw new Error('Generated tool metadata is stale. Run: bun run generate:tool-metadata')
    }
    assertResolverParity()
    console.log(`✓ tool metadata in sync (${toolCount} tools), resolvers agree`)
    return
  }

  await mkdir(GENERATED_DIR, { recursive: true })
  await Promise.all([
    writeFile(IDS_PATH, ids, 'utf8'),
    writeFile(METADATA_PATH, metadata, 'utf8'),
    writeFile(OUTPUTS_PATH, outputs, 'utf8'),
    writeFile(ASSISTANT_EFFECTS_PATH, assistantEffects, 'utf8'),
  ])
  console.log(`✓ wrote tool metadata for ${toolCount} tools`)
}

await main()
