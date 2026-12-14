import { isPlainRecord, omit } from '@sim/utils/object'
import { scopeCanonicalModesForTool } from '@sim/workflow-code/catalog/canonical-index'
import type { BlockState, SubBlockState } from '@sim/workflow-types/workflow'
import { isEqual } from 'es-toolkit'
import { diffBlock } from '@/lib/workflows/code/apply/graph-diff'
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

type Blocks = Record<string, BlockState>

/** Block attributes that change neither what a block runs nor when, so a confirmation outlives them. */
const INERT_ATTRIBUTES: ReadonlySet<string> = new Set([
  'name',
  'outputs',
  'locked',
  'data.pendingConnections',
])

/** The flags a save stores as `false` when a write leaves them out. */
const UNSET_FLAGS = { advancedMode: false, triggerMode: false, errorEnabled: false }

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

/** Whether anything but the block's confirmations differs, unset and null being the same. */
function changedBesides(keys: string[], before: BlockState, block: BlockState): boolean {
  const fields = new Set([
    ...Object.keys(before.subBlocks ?? {}),
    ...Object.keys(block.subBlocks ?? {}),
  ])
  return (
    [...fields].some(
      (field) =>
        !keys.includes(field) &&
        !isEqual(before.subBlocks?.[field]?.value ?? null, block.subBlocks?.[field]?.value ?? null)
    ) ||
    Boolean(
      diffBlock({ ...UNSET_FLAGS, ...before }, { ...UNSET_FLAGS, ...block })?.attributes.some(
        (name) => !INERT_ATTRIBUTES.has(name)
      )
    )
  )
}

/** One tool-list entry: the confirmations it holds, and everything else that decides what it runs. */
interface ConfirmedEntry {
  index: number
  confirmations: Record<string, unknown>
  runs: unknown
}

function confirmedEntries(block: BlockState | undefined, field: string): ConfirmedEntry[] {
  const entries = coerceObjectArray(block?.subBlocks?.[field]?.value).array ?? []
  return entries.flatMap((entry, index) => {
    if (!isPlainRecord(entry) || !isPlainRecord(entry.params)) return []
    const { type, params } = entry
    const given = confirmationKeys(type).filter((key) => !isDeclinedConfirmation(params[key]))
    if (given.length === 0) return []
    return {
      index,
      confirmations: Object.fromEntries(given.map((key) => [key, params[key]])),
      runs: {
        type,
        operation: entry.operation ?? params.operation,
        params: omit(params, [...given, 'operation']),
        usageControl: entry.usageControl ?? 'auto',
        usageControlExpression: entry.usageControlExpression,
        canonicalModes: scopeCanonicalModesForTool(
          block?.data?.canonicalModes,
          index,
          typeof type === 'string' ? type : undefined
        ),
      },
    }
  })
}

/**
 * Takes back every confirmation a Copilot write from `base` to `blocks` gives or reuses, without
 * touching either graph. Only a person confirms, and only what they saw, so a confirmation stays
 * just where the stored block (or tool-list entry) already held it and nothing else on it changed:
 *
 * - `given`: the stored graph held no such confirmation. A caller that can refuse a write does.
 * - `cleared`: a person gave it, and the write changed what it would now confirm.
 *
 * A confirmation the block's current operation does not read is judged too: switching the
 * operation would bring it into effect.
 */
export function takeBackHumanConfirmations(
  base: Blocks,
  blocks: Blocks
): { blocks: Blocks; given: HumanConfirmationFinding[]; cleared: HumanConfirmationFinding[] } {
  const given: HumanConfirmationFinding[] = []
  const cleared: HumanConfirmationFinding[] = []
  const result = { ...blocks }

  for (const [blockId, block] of Object.entries(blocks)) {
    const before = base[blockId]?.type === block.type ? base[blockId] : undefined
    const takeBack = (
      stored: boolean,
      field: string,
      key: string,
      value: unknown,
      nextValue: unknown,
      subject = `Block type "${block.type}"`
    ) => {
      const message = stored
        ? `${subject}: "${key}" was cleared because Copilot changed what a person had confirmed. Ask the user to confirm it again in the workflow editor.`
        : humanConfirmationMessage(subject, [key])
      const findings = stored ? cleared : given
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

    const keys = confirmationKeys(block.type)
    for (const key of keys) {
      const value = block.subBlocks?.[key]?.value
      if (isDeclinedConfirmation(value)) continue
      const stored = before !== undefined && isEqual(before.subBlocks?.[key]?.value, value)
      if (stored && !changedBesides(keys, before, block)) continue
      takeBack(stored, key, key, value, null)
    }

    for (const { id: field, type } of getBlock(block.type)?.subBlocks ?? []) {
      if (type !== 'tool-input') continue
      const storedEntries = confirmedEntries(before, field)
      // Each stored entry vouches for one written entry, so a copy is never confirmed.
      const claim = (matches: (stored: ConfirmedEntry) => boolean) => {
        const at = storedEntries.findIndex(matches)
        if (at >= 0) storedEntries.splice(at, 1)
        return at >= 0
      }
      const changed = confirmedEntries(block, field).filter(
        ({ index: _index, ...entry }) =>
          !claim(({ index: _storedIndex, ...stored }) => isEqual(stored, entry))
      )
      for (const { index, confirmations } of changed) {
        const stored = claim((entry) => isEqual(entry.confirmations, confirmations))
        for (const [key, value] of Object.entries(confirmations)) {
          const entries = coerceObjectArray(result[blockId].subBlocks[field].value).array ?? []
          const nextValue = entries.map((entry, at) =>
            at === index && isPlainRecord(entry) && isPlainRecord(entry.params)
              ? { ...entry, params: omit(entry.params, [key]) }
              : entry
          )
          takeBack(stored, field, key, value, nextValue, `Tool ${index + 1} in "${field}"`)
        }
      }
    }
  }
  return { blocks: result, given, cleared }
}
