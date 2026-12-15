import { isPlainRecord, omit } from '@sim/utils/object'
import type { BlockState, SubBlockState } from '@sim/workflow-types/workflow'
import { isEqual, mapValues } from 'es-toolkit'
import { diffGraphs, type SourceGraph } from '@/lib/workflows/code/apply/graph-diff'
import { coerceObjectArray } from '@/lib/workflows/persistence/remap-internal-ids'
import { getBlock } from '@/blocks/registry'
import {
  humanConfirmationMessage,
  humanConfirmationParams,
  isDeclinedConfirmation,
} from '@/tools/human-confirmation'

/** A confirmation taken back from a Copilot write. */
interface HumanConfirmationFinding {
  blockId: string
  blockType: string
  /** The subblock written: the confirmation itself, or the `tool-input` list holding it. */
  field: string
  value: unknown
  message: string
}

/**
 * Block attributes that change neither what a block runs nor when, so a confirmation outlives
 * them. A name is not one: references resolve blocks by name.
 */
const INERT_ATTRIBUTES: ReadonlySet<string> = new Set([
  'outputs',
  'locked',
  'data.pendingConnections',
])

/** A tool-list entry's editor state, which changes nothing it runs. */
const INERT_ENTRY_KEYS = ['isExpanded']

/** The flags a save stores as `false` when a write leaves them out. */
const UNSET_FLAGS = { advancedMode: false, triggerMode: false, errorEnabled: false }

/** A workflow as a write leaves it, with its variables when the write sets them. */
type ConfirmationScope = SourceGraph & { variables?: unknown }

/** The parts of a block, stored or written, that hold its confirmations. */
interface ConfirmableBlock {
  type: string
  subBlocks?: Record<string, { value?: unknown } | undefined>
}

/** Every key a block type stores a confirmation under: tool param ids and their subblock ids. */
function confirmationKeys(blockType: unknown): string[] {
  const block = typeof blockType === 'string' ? getBlock(blockType) : undefined
  const params = new Set((block?.tools?.access ?? []).flatMap((id) => humanConfirmationParams(id)))
  if (params.size === 0) return []
  for (const subBlock of block?.subBlocks ?? []) {
    if (subBlock.canonicalParamId && params.has(subBlock.canonicalParamId)) params.add(subBlock.id)
  }
  return [...params]
}

function toolListFields(blockType: string): string[] {
  return (getBlock(blockType)?.subBlocks ?? [])
    .filter(({ type }) => type === 'tool-input')
    .map(({ id }) => id)
}

/** A tool-list entry without its confirmations, given or declined. */
function entryWithoutConfirmations(entry: unknown): unknown {
  if (!isPlainRecord(entry) || !isPlainRecord(entry.params)) return entry
  return { ...entry, params: omit(entry.params, confirmationKeys(entry.type)) }
}

/** What a field runs on, confirmations aside: tool lists entry by entry, unset and null alike. */
function runnableValue(block: BlockState, field: string): unknown {
  const value = block.subBlocks?.[field]?.value ?? null
  if (!toolListFields(block.type).includes(field)) return value
  return (coerceObjectArray(value).array ?? []).map((entry) => {
    const runs = entryWithoutConfirmations(entry)
    if (!isPlainRecord(runs)) return runs
    return { ...omit(runs, INERT_ENTRY_KEYS), usageControl: runs.usageControl ?? 'auto' }
  })
}

/**
 * Whether a write changes anything the workflow runs, its confirmations aside: a block, its name,
 * a field, what decides when or as what a block runs, an edge, or a variable. A confirmed block
 * can take its target from any of these, so a change anywhere may change what a person agreed to.
 */
function runsChanged(base: ConfirmationScope, target: ConfirmationScope): boolean {
  const withFlags = ({ blocks, edges }: SourceGraph): SourceGraph => ({
    blocks: mapValues(blocks, (block) => ({ ...UNSET_FLAGS, ...block })),
    edges,
  })
  const diff = diffGraphs(withFlags(base), withFlags(target))
  if (diff.added.length > 0 || diff.removed.length > 0) return true
  if (diff.edgesAdded.length > 0 || diff.edgesRemoved.length > 0) return true
  const fieldChanged = ({ id, subBlocks }: { id: string; subBlocks: string[] }) => {
    const before = base.blocks[id]
    const after = target.blocks[id]
    if (!before || !after) return true
    const keys = confirmationKeys(after.type)
    return subBlocks.some(
      (field) =>
        !keys.includes(field) && !isEqual(runnableValue(before, field), runnableValue(after, field))
    )
  }
  if (
    diff.modified.some(
      (change) =>
        change.attributes.some((name) => !INERT_ATTRIBUTES.has(name)) || fieldChanged(change)
    )
  ) {
    return true
  }
  return target.variables !== undefined && !isEqual(base.variables ?? {}, target.variables)
}

/** One confirmed tool-list entry: where it sits, and the confirmations it holds. */
interface ConfirmedEntry {
  index: number
  confirmations: Record<string, unknown>
}

function confirmedEntries(block: ConfirmableBlock | undefined, field: string): ConfirmedEntry[] {
  const entries = coerceObjectArray(block?.subBlocks?.[field]?.value).array ?? []
  return entries.flatMap((entry, index) => {
    if (!isPlainRecord(entry) || !isPlainRecord(entry.params)) return []
    const { params } = entry
    const given = confirmationKeys(entry.type).filter((key) => !isDeclinedConfirmation(params[key]))
    if (given.length === 0) return []
    return { index, confirmations: Object.fromEntries(given.map((key) => [key, params[key]])) }
  })
}

/**
 * Takes back every confirmation a Copilot write from `base` to `target` gives or reuses, without
 * touching either graph. Only a person confirms, and only what they saw, so a confirmation stays
 * only where the stored block (or the tool-list entry in the same place) already held it and the
 * write changes nothing the workflow runs. Moving blocks on the canvas changes nothing it runs.
 *
 * - `given`: the stored graph held no such confirmation. A caller that can refuse a write does.
 * - `cleared`: a person gave it, and the write changed the workflow it is in.
 *
 * A confirmation the block's current operation does not read is judged too: switching the
 * operation would bring it into effect. What a run is given, and what a workflow reads from
 * outside itself (tables, files, secrets), a person vouches for when they run it; a run Copilot
 * starts never sends a confirmed action (see `tools/index.ts`).
 */
export function takeBackHumanConfirmations(
  base: ConfirmationScope,
  target: ConfirmationScope
): {
  blocks: SourceGraph['blocks']
  given: HumanConfirmationFinding[]
  cleared: HumanConfirmationFinding[]
} {
  const given: HumanConfirmationFinding[] = []
  const cleared: HumanConfirmationFinding[] = []
  const result = { ...target.blocks }
  let changed: boolean | undefined
  /** Judged only once a stored confirmation could stay, so a write that keeps none skips it. */
  const workflowChanged = () => {
    changed ??= runsChanged(base, target)
    return changed
  }

  for (const [blockId, block] of Object.entries(target.blocks)) {
    const stored = base.blocks[blockId]
    const before = stored?.type === block.type ? stored : undefined
    const takeBack = (
      wasStored: boolean,
      field: string,
      key: string,
      value: unknown,
      nextValue: unknown,
      subject = `Block type "${block.type}"`
    ) => {
      const message = wasStored
        ? `${subject}: "${key}" was cleared because Copilot changed this workflow after a person confirmed it. Ask the user to confirm it again in the workflow editor.`
        : humanConfirmationMessage(subject, [key])
      const findings = wasStored ? cleared : given
      findings.push({ blockId, blockType: block.type, field, value, message })
      const { subBlocks } = result[blockId]
      result[blockId] = {
        ...result[blockId],
        subBlocks: {
          ...subBlocks,
          [field]: { ...subBlocks[field], value: nextValue as SubBlockState['value'] },
        },
      }
    }

    for (const key of confirmationKeys(block.type)) {
      const value = block.subBlocks?.[key]?.value
      if (isDeclinedConfirmation(value)) continue
      const wasStored = before !== undefined && isEqual(before.subBlocks?.[key]?.value, value)
      if (wasStored && !workflowChanged()) continue
      takeBack(wasStored, key, key, value, null)
    }

    for (const field of toolListFields(block.type)) {
      const storedEntries = confirmedEntries(before, field)
      for (const { index, confirmations } of confirmedEntries(block, field)) {
        // Each stored entry vouches for one written entry, so a copy is never confirmed.
        const at = storedEntries.findIndex((entry) => isEqual(entry.confirmations, confirmations))
        const inPlace = at >= 0 && storedEntries[at].index === index
        if (at >= 0) storedEntries.splice(at, 1)
        if (inPlace && !workflowChanged()) continue
        for (const [key, value] of Object.entries(confirmations)) {
          const entries = coerceObjectArray(result[blockId].subBlocks[field].value).array ?? []
          const nextValue = entries.map((entry, position) =>
            position === index && isPlainRecord(entry) && isPlainRecord(entry.params)
              ? { ...entry, params: omit(entry.params, [key]) }
              : entry
          )
          takeBack(at >= 0, field, key, value, nextValue, `Tool ${index + 1} in "${field}"`)
        }
      }
    }
  }
  return { blocks: result, given, cleared }
}

/** Whether any block, or any of its tool-list entries, holds a confirmation a person gave. */
export function holdsHumanConfirmation(blocks: Record<string, ConfirmableBlock>): boolean {
  return Object.values(blocks).some(
    (block) =>
      confirmationKeys(block.type).some(
        (key) => !isDeclinedConfirmation(block.subBlocks?.[key]?.value)
      ) || toolListFields(block.type).some((field) => confirmedEntries(block, field).length > 0)
  )
}

/** A block's subblocks with every confirmation taken out, for a copy no person has confirmed. */
export function subBlocksWithoutHumanConfirmations<T extends ConfirmableBlock['subBlocks']>(
  blockType: string,
  subBlocks: T
): T {
  if (!subBlocks) return subBlocks
  const result: Record<string, { value?: unknown } | undefined> = { ...subBlocks }
  for (const key of confirmationKeys(blockType)) {
    const subBlock = result[key]
    if (subBlock && !isDeclinedConfirmation(subBlock.value))
      result[key] = { ...subBlock, value: null }
  }
  for (const field of toolListFields(blockType)) {
    const subBlock = result[field]
    if (!subBlock || confirmedEntries({ type: blockType, subBlocks }, field).length === 0) continue
    const entries = coerceObjectArray(subBlock.value).array ?? []
    result[field] = { ...subBlock, value: entries.map(entryWithoutConfirmations) }
  }
  return result as T
}

/** The blocks with every confirmation taken out, for a copy no person has confirmed. */
export function withoutHumanConfirmations<T extends ConfirmableBlock>(
  blocks: Record<string, T>
): Record<string, T> {
  return mapValues(blocks, (block) => ({
    ...block,
    subBlocks: subBlocksWithoutHumanConfirmations(block.type, block.subBlocks),
  }))
}

/** Whether Copilot makes the request, so what it writes cannot stand in for a person's confirmation. */
export function isCopilotWrite(principal: { kind: string; serviceId?: string }): boolean {
  return principal.kind === 'delegated' && principal.serviceId === 'copilot'
}
