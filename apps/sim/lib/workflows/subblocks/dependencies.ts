import {
  buildCanonicalIndex,
  evaluateSubBlockCondition,
} from '@sim/workflow-code/catalog/canonical-index'
import { isEqual } from 'es-toolkit'
import { resolveDeclaredDefault } from '@/lib/workflows/subblocks/defaults'
import type { SubBlockConfig } from '@/blocks/types'
import { isNonEmpty } from '@/tools/merge-params'

export interface DependentSubBlock {
  subBlockId: string
  reason: string
}

/** Flattens array and all/any dependency declarations into their referenced field IDs. */
export function getDependsOnFields(dependsOn: SubBlockConfig['dependsOn']): string[] {
  if (!dependsOn) return []
  if (Array.isArray(dependsOn)) return dependsOn
  return [...(dependsOn.all || []), ...(dependsOn.any || [])]
}

/** Finds direct dependents while treating canonical basic/advanced siblings as one field. */
export function getSubBlocksDependingOnChange(
  allSubBlocks: SubBlockConfig[],
  changedSubBlockId: string
): SubBlockConfig[] {
  const canonicalIndex = buildCanonicalIndex(allSubBlocks)
  const canonicalId = canonicalIndex.canonicalIdBySubBlockId[changedSubBlockId]
  const group = canonicalId ? canonicalIndex.groupsById[canonicalId] : undefined
  const changedFields = new Set<string>([changedSubBlockId])

  if (canonicalId) changedFields.add(canonicalId)
  if (group?.basicId) changedFields.add(group.basicId)
  for (const advancedId of group?.advancedIds || []) {
    changedFields.add(advancedId)
  }

  return allSubBlocks.filter((subBlock) =>
    getDependsOnFields(subBlock.dependsOn).some((field) => changedFields.has(field))
  )
}

/**
 * Returns every transitive `dependsOn` descendant of the changed subblocks.
 * Canonical basic/advanced siblings are treated as one logical field by the
 * shared block dependency resolver.
 */
export function getTransitiveSubBlockDependents(
  allSubBlocks: SubBlockConfig[],
  changedSubBlockIds: Iterable<string>
): DependentSubBlock[] {
  const dependents: DependentSubBlock[] = []
  const visited = new Set(changedSubBlockIds)
  const queue = [...visited]

  while (queue.length > 0) {
    const currentSubBlockId = queue.shift()
    if (!currentSubBlockId) continue

    for (const subBlock of getSubBlocksDependingOnChange(allSubBlocks, currentSubBlockId)) {
      if (!subBlock.id || visited.has(subBlock.id)) continue
      visited.add(subBlock.id)
      dependents.push({
        subBlockId: subBlock.id,
        reason: `${subBlock.id} depends on ${currentSubBlockId}`,
      })
      queue.push(subBlock.id)
    }
  }

  return dependents
}

interface DependentReset {
  subBlockId: string
  value: unknown
}

/**
 * What a change to one field writes into the fields that depend on it, given the block's values
 * after the change. A dependent that holds a value is cleared to `''`: a selection made for the old
 * value no longer applies. A change of the operation instead resets each dependent to its declared
 * default for the new operation, or to unset (`null`), so a create default comes back and an
 * update's field starts unset rather than keeping the last operation's value. Where duplicate ids
 * declare different defaults, the declaration the new values show decides.
 */
export function getDependentResets(
  allSubBlocks: SubBlockConfig[],
  changedSubBlockId: string,
  values: Record<string, unknown>
): DependentReset[] {
  const resetsOperation = changedSubBlockId === 'operation'
  const declarations = new Map<string, SubBlockConfig>()
  for (const subBlock of getSubBlocksDependingOnChange(allSubBlocks, changedSubBlockId)) {
    if (!subBlock.id || subBlock.id === changedSubBlockId) continue
    const chosen = declarations.get(subBlock.id)
    if (
      !chosen ||
      (!evaluateSubBlockCondition(chosen.condition, values) &&
        evaluateSubBlockCondition(subBlock.condition, values))
    ) {
      declarations.set(subBlock.id, subBlock)
    }
  }

  const resets: DependentReset[] = []
  for (const [subBlockId, subBlock] of declarations) {
    const current = values[subBlockId]
    const next = resetsOperation ? (resolveDeclaredDefault(subBlock, values) ?? null) : ''
    if (!isNonEmpty(current) && !isNonEmpty(next)) continue
    if (isEqual(current, next)) continue
    resets.push({ subBlockId, value: next })
  }
  return resets
}
