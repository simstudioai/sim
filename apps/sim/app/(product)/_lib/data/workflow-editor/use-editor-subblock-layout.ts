import { useCallback, useMemo } from 'react'
import { evaluateSubBlockCondition } from '@sim/workflow-code/catalog/canonical-index'
import { partition } from 'es-toolkit'
import {
  buildCanonicalIndexForSurface,
  buildSubBlockValues,
  canonicalPairOf,
  isStandaloneAdvancedMode,
  isSubBlockFeatureEnabled,
  isSubBlockHidden,
  isSubBlockShownInEditor,
  isSubBlockVisibleForTriggerMode,
  isToolInputOnlySubBlock,
  withCanonicalModes,
} from '@/lib/workflows/subblocks/visibility'
import type { BlockConfig, SubBlockConfig } from '@/blocks/types'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useReactiveConditions } from '@/hooks/use-reactive-conditions'
import { mergeSubblockState } from '@/stores/workflows/utils'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'

const NO_SUB_BLOCKS: SubBlockConfig[] = []

/**
 * The fields the editor panel shows for a block, in one list: every field its mode, conditions,
 * permissions and feature flags allow, the ones a block marks advanced after the ones it does not.
 *
 * @param config - The block configuration containing subblock definitions, `null` with no block
 * @param blockId - The ID of the current block being edited, `null` with no block
 * @param displayTriggerMode - Whether trigger mode is enabled for this block
 * @param activeWorkflowId - The active workflow ID
 * @param blockSubBlockValues - Current subblock values from the store
 * @returns Object containing subBlocks array and stateToUse for stable key generation
 */
export function useEditorSubblockLayout(
  config: BlockConfig | null,
  blockId: string | null,
  displayTriggerMode: boolean,
  activeWorkflowId: string | null,
  blockSubBlockValues: Record<string, unknown>
): { subBlocks: SubBlockConfig[]; stateToUse: Record<string, { value: unknown }> } {
  const blockDataFromStore = useWorkflowStore(
    useCallback((state) => (blockId ? state.blocks?.[blockId]?.data : undefined), [blockId])
  )
  const { isCapabilityAllowed } = usePermissionConfig()

  // Evaluate reactive conditions (hooks-based, must be called before useMemo)
  const hiddenByReactiveCondition = useReactiveConditions(
    config?.subBlocks ?? NO_SUB_BLOCKS,
    blockId ?? '',
    activeWorkflowId,
    blockDataFromStore?.canonicalModes,
    displayTriggerMode
  )

  return useMemo(() => {
    // Guard against missing config or block selection
    if (!config || !blockId) return { subBlocks: [], stateToUse: {} }

    const workflowBlocks = useWorkflowStore.getState().blocks || {}
    const mergedMap = mergeSubblockState(workflowBlocks, activeWorkflowId || undefined, blockId)

    const mergedState = mergedMap ? mergedMap[blockId] : undefined
    const mergedSubBlocks = mergedState?.subBlocks || {}
    const blockData = blockDataFromStore || {}

    const stateToUse = Object.keys(mergedSubBlocks).reduce(
      (acc, key) => {
        const storedValue = mergedSubBlocks[key]?.value ?? null
        const liveValue =
          blockSubBlockValues[key] !== undefined ? blockSubBlockValues[key] : storedValue
        acc[key] = { value: liveValue }
        return acc
      },
      {} as Record<string, { value: unknown }>
    )

    Object.keys(blockSubBlockValues).forEach((key) => {
      if (!(key in stateToUse)) {
        stateToUse[key] = { value: blockSubBlockValues[key] }
      }
    })

    const canonicalIndex = buildCanonicalIndexForSurface(config.subBlocks || [], displayTriggerMode)
    const canonicalModeOverrides = blockData?.canonicalModes
    const rawValues = withCanonicalModes(buildSubBlockValues(stateToUse), canonicalModeOverrides)

    const visibleSubBlocks = (config.subBlocks || []).filter((block) => {
      if (block.hidden) return false

      // Configures the block as an agent tool; it has no meaning on the canvas.
      if (isToolInputOnlySubBlock(block)) return false

      // Filter by reactive condition (evaluated via hooks before useMemo)
      if (hiddenByReactiveCondition.has(block.id)) return false

      // Hide skill-input subblock when skills are disabled via permissions
      if (block.type === 'skill-input' && !isCapabilityAllowed('skills.use')) return false

      // Check required feature if specified - declarative feature gating
      if (!isSubBlockFeatureEnabled(block)) return false

      // Hide tool API key fields when hosted, and credential fields the deployment supplies
      if (isSubBlockHidden(block, { values: rawValues })) return false

      if (!isSubBlockVisibleForTriggerMode(block, displayTriggerMode, config)) {
        return false
      }

      if (!isSubBlockShownInEditor(block, canonicalIndex, rawValues, canonicalModeOverrides)) {
        return false
      }

      // If there's no condition, the block should be shown
      if (!block.condition) return true

      return evaluateSubBlockCondition(block.condition, rawValues)
    })

    const [advanced, regular] = partition(
      visibleSubBlocks,
      (block) => isStandaloneAdvancedMode(block.mode) && !canonicalPairOf(block, canonicalIndex)
    )

    return { subBlocks: [...regular, ...advanced], stateToUse }
  }, [
    config,
    blockId,
    displayTriggerMode,
    blockSubBlockValues,
    activeWorkflowId,
    blockDataFromStore,
    hiddenByReactiveCondition,
    isCapabilityAllowed,
  ])
}
