import { isPlainRecord, omit } from '@sim/utils/object'
import type { BlockState } from '@sim/workflow-types/workflow'
import { isEqual } from 'es-toolkit'
import { OPERATION_SUBBLOCK_ID } from '@/lib/permission-groups/operation-access'
import { buildSubBlockValues } from '@/lib/workflows/subblocks/visibility'
import { resolveBlockToolId } from '@/lib/workflows/tool-input/identity'
import { getBlock } from '@/blocks/registry'
import {
  humanConfirmationMessage,
  humanConfirmationParams,
  isDeclinedConfirmation,
} from '@/tools/human-confirmation'

/**
 * Copilot may leave a confirmation a person gave in the editor alone, but never give one or reuse
 * one: a write that leaves a destructive operation confirmed where the stored graph did not have
 * that same confirmation for that same block and tool is Copilot's own (`given`), and a write that
 * changes anything else on a block (or tool entry) a person confirmed would point that
 * confirmation at something the person never saw (`reused`), such as another device.
 */

/** A confirmation a write gives or reuses, on a block field or on one entry of a `tool-input` list. */
interface HumanConfirmationWrite {
  kind: 'given' | 'reused'
  blockId: string
  blockType: string
  /** The subblock written: the confirmation itself, or the `tool-input` list holding it. */
  field: string
  /** The entry of {@link field}'s tool list, when the confirmation is one of its params. */
  toolIndex?: number
  /** The confirmation's key: a subblock id, or a param of the tool entry. */
  param: string
  value: unknown
}

type Blocks = Record<string, BlockState | undefined>

/**
 * The tool a block, or a tool-list entry of that type, runs with these values, or `null` when it
 * cannot be told (an unknown type or operation).
 */
function resolveTool(blockType: unknown, values: Record<string, unknown>, operation?: unknown) {
  const block = typeof blockType === 'string' ? getBlock(blockType) : undefined
  if (!block?.tools) return null
  try {
    return resolveBlockToolId(block, values, typeof operation === 'string' ? operation : undefined)
  } catch {
    return null
  }
}

/**
 * The keys a confirmation is stored under, as tool param ids and the subblock ids holding them:
 * the resolved tool's own, or every tool's of the type when the tool cannot be told.
 */
function confirmationKeys(blockType: unknown, toolId: string | null): Set<string> {
  const block = typeof blockType === 'string' ? getBlock(blockType) : undefined
  const tools = toolId ? [toolId] : (block?.tools?.access ?? [])
  const params = new Set(tools.flatMap((id) => humanConfirmationParams(id)))
  if (params.size === 0) return params
  const keys = new Set(params)
  for (const subBlock of block?.subBlocks ?? []) {
    if (params.has(subBlock.canonicalParamId ?? subBlock.id)) keys.add(subBlock.id)
  }
  return keys
}

function subBlockValue(block: BlockState | undefined, field: string): unknown {
  return block?.subBlocks?.[field]?.value
}

function toolEntries(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string') return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function entryParams(entry: unknown): Record<string, unknown> {
  return isPlainRecord(entry) && isPlainRecord(entry.params) ? entry.params : {}
}

/** What a tool-list entry runs: its type and tool, or its type and operation when no tool resolves. */
function entryIdentity(entry: unknown): { type: unknown; toolId: string | null; tool: unknown } {
  if (!isPlainRecord(entry)) return { type: undefined, toolId: null, tool: undefined }
  const params = entryParams(entry)
  const operation = entry.operation ?? params.operation
  const toolId = resolveTool(entry.type, params, operation)
  return { type: entry.type, toolId, tool: toolId ?? operation ?? null }
}

function blockTool(block: BlockState): string | null {
  return resolveTool(block.type, buildSubBlockValues(block.subBlocks ?? {}))
}

/**
 * Every confirmation `target` gives that `base` (the graph before the write) did not already hold
 * for the same block running the same tool. Only the confirmation of the tool a block or entry
 * now runs is judged, so one left over from another operation is not. Only `blockIds` are judged
 * when given.
 */
export function findHumanConfirmationWrites(
  base: Blocks,
  target: Blocks,
  blockIds: Iterable<string> = Object.keys(target)
): HumanConfirmationWrite[] {
  const writes: HumanConfirmationWrite[] = []
  for (const blockId of blockIds) {
    const block = target[blockId]
    if (!block) continue
    const before = base[blockId]?.type === block.type ? base[blockId] : undefined
    const toolId = blockTool(block)
    const sameTool =
      before !== undefined &&
      isEqual(
        blockTool(before) ?? subBlockValue(before, OPERATION_SUBBLOCK_ID) ?? null,
        toolId ?? subBlockValue(block, OPERATION_SUBBLOCK_ID) ?? null
      )

    const keys = confirmationKeys(block.type, toolId)
    const othersChanged = () =>
      [...new Set([...Object.keys(before?.subBlocks ?? {}), ...Object.keys(block.subBlocks ?? {})])]
        .filter((field) => !keys.has(field))
        .some((field) => !isEqual(subBlockValue(before, field), subBlockValue(block, field)))
    for (const field of keys) {
      const value = subBlockValue(block, field)
      if (isDeclinedConfirmation(value)) continue
      const kind =
        !sameTool || !isEqual(subBlockValue(before, field), value)
          ? 'given'
          : othersChanged()
            ? 'reused'
            : undefined
      if (kind) writes.push({ kind, blockId, blockType: block.type, field, param: field, value })
    }

    for (const subBlock of getBlock(block.type)?.subBlocks ?? []) {
      if (subBlock.type !== 'tool-input') continue
      const field = subBlock.id
      const previous = toolEntries(subBlockValue(before, field)).map((old) => ({
        identity: entryIdentity(old),
        params: entryParams(old),
      }))
      toolEntries(subBlockValue(block, field)).forEach((entry, toolIndex) => {
        const identity = entryIdentity(entry)
        const params = entryParams(entry)
        for (const param of confirmationKeys(identity.type, identity.toolId)) {
          const value = params[param]
          if (isDeclinedConfirmation(value)) continue
          const kept = previous.filter(
            (old) =>
              old.identity.type === identity.type &&
              isEqual(old.identity.tool, identity.tool) &&
              isEqual(old.params[param], value)
          )
          const fixedArgs = omit(params, [param])
          const kind =
            kept.length === 0
              ? 'given'
              : kept.some((old) => isEqual(omit(old.params, [param]), fixedArgs))
                ? undefined
                : 'reused'
          if (kind) {
            writes.push({ kind, blockId, blockType: block.type, field, toolIndex, param, value })
          }
        }
      })
    }
  }
  return writes
}

/** Why a write's confirmation is refused or cleared, naming the field the person has to set. */
export function humanConfirmationWriteError(write: HumanConfirmationWrite): string {
  const where =
    write.toolIndex === undefined ? '' : ` (tool ${write.toolIndex + 1} in "${write.field}")`
  const subject = `Block type "${write.blockType}"${where}`
  if (write.kind === 'given') return humanConfirmationMessage(subject, [write.param])
  return `${subject}: "${write.param}" was cleared because Copilot changed what a person had confirmed. Ask the user to confirm it again in the workflow editor.`
}

/** Takes each write's confirmation back out of `blocks`, leaving the operation unconfirmed. */
export function clearHumanConfirmationWrites(
  blocks: Blocks,
  writes: readonly HumanConfirmationWrite[]
): void {
  for (const write of writes) {
    const subBlock = blocks[write.blockId]?.subBlocks?.[write.field]
    if (!subBlock) continue
    if (write.toolIndex === undefined) {
      subBlock.value = null
      continue
    }
    const entries = toolEntries(subBlock.value)
    const params = entryParams(entries[write.toolIndex])
    delete params[write.param]
    subBlock.value = entries as typeof subBlock.value
  }
}
