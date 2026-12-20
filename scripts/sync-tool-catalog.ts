import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { assistantToolContracts } from '../apps/sim/lib/api/contracts/mothership-assistant-tools'
import { managementToolDefinitions } from '../apps/sim/lib/api/contracts/mothership-management-tools'
import { formatGeneratedSource } from './format-generated-source'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(SCRIPT_DIR, '..')
/** The base catalog is owned by the Mothership worker (D115 there); Sim merges its own tools in. */
const DEFAULT_CATALOG_PATH = resolve(
  ROOT,
  '../copilot/worker/packages/contracts/tool-catalog-v1.json'
)
const OUTPUT_PATH = resolve(ROOT, 'apps/sim/lib/mothership/generated/tool-catalog-v1.ts')
const RUNTIME_SCHEMA_OUTPUT_PATH = resolve(
  ROOT,
  'apps/sim/lib/mothership/generated/tool-schemas-v1.ts'
)

/** Keys whose values are schema maps: their keys are property names, never keywords. */
const SCHEMA_MAP_KEYS = new Set(['properties', 'patternProperties', 'definitions', '$defs'])
/** Keys whose values are data, copied verbatim. */
const SCHEMA_DATA_KEYS = new Set(['enum', 'const', 'default', 'examples'])

/**
 * Drops the model-facing `description` keyword from a JSON Schema. Sim validates tool payloads
 * against these schemas and never reads the prose; a property that is itself named
 * `description` is kept.
 */
function stripSchemaDescriptions(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripSchemaDescriptions)
  if (typeof node !== 'object' || node === null) return node
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(node)) {
    if (key === 'description' && typeof value === 'string') continue
    if (SCHEMA_DATA_KEYS.has(key)) {
      out[key] = value
    } else if (SCHEMA_MAP_KEYS.has(key) && typeof value === 'object' && value !== null) {
      out[key] = Object.fromEntries(
        Object.entries(value).map(([name, schema]) => [name, stripSchemaDescriptions(schema)])
      )
    } else {
      out[key] = stripSchemaDescriptions(value)
    }
  }
  return out
}

/**
 * The Mothership worker's catalog entry without its model-facing prose: the tool `description`
 * and every schema `description`. Sim reads only routing, approval, permission and the schemas'
 * structure from the catalog.
 */
function withoutDescriptions(tool: Record<string, unknown>): Record<string, unknown> {
  const stripped: Record<string, unknown> = { ...tool }
  delete stripped.description
  if ('parameters' in tool) stripped.parameters = stripSchemaDescriptions(tool.parameters)
  if ('resultSchema' in tool) stripped.resultSchema = stripSchemaDescriptions(tool.resultSchema)
  return stripped
}

function snakeToPascal(s: string): string {
  return s
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('')
}

function toCamelIdentifier(value: string): string {
  const parts = value.split(/[^a-zA-Z0-9]+/).filter(Boolean)
  if (parts.length === 0) return 'value'

  const camel = parts
    .map((part, index) => {
      const lower = part.toLowerCase()
      if (index === 0) return lower
      return lower.charAt(0).toUpperCase() + lower.slice(1)
    })
    .join('')

  return /^[0-9]/.test(camel) ? `v${camel}` : camel
}

function getTopLevelOperationEnum(tool: Record<string, unknown>): string[] | undefined {
  const parameters =
    typeof tool.parameters === 'object' && tool.parameters !== null
      ? (tool.parameters as Record<string, unknown>)
      : null
  const properties =
    parameters && typeof parameters.properties === 'object' && parameters.properties !== null
      ? (parameters.properties as Record<string, unknown>)
      : null
  const operation =
    properties && typeof properties.operation === 'object' && properties.operation !== null
      ? (properties.operation as Record<string, unknown>)
      : null
  const values = operation?.enum

  if (!Array.isArray(values) || values.some((value) => typeof value !== 'string')) {
    return undefined
  }
  return values as string[]
}

function inferTSType(values: unknown[]): string {
  const unique = [...new Set(values.filter((v) => v !== undefined && v !== null))]
  if (unique.length === 0) return 'string'
  if (unique.every((v) => typeof v === 'string')) {
    return unique
      .map((v) => JSON.stringify(v))
      .sort()
      .join(' | ')
  }
  if (unique.every((v) => typeof v === 'boolean')) return 'boolean'
  if (unique.every((v) => typeof v === 'number')) return 'number'
  return 'unknown'
}

function renderRuntimeSchemaModule(catalog: { tools: Record<string, unknown>[] }): string {
  const lines: string[] = [
    '// AUTO-GENERATED FILE. DO NOT EDIT.',
    '// Generated from the Mothership worker packages/contracts/tool-catalog-v1.json with Sim-owned Assistant input contracts',
    '//',
    '',
    'export type JsonSchema = unknown',
    '',
    'export interface ToolRuntimeSchemaEntry {',
    '  parameters?: JsonSchema;',
    '  resultSchema?: JsonSchema;',
    '}',
    '',
    'export const TOOL_RUNTIME_SCHEMAS: Record<string, ToolRuntimeSchemaEntry> = {',
  ]

  for (const tool of catalog.tools) {
    const id = JSON.stringify(tool.id)
    const parameters =
      'parameters' in tool ? JSON.stringify(tool.parameters ?? null, null, 2) : 'undefined'
    const resultSchema =
      'resultSchema' in tool ? JSON.stringify(tool.resultSchema ?? null, null, 2) : 'undefined'
    lines.push(`  ${id}: {`)
    lines.push(
      `    parameters: ${parameters === 'null' ? 'undefined' : parameters.replace(/\n/g, '\n    ')},`
    )
    lines.push(
      `    resultSchema: ${resultSchema === 'null' ? 'undefined' : resultSchema.replace(/\n/g, '\n    ')},`
    )
    lines.push('  },')
  }

  lines.push('}')
  lines.push('')
  return lines.join('\n')
}

function generateInterface(tools: Record<string, unknown>[]): string {
  if (tools.length === 0) return 'export interface ToolCatalogEntry {}\n'

  const allKeys = new Set<string>()
  for (const tool of tools) {
    for (const key of Object.keys(tool)) {
      allKeys.add(key)
    }
  }

  const requiredKeys = new Set<string>()
  for (const key of allKeys) {
    if (tools.every((t) => key in t)) {
      requiredKeys.add(key)
    }
  }

  const lines: string[] = ['export interface ToolCatalogEntry {']
  for (const key of [...allKeys].sort()) {
    const values = tools.map((t) => t[key])
    const tsType = inferTSType(values)
    const optional = requiredKeys.has(key) ? '' : '?'
    lines.push(`  ${key}${optional}: ${tsType};`)
  }
  lines.push('}')
  return lines.join('\n')
}

async function main() {
  const checkOnly = process.argv.includes('--check')
  const inputPathArg = process.argv.find((arg) => arg.startsWith('--input='))
  const inputPath = inputPathArg
    ? resolve(ROOT, inputPathArg.slice('--input='.length))
    : DEFAULT_CATALOG_PATH

  const raw = await readFile(inputPath, 'utf8')
  const source = JSON.parse(raw) as { version: string; tools: Record<string, unknown>[] }
  const catalog = { ...source, tools: source.tools.map(withoutDescriptions) }

  /** Sim-owned tools and inputs come from their actual execution boundary. */
  const definitions = [
    ...assistantToolContracts.map(({ inputSchema, ...definition }) => ({
      ...definition,
      parameters: z.toJSONSchema(inputSchema, { target: 'draft-7', io: 'input' }),
    })),
    ...managementToolDefinitions,
  ]
  for (const contract of definitions) {
    let entry = catalog.tools.find((tool) => tool.id === contract.id)
    if (!entry) {
      entry = { id: contract.id }
      catalog.tools.push(entry)
    }
    entry.route = contract.route
    entry.parameters = contract.parameters
  }

  const iface = generateInterface(catalog.tools)

  const lines: string[] = [
    '// AUTO-GENERATED FILE. DO NOT EDIT.',
    '// Generated from the Mothership worker packages/contracts/tool-catalog-v1.json with Sim-owned Assistant input contracts',
    '//',
    '',
    iface,
    '',
  ]

  const constNames: string[] = []

  for (const tool of catalog.tools) {
    const constName = snakeToPascal(tool.id as string)
    constNames.push(constName)
    const fields: string[] = []
    for (const [key, value] of Object.entries(tool)) {
      fields.push(`  ${key}: ${JSON.stringify(value)}`)
    }
    lines.push(`export const ${constName}: ToolCatalogEntry = {`)
    lines.push(`${fields.join(',\n')},`)
    lines.push('};')
    lines.push('')
  }

  for (const tool of catalog.tools) {
    const constName = snakeToPascal(tool.id as string)
    const operationEnum = getTopLevelOperationEnum(tool)
    if (!operationEnum || operationEnum.length === 0) continue

    const operationConstName = `${constName}Operation`
    const seenKeys = new Set<string>()
    const members = operationEnum.map((value, index) => {
      let key = toCamelIdentifier(value)
      if (seenKeys.has(key)) key = `${key}${index + 1}`
      seenKeys.add(key)
      return { key, value }
    })

    lines.push(`export const ${operationConstName} = {`)
    for (const member of members) {
      lines.push(`  ${member.key}: ${JSON.stringify(member.value)},`)
    }
    lines.push('} as const;')
    lines.push('')
    lines.push(
      `export type ${operationConstName} = (typeof ${operationConstName})[keyof typeof ${operationConstName}];`
    )
    lines.push('')
    lines.push(`export const ${operationConstName}Values = [`)
    for (const member of members) {
      lines.push(`  ${operationConstName}.${member.key},`)
    }
    lines.push(`] as const;`)
    lines.push('')
  }

  lines.push(`export const TOOL_CATALOG: Record<string, ToolCatalogEntry> = {`)
  for (let i = 0; i < catalog.tools.length; i++) {
    lines.push(`  [${constNames[i]}.id]: ${constNames[i]},`)
  }
  lines.push('};')
  lines.push('')

  const rendered = formatGeneratedSource(lines.join('\n'), OUTPUT_PATH, ROOT)
  const runtimeSchemaRendered = formatGeneratedSource(
    renderRuntimeSchemaModule(catalog),
    RUNTIME_SCHEMA_OUTPUT_PATH,
    ROOT
  )

  if (checkOnly) {
    const existing = await readFile(OUTPUT_PATH, 'utf8').catch(() => null)
    const existingRuntime = await readFile(RUNTIME_SCHEMA_OUTPUT_PATH, 'utf8').catch(() => null)
    if (existing !== rendered || existingRuntime !== runtimeSchemaRendered) {
      throw new Error(`Generated tool catalog is stale. Run: bun run mship-tools:generate`)
    }
    return
  }

  await mkdir(dirname(OUTPUT_PATH), { recursive: true })
  await writeFile(OUTPUT_PATH, rendered, 'utf8')
  await mkdir(dirname(RUNTIME_SCHEMA_OUTPUT_PATH), { recursive: true })
  await writeFile(RUNTIME_SCHEMA_OUTPUT_PATH, runtimeSchemaRendered, 'utf8')
}

await main()
