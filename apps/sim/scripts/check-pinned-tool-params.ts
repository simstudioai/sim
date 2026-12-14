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
 * For every block, operation and block-only field, this pins the field with each value it can
 * hold (its seeded default counts: the person saw it and saved the block with it), finds the
 * tool params the transform derives from it, and sends a model value for each. It fails when the
 * model's value changes the pinned output, unless the output is an object or list that still
 * follows the pinned field (a merge that keeps the pinned part, as Cal.com's attendee does). A
 * call the transform rejects passes.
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

/** Blocks whose tool is the model provider, resolved per run rather than from the registry. */
const MODEL_BLOCKS = new Set(['agent', 'evaluator', 'router', 'router_v2'])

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
const { encodeToolParamValue } = await import('@/tools/param-shape')
const { canonicalJson, isRecordLike } = await import('@sim/utils/object')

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

/**
 * The value a field is seeded with for this operation, as the editor seeds it: `value()` with the
 * operation known, then `defaultValue`, then a dropdown's first option.
 */
function seededValue(subBlock: SubBlock, values: Params): string | undefined {
  let seeded: unknown
  try {
    seeded = typeof subBlock.value === 'function' ? subBlock.value(values) : undefined
  } catch {}
  seeded ??= subBlock.defaultValue
  if (seeded === undefined && (subBlock.type === 'dropdown' || subBlock.type === 'combobox')) {
    seeded = optionIds(subBlock, values)[0]
  }
  return encodeToolParamValue(seeded) || undefined
}

/**
 * Each value to pin the field with (its seed and, for a choice, every option), paired with a
 * different value that tells which tool params follow the field.
 */
function pinValues(subBlock: SubBlock, values: Params): Array<[string, string]> {
  if (SKIPPED_FIELD_TYPES.has(subBlock.type)) return []
  const seeded = seededValue(subBlock, values)
  if (subBlock.type === 'switch') {
    return [
      ['true', 'false'],
      ['false', 'true'],
    ]
  }
  if (subBlock.type === 'dropdown' || subBlock.type === 'combobox') {
    const ids = optionIds(subBlock, values).filter((id) => id !== '')
    const pins = [...new Set([...(seeded === undefined ? [] : [seeded]), ...ids])]
    return pins.map((pinned) => [pinned, pins.find((id) => id !== pinned) ?? `${pinned}-other`])
  }
  const pinned = seeded ?? `pinned-${subBlock.id}`
  return [[pinned, `${pinned}-other`]]
}

/**
 * The sibling values that show the field: each condition clause on a field other than the
 * operation, set to its first required value, so a field shown only for a non-default sibling
 * (a sharing switch shown for the owner role) is checked too.
 */
function revealingValues(subBlock: SubBlock, values: Params): Params {
  let condition: SubBlock['condition']
  try {
    condition =
      typeof subBlock.condition === 'function' ? subBlock.condition(values) : subBlock.condition
  } catch {
    return {}
  }
  if (!condition) return {}
  const revealed: Params = {}
  for (const clause of [condition, condition.and]) {
    if (!clause || clause.not || clause.field === 'operation' || clause.value === undefined)
      continue
    const [required] = Array.isArray(clause.value) ? clause.value : [clause.value]
    if (required !== undefined) revealed[clause.field] = String(required)
  }
  return revealed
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

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b)

const violations = new Set<string>()
const matchedAllowances = new Set<string>()
const unresolved: string[] = []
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
    } catch {}
    const tool = toolId ? getTool(toolId) : undefined
    if (!tool) {
      if (!MODEL_BLOCKS.has(block.type)) unresolved.push(`${block.type}/${operation ?? '-'}`)
      continue
    }
    const toolParams = tool.params as Record<
      string,
      { type?: string; visibility?: string; requiresHumanConfirmation?: boolean }
    >
    const operationValues: Params = operation ? { operation } : {}

    const seeded: Params = { ...operationValues }
    for (const subBlock of block.subBlocks) {
      if (subBlock.id === 'operation' || SKIPPED_FIELD_TYPES.has(subBlock.type)) continue
      const value = seededValue(subBlock, operationValues)
      if (value !== undefined) seeded[subBlock.id] = value
    }

    const blockOnlyFields = block.subBlocks.filter(
      (subBlock) => subBlock.id !== 'operation' && !Object.hasOwn(toolParams, subBlock.id)
    )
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
    const call = (transform: (params: Params) => Params, stored: Params, modelArgs: Params) =>
      tryRun(transform, mergeToolParameters(stored, modelArgs))

    for (const field of blockOnlyFields) {
      for (const [pinned, other] of pinValues(field, operationValues)) {
        const stored = omitConditionHiddenParams(
          block.subBlocks,
          { ...seeded, ...revealingValues(field, seeded), [field.id]: pinned },
          operation
        )
        if (!isNonEmpty(stored[field.id])) continue
        const storedOther = { ...stored, [field.id]: other }
        // Both rows pin the same keys, so one transform serves both.
        const transform = transformFor(stored)
        if (!transform) continue
        const base = call(transform, stored, {})
        const baseOther = call(transform, storedOther, {})
        if (!base || !baseOther) continue

        const modelParams = Object.entries(toolParams).filter(
          ([paramId, param]) =>
            // An undeclared visibility is offered to the model, as `createLLMToolSchema` reads it.
            (param.visibility ?? 'user-or-llm') !== 'user-only' &&
            param.visibility !== 'hidden' &&
            !param.requiresHumanConfirmation &&
            !isNonEmpty(stored[paramId])
        )
        // Every argument the model could send at once, so a different param that overrides the
        // pinned one (a "clear" flag) is caught too.
        const everyArg = Object.fromEntries(
          modelParams.map(([paramId, param]) => [paramId, modelValue(param.type, base[paramId])])
        )

        for (const [paramId] of modelParams) {
          if (same(base[paramId], baseOther[paramId])) continue
          pairsChecked++
          const replaced = [{ [paramId]: everyArg[paramId] }, everyArg].some((modelArgs) => {
            const withModel = call(transform, stored, modelArgs)
            if (!withModel || same(withModel[paramId], base[paramId])) return false
            // A pinned object or list can take the model's value in and keep its own part
            // (Cal.com's attendee); it loses only when the output stops following the field.
            if (!isRecordLike(base[paramId]) && !Array.isArray(base[paramId])) return true
            const withModelOther = call(transform, storedOther, modelArgs)
            return withModelOther !== undefined && same(withModelOther[paramId], withModel[paramId])
          })
          if (!replaced) continue

          const key = `${block.type}/${operation ?? '-'}/${paramId}<-${field.id}`
          if (key in ALLOWED) {
            matchedAllowances.add(key)
            continue
          }
          violations.add(key)
        }
      }
    }
  }
}

const staleAllowances = blockFilter
  ? []
  : Object.keys(ALLOWED).filter((key) => !matchedAllowances.has(key))

if (violations.size > 0 || staleAllowances.length > 0 || unresolved.length > 0) {
  if (unresolved.length > 0) {
    console.error(
      `✗ ${unresolved.length} operation(s) resolve to no registered tool, so they went unchecked:`
    )
    for (const operation of unresolved) console.error(`  ${operation}`)
  }
  if (violations.size > 0) {
    console.error(
      `✗ ${violations.size} tool param(s) let the model's argument replace a value pinned under a block-only field:`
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
