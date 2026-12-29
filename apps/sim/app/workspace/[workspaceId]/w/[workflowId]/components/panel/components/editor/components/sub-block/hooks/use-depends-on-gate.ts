'use client'

import { useCallback, useMemo } from 'react'
import { isNonEmptyValue } from '@sim/workflow-code/catalog/canonical-index'
import { isEqual } from 'es-toolkit'
import { useStoreWithEqualityFn } from 'zustand/traditional'
import {
  buildCanonicalIndexForSurface,
  normalizeDependencyValue,
  parseDependsOn,
  resolveDependencyValue,
} from '@/lib/workflows/subblocks/visibility'
import { useDependencyBlockType } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-dependency-block-type'
import { getBlock } from '@/blocks/registry'
import type { SubBlockConfig } from '@/blocks/types'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'

/** Names an any-of dependency group: `Set Account or Token first`. */
const ANY_OF_LIST = new Intl.ListFormat('en', { type: 'disjunction' })

/**
 * Centralized dependsOn gating for sub-block components.
 * - Computes dependency values from the active workflow/block
 * - Returns a stable disabled flag to pass to inputs and to guard effects
 * - Supports both AND (all) and OR (any) dependency logic
 */
export function useDependsOnGate(
  blockId: string,
  subBlock: SubBlockConfig,
  opts?: {
    disabled?: boolean
    /** Why `disabled` is set (a lock, the connection pause); returned as `disabledReason`. */
    disabledReason?: string
    isPreview?: boolean
    previewContextValues?: Record<string, any>
  }
) {
  const disabledProp = opts?.disabled ?? false
  const isPreview = opts?.isPreview ?? false
  const previewContextValues = opts?.previewContextValues

  const activeWorkflowId = useWorkflowRegistry((s) => s.activeWorkflowId)
  const blockState = useWorkflowStore((state) => state.blocks[blockId])

  const dependencyBlockType = useDependencyBlockType()
  const blockConfig = dependencyBlockType
    ? getBlock(dependencyBlockType)
    : blockState?.type
      ? getBlock(blockState.type)
      : null
  /**
   * A nested tool's params are always the ACTION surface — `dependencyBlockType` means
   * `blockConfig` describes the tool, not the host block, so the host's trigger mode says
   * nothing about which of the tool's fields are live.
   */
  const triggerSurface = !dependencyBlockType && blockState?.triggerMode === true
  const canonicalIndex = useMemo(
    () => buildCanonicalIndexForSurface(blockConfig?.subBlocks || [], triggerSurface),
    [blockConfig?.subBlocks, triggerSurface]
  )
  const canonicalModeOverrides = blockState?.data?.canonicalModes

  // Parse dependsOn config to get all/any field lists
  const { allFields, anyFields, allDependsOnFields } = useMemo(
    () => parseDependsOn(subBlock.dependsOn),
    [subBlock.dependsOn]
  )

  // For backward compatibility, expose flat list of all dependency fields
  const dependsOn = allDependsOnFields

  const dependencySelector = useCallback(
    (state: ReturnType<typeof useSubBlockStore.getState>) => {
      if (allDependsOnFields.length === 0) return {} as Record<string, unknown>

      // If previewContextValues are provided (e.g., tool parameters), use those first
      if (previewContextValues) {
        const map: Record<string, unknown> = {}
        for (const key of allDependsOnFields) {
          const resolvedValue = resolveDependencyValue(
            key,
            previewContextValues,
            canonicalIndex,
            canonicalModeOverrides
          )
          map[key] = normalizeDependencyValue(resolvedValue)
        }
        return map
      }

      if (!activeWorkflowId) {
        const map: Record<string, unknown> = {}
        for (const key of allDependsOnFields) {
          map[key] = null
        }
        return map
      }

      const workflowValues = state.workflowValues[activeWorkflowId] || {}
      const blockValues = (workflowValues as any)[blockId] || {}
      const map: Record<string, unknown> = {}
      for (const key of allDependsOnFields) {
        const resolvedValue = resolveDependencyValue(
          key,
          blockValues,
          canonicalIndex,
          canonicalModeOverrides
        )
        map[key] = normalizeDependencyValue(resolvedValue)
      }
      return map
    },
    [
      allDependsOnFields,
      previewContextValues,
      activeWorkflowId,
      blockId,
      canonicalIndex,
      canonicalModeOverrides,
    ]
  )

  // Get values for all dependency fields (both all and any)
  // Use isEqual to prevent re-renders when dependency values haven't actually changed
  const dependencyValuesMap = useStoreWithEqualityFn(useSubBlockStore, dependencySelector, isEqual)

  const depsSatisfied = useMemo(() => {
    // Check all fields (AND logic) - all must be satisfied
    const allSatisfied =
      allFields.length === 0 || allFields.every((key) => isNonEmptyValue(dependencyValuesMap[key]))

    // Check any fields (OR logic) - at least one must be satisfied
    const anySatisfied =
      anyFields.length === 0 || anyFields.some((key) => isNonEmptyValue(dependencyValuesMap[key]))

    return allSatisfied && anySatisfied
  }, [allFields, anyFields, dependencyValuesMap])

  // Block everything except the credential field itself until dependencies are set
  const blocked =
    !isPreview && allDependsOnFields.length > 0 && !depsSatisfied && subBlock.type !== 'oauth-input'

  const finalDisabled = disabledProp || isPreview || blocked

  let disabledReason: string | undefined
  if (disabledProp) {
    disabledReason = opts?.disabledReason
  } else if (blocked) {
    const titleOf = (key: string) =>
      blockConfig?.subBlocks.find((sb) => sb.id === key || sb.canonicalParamId === key)?.title
    const missingAllKey = allFields.find((key) => !isNonEmptyValue(dependencyValuesMap[key]))
    const missingKeys = missingAllKey !== undefined ? [missingAllKey] : anyFields
    const titles = missingKeys.map(titleOf).filter((title): title is string => Boolean(title))
    disabledReason =
      titles.length > 0 && titles.length === missingKeys.length
        ? `Set ${ANY_OF_LIST.format([...new Set(titles)])} first`
        : 'Fill in required fields above first'
  }

  return {
    disabledReason,
    dependsOn,
    depsSatisfied,
    blocked,
    finalDisabled,
    dependencyValues: dependencyValuesMap,
    canonicalIndex,
    contextConfigs: blockConfig?.subBlocks ?? [],
    canonicalModeOverrides,
    triggerSurface,
  }
}
