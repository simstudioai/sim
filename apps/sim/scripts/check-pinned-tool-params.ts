#!/usr/bin/env bun

/**
 * CI check: a value a person pins on an Agent tool always beats the model's argument.
 *
 * On a tool call the stored tool row is merged with the model's arguments by name, so a value
 * pinned under a block-only field (`branchName`, `groupName`, `manualChannel`) reaches the tool's
 * own param (`name`, `channel`) only through the block's mapper and canonical pairs. A mapper
 * that reads the model's argument first, or spreads the merged params after the pinned value,
 * lets the model replace what the person set, and no runtime check sees it.
 *
 * For every block, operation and block-only field, this pins the field (its seeded default
 * counts: the person saw it and saved the block with it), finds the tool params the transform
 * derives from it, and sends a model value for each. It fails when the model's value replaces
 * the pinned one outright: the output changes and no longer follows the pinned field. A merge
 * that keeps the pinned part (Cal.com's attendee) passes, as does a call the transform rejects.
 *
 * A pair where the model is meant to win goes in `ALLOWED` with its reason; an entry that no
 * longer matches fails, so the list cannot go stale.
 *
 * Usage:
 *   bun run apps/sim/scripts/check-pinned-tool-params.ts
 *   bun run apps/sim/scripts/check-pinned-tool-params.ts --block=slack_v2
 */

process.env.LOG_LEVEL ??= 'ERROR'

const SLACK_BLOCKS_TEXT =
  'With blocks format the text is only a blank fallback; the person pins the blocks, not the text.'

/** `block/operation/toolParam<-blockField` pairs where the model's argument rightly wins. */
const ALLOWED: Record<string, string> = {
  'file_v5/file_update_folder/destinationPath<-folderPath':
    'The pinned field is the source folder; the model names the destination and falls back to the root under the same name.',
  'file_v5/file_update_folder/destinationPath<-manualFolderPath':
    'The pinned field is the source folder; the model names the destination and falls back to the root under the same name.',
  'logs_v2/query/startDate<-timeRange':
    'Explicit dates override the Time Range preset, as the block documents; the preset only fills a missing start.',
  'slack/ephemeral/text<-messageFormat': SLACK_BLOCKS_TEXT,
  'slack/send/text<-messageFormat': SLACK_BLOCKS_TEXT,
  'slack/update/text<-messageFormat': SLACK_BLOCKS_TEXT,
  'slack_v2/ephemeral/text<-messageFormat': SLACK_BLOCKS_TEXT,
  'slack_v2/send/text<-messageFormat': SLACK_BLOCKS_TEXT,
  'slack_v2/update/text<-messageFormat': SLACK_BLOCKS_TEXT,
}

const { buildCanonicalIndex, isCanonicalPair } = await import(
  '@sim/workflow-code/catalog/canonical-index'
)
const { omitConditionHiddenParams } = await import('@/lib/workflows/tool-input/hidden-params')
const { resolveBlockToolId } = await import('@/lib/workflows/tool-input/identity')
const { getAllBlocks } = await import('@/blocks/registry')
const { buildBlockToolParamsTransform } = await import('@/providers/utils')
const { isNonEmpty, mergeToolParameters } = await import('@/tools/merge-params')
const { getTool } = await import('@/tools/utils')

type Params = Record<string, unknown>
type SubBlock = ReturnType<typeof getAllBlocks>[number]['subBlocks'][number]

const SKIPPED_FIELD_TYPES = new Set([
  'oauth-input',
  'checkbox-list',
  'table',
  'condition-input',
  'code',
  'tool-input',
  'input-format',
  'response-format',
  'file-upload',
])

const blockFilter = process.argv
  .slice(2)
  .find((arg) => arg.startsWith('--block='))
  ?.slice('--block='.length)

function optionIds(subBlock: SubBlock, values: Params): string[] {
  try {
    const options =
      typeof subBlock.options === 'function' ? subBlock.options({ values }) : subBlock.options
    return (options ?? []).map((option) => String(option.id))
  } catch {
    return []
  }
}

/** The value a field is seeded with for this operation. */
function seededValue(subBlock: SubBlock, values: Params): unknown {
  try {
    const generated = typeof subBlock.value === 'function' ? subBlock.value(values) : undefined
    if (generated !== undefined) return generated
  } catch {}
  if (subBlock.defaultValue !== undefined) return subBlock.defaultValue
  if (subBlock.type === 'dropdown' || subBlock.type === 'combobox') {
    return optionIds(subBlock, values)[0]
  }
  return undefined
}

function encode(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** A value to pin the field with, and a different one to tell what follows it. */
function pinValues(subBlock: SubBlock, values: Params): [string, string] | undefined {
  if (SKIPPED_FIELD_TYPES.has(subBlock.type)) return undefined
  const seeded = encode(seededValue(subBlock, values))
  if (subBlock.type === 'switch' || subBlock.type === 'checkbox') {
    const pinned = seeded ?? 'true'
    return [pinned, pinned === 'true' ? 'false' : 'true']
  }
  if (subBlock.type === 'dropdown' || subBlock.type === 'combobox') {
    const ids = optionIds(subBlock, values).filter((id) => id !== '')
    const pinned = seeded ?? ids[0]
    const other = ids.find((id) => id !== pinned)
    if (pinned === undefined) return undefined
    return [pinned, other ?? `${pinned}-other`]
  }
  const pinned = seeded ?? `pinned-${subBlock.id}`
  return [pinned, `${pinned}-other`]
}

function modelValue(type: string | undefined, pinned: unknown): unknown {
  switch (type) {
    case 'number':
    case 'integer':
      return 7_919
    case 'boolean':
      return pinned !== true
    case 'array':
      return ['model-value']
    case 'object':
      return { modelValue: true }
    default:
      return 'model-value'
  }
}

function tryRun(transform: (params: Params) => Params, params: Params): Params | undefined {
  try {
    return transform(params)
  } catch {
    return undefined
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const violations: string[] = []
const matchedAllowances = new Set<string>()
let pairsChecked = 0

for (const block of getAllBlocks()) {
  if (blockFilter && block.type !== blockFilter) continue
  if (!block.tools?.access?.length) continue
  const operationField = block.subBlocks.find((subBlock) => subBlock.id === 'operation')
  const operations = operationField ? optionIds(operationField, {}) : [undefined]
  // canonical-index-unscoped: a tool call never runs in trigger mode, as in `transformBlockTool`.
  const canonicalGroups = Object.values(buildCanonicalIndex(block.subBlocks).groupsById).filter(
    isCanonicalPair
  )

  for (const operation of operations) {
    let toolId: string | null = null
    try {
      toolId = resolveBlockToolId(block, operation ? { operation } : {}, operation)
    } catch {
      continue
    }
    const tool = toolId ? getTool(toolId) : undefined
    if (!tool) continue
    const toolParams = tool.params as Record<string, { type?: string; visibility?: string }>
    const context: Params = operation ? { operation } : {}

    const seeded: Params = { ...context }
    for (const subBlock of block.subBlocks) {
      if (subBlock.id === 'operation' || SKIPPED_FIELD_TYPES.has(subBlock.type)) continue
      const value = encode(seededValue(subBlock, context))
      if (value !== undefined) seeded[subBlock.id] = value
    }

    const blockOnlyFields = block.subBlocks.filter(
      (subBlock) => subBlock.id !== 'operation' && !Object.hasOwn(toolParams, subBlock.id)
    )
    for (const field of blockOnlyFields) {
      const values = pinValues(field, context)
      if (!values) continue
      const [pinned, other] = values
      const stored = omitConditionHiddenParams(
        block.subBlocks,
        { ...seeded, [field.id]: pinned },
        operation
      )
      if (!isNonEmpty(stored[field.id])) continue
      const storedOther = { ...stored, [field.id]: other }

      const transformFor = (storedParams: Params) =>
        buildBlockToolParamsTransform({
          operation,
          blockSubBlocks: block.subBlocks,
          blockParamsFn: block.tools.config?.params as
            | ((params: Params, context?: { operation?: string }) => Params)
            | undefined,
          blockInputDefs: block.inputs as Record<string, unknown> | undefined,
          toolParams,
          canonicalGroups,
          scopedCanonicalModes: undefined,
          storedParams,
        }).paramsTransform
      const transform = transformFor(stored)
      const transformOther = transformFor(storedOther)
      if (!transform || !transformOther) continue
      const call = (t: typeof transform, storedParams: Params, modelArgs: Params) =>
        tryRun(t, mergeToolParameters(storedParams, modelArgs))

      const base = call(transform, stored, {})
      const baseOther = call(transformOther, storedOther, {})
      if (!base || !baseOther) continue

      for (const [paramId, param] of Object.entries(toolParams)) {
        if (param.visibility !== 'user-or-llm' && param.visibility !== 'llm-only') continue
        if (isNonEmpty(stored[paramId]) || same(base[paramId], baseOther[paramId])) continue
        pairsChecked++
        const probe = { [paramId]: modelValue(param.type, base[paramId]) }
        const withModel = call(transform, stored, probe)
        if (!withModel || same(withModel[paramId], base[paramId])) continue
        const withModelOther = call(transformOther, storedOther, probe)
        if (!withModelOther || !same(withModelOther[paramId], withModel[paramId])) continue

        const key = `${block.type}/${operation ?? '-'}/${paramId}<-${field.id}`
        if (key in ALLOWED) {
          matchedAllowances.add(key)
          continue
        }
        violations.push(key)
      }
    }
  }
}

const staleAllowances = blockFilter
  ? []
  : Object.keys(ALLOWED).filter((key) => !matchedAllowances.has(key))

if (violations.length > 0 || staleAllowances.length > 0) {
  if (violations.length > 0) {
    console.error(
      `✗ ${violations.length} tool param(s) let the model's argument replace a value pinned under a block-only field:`
    )
    for (const violation of violations) console.error(`  ${violation}`)
    console.error(
      "\n  In the block's mapper, prefer the pinned field when it is set: `blockFieldOrToolArg(context, params.field, params.toolParam)` from `@/blocks/utils`, and never spread the merged params after a mapped key. If the model is meant to win, add the pair to ALLOWED in this script with the reason."
    )
  }
  if (staleAllowances.length > 0) {
    console.error(`✗ ${staleAllowances.length} ALLOWED entr(ies) no longer match; remove them:`)
    for (const key of staleAllowances) console.error(`  ${key}`)
  }
  process.exit(1)
}

console.log(`✓ pinned tool params (${pairsChecked} pinned field/tool param pairs checked)`)
process.exit(0)
