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
 * hold other than a seed (a field left at its seeded default lets the model's argument win),
 * finds the tool params the transform derives from it, and sends a model value for each. It
 * fails when the model's value changes the pinned output, unless the output is an object or list
 * that still follows the pinned field (a merge that keeps the pinned part, as Cal.com's attendee
 * does). A call the transform rejects passes.
 *
 * A pair where the model is meant to win goes in `ALLOWED` with its reason; an entry that no
 * longer matches fails, so the list cannot go stale.
 *
 * The full run splits the blocks across one process per core (up to {@link MAX_SHARDS}) and merges
 * their findings, since one process took about two minutes and held up the whole lint job.
 *
 * Usage:
 *   bun run apps/sim/scripts/check-pinned-tool-params.ts
 *   bun run apps/sim/scripts/check-pinned-tool-params.ts --block=slack_v2
 */

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

process.env.LOG_LEVEL ??= 'ERROR'

/** A fixed clock, so a mapper that stamps the current time maps the same row the same way twice. */
const FIXED_NOW = Date.UTC(2026, 0, 1)
class FixedDate extends Date {
  constructor(value?: string | number | Date) {
    super(value ?? FIXED_NOW)
  }

  static override now() {
    return FIXED_NOW
  }
}
Object.defineProperty(globalThis, 'Date', { value: FixedDate })

const LINEAR_TIER_DISPLAY_NAME =
  'The display name only defaults to the pinned tier name while the row leaves Display Name blank.'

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
  'linear/linear_create_customer_tier/displayName<-tierName': LINEAR_TIER_DISPLAY_NAME,
  'linear_v2/linear_create_customer_tier/displayName<-tierName': LINEAR_TIER_DISPLAY_NAME,
  'logs_v2/query/startDate<-timeRange':
    'Explicit dates override the Time Range preset, as the block documents; the preset only fills a missing start.',
  'microsoft_dynamics_365/list_records/entitySetName<-recordType':
    'Record Type is not a tool param, so an agent tool row never shows it; the model names the entity set and the tool validates it.',
  'slack/ephemeral/text<-messageFormat': SLACK_BLOCKS_TEXT,
  'slack/send/text<-messageFormat': SLACK_BLOCKS_TEXT,
  'slack/update/text<-messageFormat': SLACK_BLOCKS_TEXT,
  'slack_v2/ephemeral/text<-messageFormat': SLACK_BLOCKS_TEXT,
  'slack_v2/send/text<-messageFormat': SLACK_BLOCKS_TEXT,
  'slack_v2/update/text<-messageFormat': SLACK_BLOCKS_TEXT,
}

/** What one shard found; the full run merges these before judging the allowances. */
interface ShardReport {
  violations: string[]
  matchedAllowances: string[]
  unresolved: string[]
  pairsChecked: number
  rejectedPins: number
}

const MAX_SHARDS = 4
const SHARD_FLAG = '--shard='

const blockFilter = process.argv
  .slice(2)
  .find((arg) => arg.startsWith('--block='))
  ?.slice('--block='.length)

const shardArg = process.argv
  .slice(2)
  .find((arg) => arg.startsWith(SHARD_FLAG))
  ?.slice(SHARD_FLAG.length)
const shard = shardArg
  ? (() => {
      const [index, count] = shardArg.split('/').map(Number)
      if (!Number.isInteger(index) || !Number.isInteger(count) || index < 0 || index >= count) {
        throw new Error(`Invalid ${SHARD_FLAG}${shardArg}; expected <index>/<count>`)
      }
      return { index, count }
    })()
  : undefined

/** Runs every shard as its own process, each loading the registry once, and merges what they found. */
async function runShards(count: number): Promise<ShardReport> {
  const reports = await Promise.all(
    Array.from({ length: count }, async (_, index) => {
      const child = spawn(
        process.execPath,
        [fileURLToPath(import.meta.url), `${SHARD_FLAG}${index}/${count}`],
        { stdio: ['ignore', 'pipe', 'inherit'], env: process.env }
      )
      let stdout = ''
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdout += chunk
      })
      const exitCode = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject).once('close', resolve)
      })
      if (exitCode !== 0) throw new Error(`Shard ${index}/${count} exited with ${exitCode}`)
      try {
        return JSON.parse(stdout) as ShardReport
      } catch {
        throw new Error(
          `Shard ${index}/${count} printed something other than its report: ${stdout.slice(0, 200)}`
        )
      }
    })
  )
  return {
    violations: reports.flatMap((report) => report.violations),
    matchedAllowances: reports.flatMap((report) => report.matchedAllowances),
    unresolved: reports.flatMap((report) => report.unresolved),
    pairsChecked: reports.reduce((sum, report) => sum + report.pairsChecked, 0),
    rejectedPins: reports.reduce((sum, report) => sum + report.rejectedPins, 0),
  }
}

const shardCount = Math.min(MAX_SHARDS, Math.max(1, navigator.hardwareConcurrency))
/** Prints the verdict on everything checked and exits: non-zero on a finding or a stale allowance. */
function report(found: ShardReport): never {
  const violations = [...new Set(found.violations)]
  const matched = new Set(found.matchedAllowances)
  const staleAllowances = blockFilter ? [] : Object.keys(ALLOWED).filter((key) => !matched.has(key))

  if (violations.length > 0 || staleAllowances.length > 0 || found.unresolved.length > 0) {
    if (found.unresolved.length > 0) {
      console.error(
        `✗ ${found.unresolved.length} operation(s) resolve to no registered tool, so they went unchecked:`
      )
      for (const operation of found.unresolved) console.error(`  ${operation}`)
    }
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

  console.log(
    `✓ pinned tool params (${found.pairsChecked} pinned field/tool param pairs checked; ${found.rejectedPins} pinned rows the transform rejects, so those calls fail)`
  )
  process.exit(0)
}

if (!blockFilter && !shard && shardCount > 1) report(await runShards(shardCount))

const { buildCanonicalIndex, isCanonicalPair } = await import(
  '@sim/workflow-code/catalog/canonical-index'
)
const { omitConditionHiddenParams } = await import('@/lib/workflows/tool-input/hidden-params')
const { resolveBlockToolId } = await import('@/lib/workflows/tool-input/identity')
const { getAllBlocks } = await import('@/blocks/registry')
const { buildBlockToolParamsTransform, findSeededBlockFields, seededToolParamValues } =
  await import('@/providers/utils')
const { isNonEmpty, mergeToolParameters } = await import('@/tools/merge-params')
const { getTool } = await import('@/tools/utils')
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
 * Each value the field can hold other than a seed (a seed was never chosen, so it does not pin),
 * paired with a different value that tells which tool params follow the field.
 */
function pinValues(subBlock: SubBlock, values: Params): Array<[string, string]> {
  if (SKIPPED_FIELD_TYPES.has(subBlock.type)) return []
  const seeds = seededToolParamValues(subBlock, values)
  const choices =
    subBlock.type === 'switch'
      ? ['true', 'false']
      : subBlock.type === 'dropdown' || subBlock.type === 'combobox'
        ? optionIds(subBlock, values).filter((id) => id !== '')
        : undefined
  if (!choices) {
    const pinned = `pinned-${subBlock.id}`
    return [[pinned, `${pinned}-other`]]
  }
  return choices
    .filter((pinned) => !seeds.has(pinned))
    .map((pinned) => [pinned, choices.find((id) => id !== pinned) ?? `${pinned}-other`])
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
/** Pinned rows the transform rejects outright: such a call fails, so the model cannot win. */
let rejectedPins = 0

for (const [blockIndex, block] of getAllBlocks().entries()) {
  if (blockFilter && block.type !== blockFilter) continue
  if (shard && blockIndex % shard.count !== shard.index) continue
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
      const [value] = seededToolParamValues(subBlock, operationValues)
      if (value !== undefined) seeded[subBlock.id] = value
    }

    // A row with every required field filled, for mappers that reject a row holding only seeds.
    const filled: Params = { ...seeded }
    for (const subBlock of block.subBlocks) {
      if (subBlock.id === 'operation' || filled[subBlock.id] !== undefined) continue
      if (subBlock.type === 'oauth-input') filled[subBlock.id] = 'credential-1'
      else if (subBlock.required && !SKIPPED_FIELD_TYPES.has(subBlock.type)) {
        filled[subBlock.id] = optionIds(subBlock, operationValues)[0] ?? `filled-${subBlock.id}`
      }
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
        const rows = [seeded, filled].map((base) =>
          omitConditionHiddenParams(
            block.subBlocks,
            { ...base, ...revealingValues(field, base), [field.id]: pinned },
            operation
          )
        )
        if (!isNonEmpty(rows[0][field.id])) continue
        // Each row pins the same keys as its variant, so one transform serves both.
        const accepted = rows
          .map((stored) => {
            const storedOther = { ...stored, [field.id]: other }
            const transform = transformFor(stored)
            const base = transform && call(transform, stored, {})
            const baseOther = transform && call(transform, storedOther, {})
            return transform && base && baseOther
              ? { stored, storedOther, transform, base, baseOther }
              : undefined
          })
          .find((row) => row !== undefined)
        if (!accepted) {
          rejectedPins++
          continue
        }
        const { stored, storedOther, transform, base, baseOther } = accepted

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

        // Values held by fields still at their seeds: those yield to the model by design.
        const seededValues = [
          ...findSeededBlockFields(
            block.subBlocks,
            stored,
            new Set(Object.keys(toolParams)),
            operation
          ),
        ].map((id) => stored[id])

        for (const [paramId] of modelParams) {
          if (same(base[paramId], baseOther[paramId])) continue
          if (seededValues.some((value) => same(value, base[paramId]))) continue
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

const found: ShardReport = {
  violations: [...violations],
  matchedAllowances: [...matchedAllowances],
  unresolved,
  pairsChecked,
  rejectedPins,
}
if (shard) {
  // Exit only once the pipe has the whole report: exiting straight after a large write cuts it off.
  process.stdout.write(JSON.stringify(found), () => process.exit(0))
} else {
  report(found)
}
