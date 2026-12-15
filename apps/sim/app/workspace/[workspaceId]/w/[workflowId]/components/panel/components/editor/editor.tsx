'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, DashedDividerLine, FieldDivider, Loader, Tooltip } from '@sim/emcn'
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Lock,
  Pencil,
  SquareArrowUpRight,
  Unlock,
} from '@sim/emcn/icons'
import {
  buildCanonicalIndex,
  evaluateSubBlockCondition,
  isCanonicalPair,
  resolveCanonicalMode,
} from '@sim/workflow-code/catalog/canonical-index'
import {
  type BlockRetryConfig,
  isWorkflowBlockAncestorLocked,
  isWorkflowBlockProtected,
} from '@sim/workflow-types/workflow'
import { isEqual } from 'es-toolkit'
import { useShallow } from 'zustand/react/shallow'
import { useStoreWithEqualityFn } from 'zustand/traditional'
import { isMcpRuntimeReference } from '@/lib/mcp/operation-policy'
import { resolveMcpBlockConfig } from '@/lib/mcp/workflow-config'
import { captureEvent } from '@/lib/posthog/client'
import { isRetryEligibleBlock } from '@/lib/workflows/blocks/retry-eligibility'
import {
  getCanonicalSubBlocksForSurface,
  hasAdvancedValues,
  isStandaloneAdvancedMode,
} from '@/lib/workflows/subblocks/visibility'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import {
  ConnectionBlocks,
  RetrySettings,
  SubBlock,
  SubflowEditor,
  TriggerStatus,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components'
import { formatDisplayText } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/formatted-text'
import {
  useBlockConnections,
  useConnectionsResize,
  useEditorBlockProperties,
  useEditorSubblockLayout,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/hooks'
import { ActiveSearchTargetProvider } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/providers/active-search-target-provider'
import { LoopTool } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/subflows/loop/loop-config'
import { ParallelTool } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/subflows/parallel/parallel-config'
import { getSubBlockStableKey } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/workflow-block/utils'
import { useCurrentWorkflow } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks'
import { PreviewWorkflow } from '@/app/workspace/[workspaceId]/w/components/preview'
import { BlockTile } from '@/blocks/block-tile'
import { getBlock } from '@/blocks/registry'
import { useFolderMap } from '@/hooks/queries/folders'
import { isWorkflowEffectivelyLocked } from '@/hooks/queries/utils/folder-tree'
import { useWorkflowMap, useWorkflowState } from '@/hooks/queries/workflows'
import { useCollaborativeWorkflow } from '@/hooks/use-collaborative-workflow'
import { usePostHog } from '@/hooks/use-posthog'
import { usePanelEditorSearchStore, usePanelEditorStore } from '@/stores/panel'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'
import { resolveBlockTriggerId } from '@/triggers/webhook-url'

/** Stable empty object to avoid creating new references */
const EMPTY_SUBBLOCK_VALUES = {} as Record<string, any>

/**
 * Editor panel component.
 * Provides editor configuration and customization options for the workflow.
 *
 * @returns Editor panel content
 */
export function Editor() {
  const {
    currentBlockId,
    connectionsHeight,
    toggleConnectionsCollapsed,
    registerRenameCallback,
    clearCurrentBlock,
  } = usePanelEditorStore(
    useShallow((state) => ({
      currentBlockId: state.currentBlockId,
      connectionsHeight: state.connectionsHeight,
      toggleConnectionsCollapsed: state.toggleConnectionsCollapsed,
      registerRenameCallback: state.registerRenameCallback,
      clearCurrentBlock: state.clearCurrentBlock,
    }))
  )
  const activeSearchTarget = usePanelEditorSearchStore((state) => state.activeSearchTarget)
  const currentWorkflow = useCurrentWorkflow()
  const currentBlock = currentBlockId ? currentWorkflow.getBlockById(currentBlockId) : null
  const blockConfig = currentBlock ? getBlock(currentBlock.type) : null
  const title = currentBlock?.name || 'Editor'
  const isBlockNameSearchHighlighted =
    activeSearchTarget?.targetKind === 'block-name' && activeSearchTarget.blockId === currentBlockId
  const blockNameSearchHighlight =
    isBlockNameSearchHighlighted && activeSearchTarget?.range
      ? {
          range: activeSearchTarget.range,
          rawValue: activeSearchTarget.rawValue,
        }
      : null
  const activeSearchTargetForCurrentBlock =
    activeSearchTarget?.blockId === currentBlockId ? activeSearchTarget : null

  const isSubflow =
    currentBlock && (currentBlock.type === 'loop' || currentBlock.type === 'parallel')

  const subflowConfig = isSubflow ? (currentBlock.type === 'loop' ? LoopTool : ParallelTool) : null

  const isWorkflowBlock =
    currentBlock && (currentBlock.type === 'workflow' || currentBlock.type === 'workflow_input')
  const isNoteBlock = currentBlock?.type === 'note'
  const deploysTrigger = useMemo(
    () => Boolean(currentBlock && resolveBlockTriggerId(currentBlock) !== undefined),
    [currentBlock]
  )

  useEffect(() => {
    if (isNoteBlock) clearCurrentBlock()
  }, [clearCurrentBlock, isNoteBlock])

  const { workspaceId, workflowId: scopedWorkflowId } = useWorkflowScope()
  const posthog = usePostHog()

  const subBlocksRef = useRef<HTMLDivElement>(null)

  const userPermissions = useUserPermissionsContext()
  const activeWorkflowId = useWorkflowRegistry((state) => state.activeWorkflowId)
  const workflowId = activeWorkflowId ?? scopedWorkflowId ?? undefined
  const { data: workflows = {} } = useWorkflowMap(workspaceId)
  const { data: folders = {} } = useFolderMap(workspaceId)
  const workflowMetadata = workflowId ? workflows[workflowId] : undefined
  const workflowLocked = isWorkflowEffectivelyLocked(workflowMetadata, folders)

  // Check if block is locked (or inside a locked ancestor) and compute edit permission
  // Locked blocks cannot be edited by anyone (admins can only lock/unlock)
  const blocks = useWorkflowStore((state) => state.blocks)
  const isLocked = currentBlockId ? isWorkflowBlockProtected(currentBlockId, blocks) : false
  const isAncestorLocked = currentBlockId
    ? isWorkflowBlockAncestorLocked(currentBlockId, blocks)
    : false
  const canEditBlock = userPermissions.canEdit && !workflowLocked && !isLocked

  const { advancedMode, triggerMode } = useEditorBlockProperties(
    currentBlockId,
    currentWorkflow.isSnapshotView
  )

  const blockSubBlockValues = useStoreWithEqualityFn(
    useSubBlockStore,
    useCallback(
      (state) => {
        if (!activeWorkflowId || !currentBlockId) return EMPTY_SUBBLOCK_VALUES
        return state.workflowValues[activeWorkflowId]?.[currentBlockId] ?? EMPTY_SUBBLOCK_VALUES
      },
      [activeWorkflowId, currentBlockId]
    ),
    isEqual
  )

  const subBlocksForCanonical = useMemo(
    () => getCanonicalSubBlocksForSurface(blockConfig?.subBlocks || [], triggerMode),
    [blockConfig?.subBlocks, triggerMode]
  )

  const canonicalIndex = useMemo(
    () => buildCanonicalIndex(subBlocksForCanonical),
    [subBlocksForCanonical]
  )
  const canonicalModeOverrides = currentBlock?.data?.canonicalModes
  const activeSearchTargetNeedsAdvanced = useMemo(() => {
    if (!activeSearchTarget || activeSearchTarget.blockId !== currentBlockId) return false

    return subBlocksForCanonical.some(
      (subBlock) =>
        subBlock.mode === 'advanced' &&
        (activeSearchTarget.subBlockId === subBlock.id ||
          activeSearchTarget.canonicalSubBlockId === (subBlock.canonicalParamId ?? subBlock.id))
    )
  }, [activeSearchTarget, currentBlockId, subBlocksForCanonical])
  const advancedValuesPresent = useMemo(
    () => hasAdvancedValues(subBlocksForCanonical, blockSubBlockValues, canonicalIndex),
    [subBlocksForCanonical, blockSubBlockValues, canonicalIndex]
  )
  /**
   * Whether the additional-fields disclosure is open, held as view state only.
   *
   * Deliberately not written back to `block.advancedMode`: that flag also decides
   * which member of a canonical pair serializes, so driving it from this control
   * would change the credential a block sends just because someone opened a
   * disclosure. Seeded from the stored flag so a block saved while it was on
   * still opens expanded.
   */
  const [additionalFieldsExpanded, setAdditionalFieldsExpanded] = useState(advancedMode)

  useEffect(() => {
    setAdditionalFieldsExpanded(advancedMode)
  }, [advancedMode, currentBlockId])

  const displayAdvancedOptions = canEditBlock
    ? additionalFieldsExpanded || activeSearchTargetNeedsAdvanced
    : additionalFieldsExpanded || advancedValuesPresent || activeSearchTargetNeedsAdvanced

  const hasAdvancedOnlyFields = useMemo(() => {
    for (const subBlock of subBlocksForCanonical) {
      if (!isStandaloneAdvancedMode(subBlock.mode)) continue
      if (canonicalIndex.canonicalIdBySubBlockId[subBlock.id]) continue

      if (
        subBlock.condition &&
        !evaluateSubBlockCondition(subBlock.condition, blockSubBlockValues)
      ) {
        continue
      }

      return true
    }
    return false
  }, [subBlocksForCanonical, canonicalIndex.canonicalIdBySubBlockId, blockSubBlockValues])

  const { subBlocks, stateToUse: subBlockState } = useEditorSubblockLayout(
    blockConfig || ({} as any),
    currentBlockId || '',
    displayAdvancedOptions,
    triggerMode,
    activeWorkflowId,
    blockSubBlockValues,
    currentWorkflow.isSnapshotView
  )

  /**
   * Partitions subBlocks into regular fields and standalone advanced-only fields.
   * Standalone advanced fields have mode 'advanced' and are not part of a canonical swap pair.
   */
  const { regularSubBlocks, advancedOnlySubBlocks } = useMemo(() => {
    const regular: typeof subBlocks = []
    const advancedOnly: typeof subBlocks = []

    for (const subBlock of subBlocks) {
      const isStandaloneAdvanced =
        isStandaloneAdvancedMode(subBlock.mode) &&
        !canonicalIndex.canonicalIdBySubBlockId[subBlock.id]

      if (isStandaloneAdvanced) {
        advancedOnly.push(subBlock)
      } else {
        regular.push(subBlock)
      }
    }

    return { regularSubBlocks: regular, advancedOnlySubBlocks: advancedOnly }
  }, [subBlocks, canonicalIndex.canonicalIdBySubBlockId])

  const { incomingConnections, hasIncomingConnections } = useBlockConnections(currentBlockId || '')

  const { handleMouseDown: handleConnectionsResizeMouseDown, isResizing } = useConnectionsResize({
    subBlocksRef,
  })

  const {
    collaborativeSetBlockCanonicalMode,
    collaborativeSetSubblockValue,
    collaborativeUpdateBlockName,
    collaborativeSetBlockRetry,
    collaborativeBatchToggleLocked,
  } = useCollaborativeWorkflow()

  const handleToggleAdditionalFields = useCallback(() => {
    if (!canEditBlock) return
    setAdditionalFieldsExpanded((expanded) => !expanded)
  }, [canEditBlock])

  const supportsRetry = isRetryEligibleBlock({
    blockType: currentBlock?.type,
    category: blockConfig?.category,
    triggerMode,
  })
  const showRetrySettings = supportsRetry && displayAdvancedOptions

  /** Retry lives in the additional-fields disclosure, which a block may otherwise have no reason to show. */
  const hasAdditionalFields = hasAdvancedOnlyFields || supportsRetry

  const handleChangeRetry = useCallback(
    (retry: BlockRetryConfig) => {
      if (!currentBlockId) return
      collaborativeSetBlockRetry(currentBlockId, retry)
    },
    [currentBlockId, collaborativeSetBlockRetry]
  )

  const [isRenaming, setIsRenaming] = useState(false)
  const [editedName, setEditedName] = useState('')
  const renamingBlockIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!activeSearchTarget || activeSearchTarget.blockId !== currentBlockId) return
    if (activeSearchTarget.targetKind === 'block-name') return
    const container = subBlocksRef.current
    if (!container) return

    const directTarget = container.querySelector<HTMLElement>(
      `[data-workflow-search-subblock-id="${activeSearchTarget.subBlockId}"]`
    )
    const target =
      directTarget ??
      container.querySelector<HTMLElement>(
        `[data-workflow-search-canonical-id="${activeSearchTarget.canonicalSubBlockId}"]`
      )
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [activeSearchTarget, currentBlockId, subBlocks])

  /**
   * Ref callback that auto-selects the input text when mounted.
   */
  const nameInputRefCallback = useCallback((element: HTMLInputElement | null) => {
    if (element) {
      element.select()
    }
  }, [])

  /**
   * Starts the rename process for the current block.
   * Reads from stores directly to avoid stale closures when called via registered callback.
   * Captures the block ID in a ref to ensure the correct block is renamed even if selection changes.
   */
  const handleStartRename = useCallback(() => {
    const blockId = usePanelEditorStore.getState().currentBlockId
    if (!blockId) return

    const blocks = useWorkflowStore.getState().blocks
    const block = blocks[blockId]
    if (!block) return

    if (!userPermissions.canEdit || workflowLocked || isWorkflowBlockProtected(blockId, blocks))
      return

    renamingBlockIdRef.current = blockId
    setEditedName(block.name || '')
    setIsRenaming(true)
  }, [userPermissions.canEdit, workflowLocked])

  /**
   * Saves the renamed block using the captured block ID from when rename started.
   */
  const handleSaveRename = useCallback(() => {
    const blockIdToRename = renamingBlockIdRef.current
    if (!blockIdToRename || !isRenaming || workflowLocked) return

    const blocks = useWorkflowStore.getState().blocks
    const blockToRename = blocks[blockIdToRename]

    const trimmedName = editedName.trim()
    if (trimmedName && blockToRename && trimmedName !== blockToRename.name) {
      const result = collaborativeUpdateBlockName(blockIdToRename, trimmedName)
      if (!result.success) {
        return
      }
    }
    renamingBlockIdRef.current = null
    setIsRenaming(false)
  }, [isRenaming, editedName, collaborativeUpdateBlockName, workflowLocked])

  /**
   * Handles canceling the rename process.
   */
  const handleCancelRename = useCallback(() => {
    renamingBlockIdRef.current = null
    setIsRenaming(false)
    setEditedName('')
  }, [])

  useEffect(() => {
    registerRenameCallback(handleStartRename)
    return () => registerRenameCallback(null)
  }, [registerRenameCallback, handleStartRename])

  /**
   * Drops a rename whose block the panel is no longer showing.
   *
   * `renamingBlockIdRef` decides what {@link handleSaveRename} writes, and the
   * header keeps rendering the input regardless of which block is selected — so
   * a rename left running across a selection change puts one block's name in
   * front of another and saves it to the first. Nothing else ends a rename on
   * selection: the input's blur only fires if it held focus.
   */
  useEffect(() => {
    if (!renamingBlockIdRef.current || renamingBlockIdRef.current === currentBlockId) return
    renamingBlockIdRef.current = null
    setIsRenaming(false)
    setEditedName('')
  }, [currentBlockId])

  /**
   * Handles opening documentation link in a new secure tab.
   */
  const handleOpenDocs = useCallback(() => {
    const docsLink = isSubflow ? subflowConfig?.docsLink : blockConfig?.docsLink
    window.open(docsLink || 'https://docs.sim.ai/quick-reference', '_blank', 'noopener,noreferrer')
    captureEvent(posthog, 'docs_opened', {
      source: 'editor_button',
      block_type: currentBlock?.type,
    })
  }, [isSubflow, subflowConfig?.docsLink, blockConfig?.docsLink, posthog, currentBlock?.type])

  const childWorkflowId = isWorkflowBlock ? blockSubBlockValues?.workflowId : null

  const { data: childWorkflowState, isLoading: isLoadingChildWorkflow } =
    useWorkflowState(childWorkflowId)

  /**
   * Handles opening the child workflow in a new tab.
   */
  const handleOpenChildWorkflow = useCallback(() => {
    if (childWorkflowId && workspaceId) {
      window.open(`/workspace/${workspaceId}/w/${childWorkflowId}`, '_blank', 'noopener,noreferrer')
    }
  }, [childWorkflowId, workspaceId])

  const isConnectionsAtMinHeight = connectionsHeight <= 35

  if (isNoteBlock) return null

  return (
    <ActiveSearchTargetProvider value={activeSearchTargetForCurrentBlock}>
      <div className='flex h-full flex-col'>
        {/* Header */}
        <div className='mx-[-1px] flex shrink-0 items-center justify-between rounded-none border border-[var(--border)] bg-[var(--surface-4)] px-3 py-1.5'>
          <div className='flex min-w-0 flex-1 items-center gap-2'>
            {currentBlock && (blockConfig || isSubflow) && (
              <BlockTile blockType={currentBlock.type} size='lg' />
            )}
            {isRenaming ? (
              <input
                ref={nameInputRefCallback}
                type='text'
                value={editedName}
                onChange={(e) => setEditedName(e.target.value)}
                onBlur={handleSaveRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    handleSaveRename()
                  } else if (e.key === 'Escape') {
                    handleCancelRename()
                  }
                }}
                className='min-w-0 flex-1 truncate bg-transparent pr-2 text-[var(--text-primary)] text-sm outline-hidden'
              />
            ) : (
              <h2
                className='min-w-0 flex-1 cursor-pointer select-none text-ellipsis whitespace-nowrap pr-2 text-[var(--text-primary)] text-sm [overflow-clip-margin:3px] [overflow:clip]'
                title={title}
                onDoubleClick={handleStartRename}
                onMouseDown={(e) => {
                  if (e.detail === 2) {
                    e.preventDefault()
                  }
                }}
              >
                {blockNameSearchHighlight
                  ? formatDisplayText(title, { workflowSearchHighlight: blockNameSearchHighlight })
                  : title}
              </h2>
            )}
          </div>
          <div className='flex shrink-0 items-center gap-2'>
            {/* Locked indicator - clickable to unlock if user has admin permissions, block is locked directly, and not locked by an ancestor */}
            {isLocked && currentBlock && (
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  {userPermissions.canAdmin && currentBlock.locked && !isAncestorLocked ? (
                    <Button
                      variant='ghost'
                      className='p-0'
                      onClick={() => collaborativeBatchToggleLocked([currentBlockId!])}
                      aria-label='Unlock block'
                    >
                      <Unlock className='size-[14px] text-[var(--text-secondary)]' />
                    </Button>
                  ) : (
                    <div className='flex items-center justify-center'>
                      <Lock className='size-[14px] text-[var(--text-secondary)]' />
                    </div>
                  )}
                </Tooltip.Trigger>
                <Tooltip.Content side='top'>
                  <p>
                    {isAncestorLocked
                      ? 'Container is locked'
                      : userPermissions.canAdmin && currentBlock.locked
                        ? 'Unlock block'
                        : 'Block is locked'}
                  </p>
                </Tooltip.Content>
              </Tooltip.Root>
            )}
            {/* Rename button */}
            {currentBlock && (
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <Button
                    variant='ghost'
                    className='p-0'
                    onClick={isRenaming ? handleSaveRename : handleStartRename}
                    disabled={!canEditBlock}
                    aria-label={isRenaming ? 'Save name' : 'Rename block'}
                  >
                    {isRenaming ? (
                      <Check className='size-[14px]' />
                    ) : (
                      <Pencil className='size-[14px]' />
                    )}
                  </Button>
                </Tooltip.Trigger>
                <Tooltip.Content side='top'>
                  <p>{isRenaming ? 'Save name' : 'Rename block'}</p>
                </Tooltip.Content>
              </Tooltip.Root>
            )}
            {/* Focus on block button */}
            {/* {currentBlock && (
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <Button
                  variant='ghost'
                  className='p-0'
                  onClick={handleFocusOnBlock}
                  aria-label='Focus on block'
                >
                  <Crosshair className='size-[14px]' />
                </Button>
              </Tooltip.Trigger>
              <Tooltip.Content side='top'>
                <p>Focus on block</p>
              </Tooltip.Content>
            </Tooltip.Root>
          )} */}
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <Button
                  variant='ghost'
                  className='p-0'
                  onClick={handleOpenDocs}
                  aria-label='Open documentation'
                >
                  <BookOpen className='size-[14px]' />
                </Button>
              </Tooltip.Trigger>
              <Tooltip.Content side='top'>
                <p>Open docs</p>
              </Tooltip.Content>
            </Tooltip.Root>
          </div>
        </div>

        {!currentBlockId || !currentBlock ? (
          <div className='flex flex-1 items-center justify-center text-[var(--text-placeholder)] text-small'>
            Select a block to edit
          </div>
        ) : isSubflow ? (
          <SubflowEditor
            currentBlock={currentBlock}
            currentBlockId={currentBlockId}
            subBlocksRef={subBlocksRef}
            connectionsHeight={connectionsHeight}
            isResizing={isResizing}
            hasIncomingConnections={hasIncomingConnections}
            incomingConnections={incomingConnections}
            handleConnectionsResizeMouseDown={handleConnectionsResizeMouseDown}
            toggleConnectionsCollapsed={toggleConnectionsCollapsed}
            userCanEdit={canEditBlock}
            isConnectionsAtMinHeight={isConnectionsAtMinHeight}
          />
        ) : (
          <div className='flex flex-1 flex-col overflow-hidden pt-[0px]'>
            {/* Subblocks Section */}
            <div
              ref={subBlocksRef}
              className='subblocks-section flex flex-1 flex-col overflow-hidden'
            >
              <div className='flex-1 overflow-y-auto overflow-x-hidden px-2 pt-3 pb-2 [overflow-anchor:none]'>
                {deploysTrigger &&
                  currentBlockId &&
                  workflowId &&
                  !currentWorkflow.isSnapshotView && (
                    <TriggerStatus
                      blockId={currentBlockId}
                      workflowId={workflowId}
                      canEdit={userPermissions.canEdit && !workflowLocked}
                    />
                  )}
                {/* Workflow Preview - only for workflow blocks with a selected child workflow */}
                {isWorkflowBlock && childWorkflowId && (
                  <>
                    <div className='subblock-content flex flex-col gap-[9.5px]'>
                      <div className='pl-0.5 text-[var(--text-primary)] text-small leading-none'>
                        Workflow preview
                      </div>
                      <div className='relative h-[160px] overflow-hidden rounded-sm border border-[var(--border)]'>
                        {isLoadingChildWorkflow ? (
                          <div className='flex h-full items-center justify-center bg-[var(--surface-3)]'>
                            <Loader className='size-5 text-[var(--text-tertiary)]' animate />
                          </div>
                        ) : childWorkflowState ? (
                          <>
                            <div className='[&_.react-flow__handle]:hidden! size-full [&_*:active]:cursor-grabbing! [&_*]:cursor-grab!'>
                              <PreviewWorkflow
                                workflowState={childWorkflowState}
                                height={160}
                                width='100%'
                                isPannable={true}
                                defaultZoom={0.6}
                                fitPadding={0.15}
                                cursorStyle='grab'
                                lightweight
                              />
                            </div>
                            <Tooltip.Root>
                              <Tooltip.Trigger asChild>
                                <Button
                                  aria-label='Open workflow'
                                  type='button'
                                  variant='ghost'
                                  onClick={handleOpenChildWorkflow}
                                  className='absolute right-[6px] bottom-1.5 z-10 size-[24px] cursor-pointer border border-[var(--border)] bg-[var(--surface-2)] p-0 hover-hover:bg-[var(--surface-4)]'
                                >
                                  <SquareArrowUpRight className='size-[12px]' />
                                </Button>
                              </Tooltip.Trigger>
                              <Tooltip.Content side='top'>Open workflow</Tooltip.Content>
                            </Tooltip.Root>
                          </>
                        ) : (
                          <div className='flex h-full items-center justify-center bg-[var(--surface-3)]'>
                            <span className='text-[var(--text-tertiary)] text-small'>
                              Failed to load preview
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                    <FieldDivider subblockMarker />
                  </>
                )}
                {subBlocks.length === 0 && !isWorkflowBlock ? (
                  <div className='flex h-full items-center justify-center text-center text-[var(--text-placeholder)] text-small'>
                    This block has no settings
                  </div>
                ) : (
                  <div className='flex flex-col'>
                    {regularSubBlocks.map((subBlock, index) => {
                      const stableKey = getSubBlockStableKey(
                        currentBlockId || '',
                        subBlock,
                        subBlockState
                      )
                      const canonicalId = canonicalIndex.canonicalIdBySubBlockId[subBlock.id]
                      const canonicalGroup = canonicalId
                        ? canonicalIndex.groupsById[canonicalId]
                        : undefined
                      const isCanonicalSwap = isCanonicalPair(canonicalGroup)
                      const canonicalMode =
                        canonicalGroup && isCanonicalSwap
                          ? resolveCanonicalMode(
                              canonicalGroup,
                              blockSubBlockValues,
                              canonicalModeOverrides
                            )
                          : undefined

                      const showDivider =
                        index < regularSubBlocks.length - 1 ||
                        (!hasAdditionalFields && index < subBlocks.length - 1)

                      return (
                        <div key={stableKey} className='subblock-row'>
                          <SubBlock
                            blockId={currentBlockId}
                            config={subBlock}
                            isPreview={false}
                            subBlockValues={subBlockState}
                            disabled={!canEditBlock}
                            allowExpandInPreview={false}
                            canonicalToggle={
                              isCanonicalSwap && canonicalMode && canonicalId
                                ? {
                                    mode: canonicalMode,
                                    disabled:
                                      !canEditBlock ||
                                      (currentBlock?.type === 'mcp' &&
                                        canonicalId === 'tool' &&
                                        isMcpRuntimeReference(
                                          resolveMcpBlockConfig(
                                            blockSubBlockValues,
                                            canonicalModeOverrides
                                          ).server
                                        )),
                                    onToggle: () => {
                                      if (!currentBlockId) return
                                      const nextMode =
                                        canonicalMode === 'advanced' ? 'basic' : 'advanced'
                                      collaborativeSetBlockCanonicalMode(
                                        currentBlockId,
                                        canonicalId,
                                        nextMode
                                      )
                                      if (
                                        currentBlock?.type === 'mcp' &&
                                        canonicalId === 'server'
                                      ) {
                                        collaborativeSetSubblockValue(
                                          currentBlockId,
                                          '_toolSchema',
                                          null
                                        )
                                        const next = resolveMcpBlockConfig(blockSubBlockValues, {
                                          ...canonicalModeOverrides,
                                          server: nextMode,
                                        })
                                        if (
                                          isMcpRuntimeReference(next.server) &&
                                          canonicalModeOverrides?.tool !== 'advanced'
                                        ) {
                                          collaborativeSetSubblockValue(
                                            currentBlockId,
                                            'toolReference',
                                            blockSubBlockValues.toolSelector ?? ''
                                          )
                                          collaborativeSetBlockCanonicalMode(
                                            currentBlockId,
                                            'tool',
                                            'advanced'
                                          )
                                        }
                                      }
                                    },
                                  }
                                : undefined
                            }
                          />
                          {showDivider && (
                            <FieldDivider
                              subblockMarker
                              className={
                                regularSubBlocks[index + 1]?.hideDividerBefore
                                  ? '[&>div]:invisible'
                                  : undefined
                              }
                            />
                          )}
                        </div>
                      )
                    })}

                    {hasAdditionalFields && canEditBlock && (
                      <div className='flex items-center gap-2.5 px-0.5 pt-3.5 pb-3'>
                        <DashedDividerLine className='flex-1' />
                        <button
                          type='button'
                          onClick={handleToggleAdditionalFields}
                          className='flex items-center gap-1.5 whitespace-nowrap text-[var(--text-secondary)] text-small hover-hover:text-[var(--text-primary)]'
                        >
                          {displayAdvancedOptions
                            ? 'Hide additional fields'
                            : 'Show additional fields'}
                          <ChevronDown
                            className={`size-[14px] transition-transform duration-200 ${displayAdvancedOptions ? 'rotate-180' : ''}`}
                          />
                        </button>
                        <DashedDividerLine className='flex-1' />
                      </div>
                    )}
                    {hasAdditionalFields && !canEditBlock && displayAdvancedOptions && (
                      <div className='flex items-center gap-2.5 px-0.5 pt-3.5 pb-3'>
                        <DashedDividerLine className='flex-1' />
                        <span className='whitespace-nowrap text-[var(--text-secondary)] text-small'>
                          Additional fields
                        </span>
                        <DashedDividerLine className='flex-1' />
                      </div>
                    )}

                    {advancedOnlySubBlocks.map((subBlock, index) => {
                      const stableKey = getSubBlockStableKey(
                        currentBlockId || '',
                        subBlock,
                        subBlockState
                      )

                      return (
                        <div key={stableKey} className='subblock-row'>
                          <SubBlock
                            blockId={currentBlockId}
                            config={subBlock}
                            isPreview={false}
                            subBlockValues={subBlockState}
                            disabled={!canEditBlock}
                            allowExpandInPreview={false}
                          />
                          {(index < advancedOnlySubBlocks.length - 1 || showRetrySettings) && (
                            <FieldDivider
                              subblockMarker
                              className={
                                advancedOnlySubBlocks[index + 1]?.hideDividerBefore
                                  ? '[&>div]:invisible'
                                  : undefined
                              }
                            />
                          )}
                        </div>
                      )
                    })}

                    {showRetrySettings && (
                      <RetrySettings
                        blockId={currentBlockId}
                        retry={currentBlock?.retry}
                        disabled={!canEditBlock}
                        onChange={handleChangeRetry}
                      />
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Connections Section - Only show when there are connections */}
            {hasIncomingConnections && (
              <div
                className={
                  'connections-section flex shrink-0 flex-col overflow-hidden border-[var(--border)] border-t' +
                  (!isResizing ? ' transition-[height] duration-100 ease-out' : '')
                }
                style={{ height: `${connectionsHeight}px` }}
              >
                {/* Resize Handle */}
                <div className='relative'>
                  <div
                    role='separator'
                    aria-orientation='horizontal'
                    className='absolute top-[-4px] right-0 left-0 z-30 h-[8px] cursor-ns-resize'
                    onMouseDown={handleConnectionsResizeMouseDown}
                  />
                </div>

                {/* Connections Header with Chevron */}
                <div
                  className='flex shrink-0 cursor-pointer items-center gap-2 px-2.5 pt-[5px] pb-[5px]'
                  onClick={toggleConnectionsCollapsed}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      toggleConnectionsCollapsed()
                    }
                  }}
                  role='button'
                  tabIndex={0}
                  aria-label={
                    isConnectionsAtMinHeight ? 'Expand connections' : 'Collapse connections'
                  }
                >
                  <ChevronUp
                    className={
                      'size-[14px] transition-transform' +
                      (!isConnectionsAtMinHeight ? ' rotate-180' : '')
                    }
                  />
                  <div className='text-[var(--text-primary)] text-small'>Connections</div>
                </div>

                {/* Connections Content - Always visible */}
                <div className='flex-1 overflow-y-auto overflow-x-hidden px-1.5 pb-2'>
                  <ConnectionBlocks connections={incomingConnections} />
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </ActiveSearchTargetProvider>
  )
}
