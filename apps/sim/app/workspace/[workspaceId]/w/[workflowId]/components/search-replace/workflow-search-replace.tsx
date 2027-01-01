'use client'

import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  cn,
  Input,
  scrollFadeAttributes,
  scrollFadeClass,
  toast,
  useScrollEdges,
} from '@sim/emcn'
import { ChevronDown, ChevronRight, ChevronUp, X } from '@sim/emcn/icons'
import { useShallow } from 'zustand/react/shallow'
import { countLabel } from '@/lib/core/utils/count-label'
import { getPanelWidth, getTerminalHeight } from '@/lib/workflows/layout'
import { indexWorkflowSearchMatches } from '@/lib/workflows/search-replace/indexer'
import { buildWorkflowSearchReplacePlan } from '@/lib/workflows/search-replace/replacements'
import {
  dedupeOverlappingWorkflowSearchMatches,
  getCompatibleResourceReplacementOptions,
  getWorkflowSearchCompatibleResourceMatches,
  getWorkflowSearchMatchResourceGroupKey,
  getWorkflowSearchReplacementIssue,
  isConstrainedResourceMatch,
  workflowSearchMatchMatchesQuery,
} from '@/lib/workflows/search-replace/resources'
import { getWorkflowSearchBlocks } from '@/lib/workflows/search-replace/state'
import { WORKFLOW_SEARCH_SUBFLOW_FIELD_IDS } from '@/lib/workflows/search-replace/subflow-fields'
import type { WorkflowSearchReplaceSubflowUpdate } from '@/lib/workflows/search-replace/types'
import { getTransitiveSubBlockDependents } from '@/lib/workflows/subblocks/dependencies'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import {
  useScopedWorkflowId,
  useWorkflowScope,
} from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { createCommand } from '@/app/workspace/[workspaceId]/utils/commands'
import { ReplacementControls } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/search-replace/components'
import { useWorkflowResourceReplacementOptions } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/search-replace/hooks/use-workflow-resource-replacement-options'
import {
  type HydratedWorkflowSearchMatch,
  useWorkflowSearchReferenceHydration,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/search-replace/hooks/use-workflow-search-reference-hydration'
import {
  closeFloatingPanelOnEscape,
  FLOATING_PANEL_CLASS,
  useFloatBoundarySync,
  useFloatDrag,
  useFloatLayout,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks/float'
import { useCurrentWorkflow } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks/use-current-workflow'
import { getBlock } from '@/blocks'
import { useCustomBlockOverlayVersion } from '@/blocks/custom/client-overlay'
import { useMcpTools } from '@/hooks/mcp/use-mcp-tools'
import { useWorkspaceCredentials } from '@/hooks/queries/credentials'
import { useCustomTools } from '@/hooks/queries/custom-tools'
import { useFolderMap } from '@/hooks/queries/folders'
import { isWorkflowEffectivelyLocked } from '@/hooks/queries/utils/folder-tree'
import { useWorkflowMap } from '@/hooks/queries/workflows'
import { useCollaborativeWorkflow } from '@/hooks/use-collaborative-workflow'
import { useChatStore } from '@/stores/chat/store'
import { useVariablesModalStore } from '@/stores/modals/variables/store'
import { usePanelEditorSearchStore, usePanelEditorStore, usePanelStore } from '@/stores/panel'
import type { ActiveSearchTarget } from '@/stores/panel/editor/store'
import { useWorkflowSearchReplaceStore } from '@/stores/workflow-search-replace/store'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { useSubBlockStore } from '@/stores/workflows/subblock/store'

const NO_MATCHES_REASON = 'No matches'
const SEARCH_PANEL_WIDTH = 360
const SEARCH_PANEL_COLLAPSED_HEIGHT = 82
const SEARCH_PANEL_EXPANDED_HEIGHT = 156

function getDefaultSearchPanelPosition() {
  if (typeof window === 'undefined') return { x: 100, y: 100 }

  const panelWidth = getPanelWidth()
  const x = window.innerWidth - 8 - panelWidth - 32 - SEARCH_PANEL_WIDTH
  const y = 40
  return { x, y }
}

function constrainSearchPanelPosition(position: { x: number; y: number }, height: number) {
  if (typeof window === 'undefined') return position

  const sidebarWidth = Number.parseInt(
    getComputedStyle(document.documentElement).getPropertyValue('--sidebar-width') || '0'
  )
  const panelWidth = getPanelWidth()
  const terminalHeight = getTerminalHeight()

  return {
    x: Math.max(
      sidebarWidth,
      Math.min(window.innerWidth - panelWidth - SEARCH_PANEL_WIDTH - 8, position.x)
    ),
    y: Math.max(8, Math.min(window.innerHeight - terminalHeight - height - 8, position.y)),
  }
}

function createActiveSearchTarget(
  match: HydratedWorkflowSearchMatch,
  query: string
): ActiveSearchTarget {
  return {
    matchId: match.id,
    blockId: match.blockId,
    subBlockId: match.subBlockId,
    canonicalSubBlockId: match.canonicalSubBlockId,
    valuePath: match.valuePath,
    kind: match.kind,
    targetKind: match.target.kind,
    subBlockType: match.subBlockType,
    rawValue: match.rawValue,
    searchText: match.searchText,
    query,
    range: match.range,
    structuredOccurrenceIndex: match.structuredOccurrenceIndex,
    displayLabel: match.displayLabel,
    resourceGroupKey: match.resource?.resourceGroupKey,
  }
}

export function WorkflowSearchReplace() {
  const { isOpen, open } = useWorkflowSearchReplaceStore(
    useShallow((state) => ({ isOpen: state.isOpen, open: state.open }))
  )
  const focusSearchInputRef = useRef<(() => void) | null>(null)

  useRegisterGlobalCommands([
    createCommand({
      id: 'open-workflow-search-replace',
      handler: () => {
        open()
        focusSearchInputRef.current?.()
      },
    }),
  ])

  return isOpen ? <WorkflowSearchReplacePanel focusRef={focusSearchInputRef} /> : null
}

interface WorkflowSearchReplacePanelProps {
  /** Lets the shortcut re-select the query while the panel is already open. */
  focusRef: RefObject<(() => void) | null>
}

function WorkflowSearchReplacePanel({ focusRef }: WorkflowSearchReplacePanelProps) {
  const { workspaceId } = useWorkflowScope()
  const scopedWorkflowId = useScopedWorkflowId()
  const activeWorkflowId = useWorkflowRegistry((state) => state.activeWorkflowId)
  const workflowId = activeWorkflowId ?? scopedWorkflowId
  const currentWorkflow = useCurrentWorkflow()
  const workflowSubblockValues = useSubBlockStore((state) =>
    workflowId ? state.workflowValues[workflowId] : undefined
  )
  const { data: workflows = {} } = useWorkflowMap(workspaceId)
  const { data: folders = {} } = useFolderMap(workspaceId)
  const workflowMetadata = workflowId ? workflows[workflowId] : undefined
  const workflowLocked = isWorkflowEffectivelyLocked(workflowMetadata, folders)
  const searchReadOnly = currentWorkflow.isSnapshotView || workflowLocked
  const readonlyReason = currentWorkflow.isSnapshotView
    ? 'Snapshot view is readonly'
    : workflowLocked
      ? 'Workflow is locked'
      : undefined
  const userPermissions = useUserPermissionsContext()
  const {
    collaborativeBatchSetSubblockValues,
    collaborativeUpdateIterationCollection,
    collaborativeUpdateIterationCount,
  } = useCollaborativeWorkflow()
  const searchInputRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  const controlsEdges = useScrollEdges(controlsRef)
  const [isApplying, setIsApplying] = useState(false)
  const [isReplaceExpanded, setIsReplaceExpanded] = useState(false)
  const [resourceReplacementByContext, setResourceReplacementByContext] = useState<
    Record<string, string>
  >({})

  const {
    query,
    replacement: textReplacement,
    activeMatchId,
    position,
    close,
    setPosition,
    setQuery,
    setReplacement,
    setActiveMatchId,
  } = useWorkflowSearchReplaceStore(
    useShallow((state) => ({
      query: state.query,
      replacement: state.replacement,
      activeMatchId: state.activeMatchId,
      position: state.position,
      close: state.close,
      setPosition: state.setPosition,
      setQuery: state.setQuery,
      setReplacement: state.setReplacement,
      setActiveMatchId: state.setActiveMatchId,
    }))
  )
  const prevQueryRef = useRef<string | null>(null)
  const afterReplaceIndexRef = useRef<number | null>(null)
  const { data: workspaceCredentials } = useWorkspaceCredentials({ workspaceId })
  const { data: customTools = [] } = useCustomTools(workspaceId ?? '')
  const { mcpTools } = useMcpTools(workspaceId ?? '')
  const mcpToolNamesById = useMemo(() => {
    const names = new Map<string, string>()
    for (const t of mcpTools) {
      if (!names.has(t.id)) names.set(t.id, t.name)
    }
    return names
  }, [mcpTools])

  const searchBlocks = useMemo(
    () =>
      getWorkflowSearchBlocks({
        blocks: currentWorkflow.blocks,
        isSnapshotView: currentWorkflow.isSnapshotView,
        subblockValues: workflowSubblockValues,
      }),
    [currentWorkflow.blocks, currentWorkflow.isSnapshotView, workflowSubblockValues]
  )

  const credentialTypeById = useMemo(
    () =>
      Object.fromEntries(
        (workspaceCredentials ?? []).map((credential) => [credential.id, credential.type])
      ),
    [workspaceCredentials]
  )

  /** Overlay version invalidates getBlock-resolved tool names in the index. */
  const customBlockOverlayVersion = useCustomBlockOverlayVersion()
  const matches = useMemo(
    () =>
      indexWorkflowSearchMatches({
        workflow: { blocks: searchBlocks },
        query,
        mode: 'all',
        includeResourceMatchesWithoutQuery: true,
        isSnapshotView: currentWorkflow.isSnapshotView,
        isReadOnly: searchReadOnly,
        readonlyReason,
        workspaceId,
        workflowId,
        credentialTypeById,
        customTools,
        mcpToolNamesById,
      }),
    [
      currentWorkflow.isSnapshotView,
      credentialTypeById,
      customBlockOverlayVersion,
      customTools,
      mcpToolNamesById,
      query,
      readonlyReason,
      searchBlocks,
      searchReadOnly,
      workspaceId,
      workflowId,
    ]
  )

  const allHydratedMatches = useWorkflowSearchReferenceHydration({
    matches,
    workspaceId,
    workflowId,
  })
  const [replacementSearch, setReplacementSearch] = useState('')
  const chosenResourceReplacements = useMemo(
    () => Object.values(resourceReplacementByContext),
    [resourceReplacementByContext]
  )
  const resourceOptions = useWorkflowResourceReplacementOptions({
    matches,
    workspaceId,
    workflowId,
    query: replacementSearch,
    chosen: chosenResourceReplacements,
  })

  const hydratedMatches = useMemo(
    () =>
      dedupeOverlappingWorkflowSearchMatches(
        allHydratedMatches.filter((match) => workflowSearchMatchMatchesQuery(match, query))
      ),
    [allHydratedMatches, query]
  )

  useEffect(() => {
    const focusSearchInput = () => {
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    }
    focusSearchInput()
    focusRef.current = focusSearchInput
    return () => {
      focusRef.current = null
      usePanelEditorSearchStore.getState().setActiveSearchTarget(null)
    }
  }, [focusRef])

  /** A reader can search but never replace, so the replace row never opens for them. */
  const isReplaceShown = userPermissions.hasEditRole && isReplaceExpanded
  const panelHeight = isReplaceShown ? SEARCH_PANEL_EXPANDED_HEIGHT : SEARCH_PANEL_COLLAPSED_HEIGHT
  const { isFloatingLayout, updatePosition } = useFloatLayout({
    ref: panelRef,
    onPositionChange: setPosition,
  })
  const actualPosition = constrainSearchPanelPosition(
    position ?? getDefaultSearchPanelPosition(),
    panelHeight
  )

  const { handleMouseDown } = useFloatDrag({
    position: actualPosition,
    width: SEARCH_PANEL_WIDTH,
    height: panelHeight,
    onPositionChange: updatePosition,
  })

  useFloatBoundarySync({
    isOpen: true,
    position: actualPosition,
    width: SEARCH_PANEL_WIDTH,
    height: panelHeight,
    onPositionChange: updatePosition,
  })

  const handleSelectMatch = useCallback(
    (matchId: string) => {
      setActiveMatchId(matchId)
      const match = hydratedMatches.find((candidate) => candidate.id === matchId)
      if (!match) return
      if (!isFloatingLayout()) {
        useChatStore.getState().setIsChatOpen(false)
        useVariablesModalStore.getState().setIsOpen(false)
        usePanelStore.getState().setIsMobilePanelOpen(match.blockType !== 'note')
      }
      usePanelEditorStore.getState().setCurrentBlockId(match.blockId)
      usePanelEditorSearchStore.getState().setActiveSearchTarget({
        ...createActiveSearchTarget(match, query),
      })
    },
    [hydratedMatches, isFloatingLayout, query, setActiveMatchId]
  )

  const activeMatchIndex = hydratedMatches.findIndex((match) => match.id === activeMatchId)
  const activeMatch = activeMatchIndex >= 0 ? hydratedMatches[activeMatchIndex] : null
  const replaceAllTargetMatches = useMemo(() => {
    if (!activeMatch) return []
    if (isConstrainedResourceMatch(activeMatch)) {
      return getWorkflowSearchCompatibleResourceMatches(activeMatch, hydratedMatches)
    }
    if (activeMatch.kind === 'workflow-reference') {
      return hydratedMatches.filter(
        (match) => match.kind === 'workflow-reference' && match.editable
      )
    }

    if (activeMatch.kind === 'text') {
      return hydratedMatches.filter((match) => match.kind === 'text' && match.editable)
    }

    return []
  }, [activeMatch, hydratedMatches])
  const eligibleMatchIds = replaceAllTargetMatches.map((match) => match.id)
  const controlTargetMatches = activeMatch ? [activeMatch] : []
  const usesResourceReplacement = controlTargetMatches.some(isConstrainedResourceMatch)
  const resourceReplacementContextKey =
    activeMatch && isConstrainedResourceMatch(activeMatch)
      ? getWorkflowSearchMatchResourceGroupKey(activeMatch)
      : null
  const replacement = resourceReplacementContextKey
    ? (resourceReplacementByContext[resourceReplacementContextKey] ?? '')
    : textReplacement
  const handleReplacementChange = (nextReplacement: string) => {
    if (!resourceReplacementContextKey) {
      setReplacement(nextReplacement)
      return
    }

    setResourceReplacementByContext((current) => ({
      ...current,
      [resourceReplacementContextKey]: nextReplacement,
    }))
  }
  const compatibleResourceOptions = getCompatibleResourceReplacementOptions(
    controlTargetMatches,
    resourceOptions
  )
  const missingReplacementReason =
    replacement.trim().length > 0
      ? undefined
      : usesResourceReplacement
        ? 'Select a replacement'
        : 'Enter a replacement'
  const replaceActiveBlockedReason = !activeMatch
    ? 'No current match'
    : !activeMatch.editable
      ? 'Match is read-only'
      : (missingReplacementReason ??
        getWorkflowSearchReplacementIssue({
          matches: [activeMatch],
          replacement,
          resourceOptions,
        }) ??
        undefined)
  const replaceAllBlockedReason =
    replaceAllTargetMatches.length === 0
      ? 'No replaceable matches'
      : (missingReplacementReason ??
        getWorkflowSearchReplacementIssue({
          matches: replaceAllTargetMatches,
          replacement,
          resourceOptions,
        }) ??
        undefined)

  const applySubflowUpdate = (update: WorkflowSearchReplaceSubflowUpdate) => {
    if (update.fieldId === WORKFLOW_SEARCH_SUBFLOW_FIELD_IDS.iterations) {
      if (typeof update.nextValue !== 'number') return
      collaborativeUpdateIterationCount(update.blockId, update.blockType, update.nextValue)
      return
    }

    collaborativeUpdateIterationCollection(
      update.blockId,
      update.blockType,
      String(update.nextValue)
    )
  }

  useEffect(() => {
    const queryChanged = prevQueryRef.current !== query
    prevQueryRef.current = query

    if (hydratedMatches.length === 0) {
      afterReplaceIndexRef.current = null
      if (activeMatchId) setActiveMatchId(null)
      usePanelEditorSearchStore.getState().setActiveSearchTarget(null)
      return
    }

    if (!activeMatchId || !hydratedMatches.some((match) => match.id === activeMatchId)) {
      const replaceIndex = afterReplaceIndexRef.current
      afterReplaceIndexRef.current = null

      if (queryChanged) {
        handleSelectMatch(hydratedMatches[0].id)
      } else if (replaceIndex !== null) {
        handleSelectMatch(hydratedMatches[Math.min(replaceIndex, hydratedMatches.length - 1)].id)
      } else {
        setActiveMatchId(null)
        usePanelEditorSearchStore.getState().setActiveSearchTarget(null)
      }
      return
    }

    const activeHydratedMatch = hydratedMatches.find((match) => match.id === activeMatchId)
    if (!activeHydratedMatch) return
    usePanelEditorSearchStore
      .getState()
      .setActiveSearchTarget(createActiveSearchTarget(activeHydratedMatch, query))
  }, [activeMatchId, handleSelectMatch, hydratedMatches, query, setActiveMatchId])

  const handleMoveActiveMatch = (delta: number) => {
    if (hydratedMatches.length === 0) return
    if (activeMatchIndex < 0) {
      handleSelectMatch(hydratedMatches[delta > 0 ? 0 : hydratedMatches.length - 1].id)
      return
    }
    const nextIndex = (activeMatchIndex + delta + hydratedMatches.length) % hydratedMatches.length
    handleSelectMatch(hydratedMatches[nextIndex].id)
  }

  const handleApply = (matchIds: string[], replaceActiveIndex?: number) => {
    if (!workflowId || isApplying || searchReadOnly || !userPermissions.canEdit) return
    if (replaceActiveIndex !== undefined) afterReplaceIndexRef.current = replaceActiveIndex
    setIsApplying(true)
    let committed = false

    try {
      const selectedIds = new Set(matchIds)
      const plan = buildWorkflowSearchReplacePlan({
        blocks: searchBlocks,
        matches: hydratedMatches,
        selectedMatchIds: selectedIds,
        defaultReplacement: replacement,
        resourceReplacementOptions: resourceOptions,
      })

      if (plan.conflicts.length > 0) {
        const [firstConflict] = plan.conflicts
        toast.error("Couldn't replace matches", {
          description: firstConflict?.reason || 'Some matches changed. Search again',
        })
        return
      }

      const batchUpdates = plan.updates.map((update) => ({
        blockId: update.blockId,
        subblockId: update.subBlockId,
        value: update.nextValue,
        expectedValue: update.previousValue,
      }))

      for (const update of plan.updates) {
        const block = searchBlocks[update.blockId]
        const blockConfig = block ? getBlock(block.type) : null
        if (!blockConfig?.subBlocks) continue

        const dependentClears = getTransitiveSubBlockDependents(blockConfig.subBlocks, [
          update.subBlockId,
        ])
        for (const clear of dependentClears) {
          const alreadyUpdated = batchUpdates.some(
            (candidate) =>
              candidate.blockId === update.blockId && candidate.subblockId === clear.subBlockId
          )
          if (alreadyUpdated) continue

          const currentValue = useSubBlockStore
            .getState()
            .getValue(update.blockId, clear.subBlockId)
          if (currentValue === '' || currentValue === null || currentValue === undefined) continue
          batchUpdates.push({
            blockId: update.blockId,
            subblockId: clear.subBlockId,
            value: '',
            expectedValue: currentValue,
          })
        }
      }

      if (batchUpdates.length === 0 && plan.subflowUpdates.length === 0) {
        toast({ message: 'No matches can be replaced' })
        return
      }

      const applied = collaborativeBatchSetSubblockValues(batchUpdates, {
        subflowUpdates: plan.subflowUpdates.map((update) => ({
          blockId: update.blockId,
          blockType: update.blockType,
          fieldId: update.fieldId,
          before: update.previousValue,
          after: update.nextValue,
        })),
      })
      if (!applied) {
        toast.error("Couldn't replace matches")
        return
      }

      for (const update of plan.subflowUpdates) {
        applySubflowUpdate(update)
      }

      const replacedCount = plan.updates.length + plan.subflowUpdates.length
      toast({
        message: `Replaced ${countLabel(replacedCount, 'field')}`,
      })
      committed = true
    } finally {
      setIsApplying(false)
      if (!committed) afterReplaceIndexRef.current = null
    }
  }

  const handleReplaceActive = () => {
    if (!activeMatch) return
    handleApply([activeMatch.id], activeMatchIndex)
  }

  const handleReplaceAll = () => {
    handleApply(eligibleMatchIds)
  }

  const matchCountLabel =
    hydratedMatches.length === 0
      ? 'No results'
      : activeMatchIndex >= 0
        ? `${activeMatchIndex + 1} of ${hydratedMatches.length}`
        : `0 of ${hydratedMatches.length}`
  return (
    <div
      role='dialog'
      aria-label='Search and replace'
      ref={panelRef}
      onKeyDown={(event) => closeFloatingPanelOnEscape(event, close)}
      className={cn(
        FLOATING_PANEL_CLASS,
        'max-md:relative max-md:top-auto! max-md:left-auto! max-md:max-h-[50%] max-md:min-h-0! max-md:w-full! max-md:shrink-0 max-md:rounded-none'
      )}
      style={{
        left: `${actualPosition.x}px`,
        top: `${actualPosition.y}px`,
        width: `${SEARCH_PANEL_WIDTH}px`,
        minHeight: `${panelHeight}px`,
      }}
    >
      <div
        role='presentation'
        className='flex h-8 shrink-0 cursor-grab items-center justify-between gap-2.5 bg-[var(--surface-1)] p-0 active:cursor-grabbing max-md:h-11 max-md:cursor-default'
        onMouseDown={(event) => {
          if (isFloatingLayout()) handleMouseDown(event)
        }}
      >
        <div className='flex min-w-0 items-center'>
          <span className='truncate text-sm text-[var(--text-primary)]'>Search and replace</span>
        </div>
        <div
          role='presentation'
          className='flex shrink-0 items-center gap-2'
          onMouseDown={(event) => event.stopPropagation()}
        >
          <span className='text-caption text-[var(--text-muted)]'>{matchCountLabel}</span>
          <Button
            aria-label='Close search'
            variant='ghost'
            size='icon-sm'
            className='max-md:pointer-coarse:size-11'
            onClick={close}
          >
            <X className='size-3.5' />
          </Button>
        </div>
      </div>

      <div
        ref={controlsRef}
        className={cn('min-h-0 max-md:overflow-y-auto max-md:overscroll-contain', scrollFadeClass)}
        {...scrollFadeAttributes(controlsEdges)}
      >
        <div className='grid grid-cols-[2rem_minmax(0,1fr)_2rem_2rem] items-start gap-1.5 max-md:pointer-coarse:grid-cols-[2.75rem_minmax(0,1fr)_2.75rem_2.75rem]'>
          {userPermissions.hasEditRole && (
            <Button
              variant='ghost'
              size='icon'
              className='max-md:pointer-coarse:size-11'
              aria-label={isReplaceShown ? 'Hide replace controls' : 'Show replace controls'}
              onClick={() => setIsReplaceExpanded((expanded) => !expanded)}
            >
              <ChevronRight
                className={cn(
                  'size-4 text-[var(--text-icon)] transition-transform',
                  isReplaceShown && 'rotate-90'
                )}
              />
            </Button>
          )}
          <Input
            ref={searchInputRef}
            className='col-start-2'
            value={query}
            placeholder='Search workflow…'
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              handleMoveActiveMatch(event.shiftKey ? -1 : 1)
            }}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button
            aria-label='Previous match'
            variant='ghost'
            size='icon'
            className='max-md:pointer-coarse:size-11'
            disabled={hydratedMatches.length === 0}
            disabledReason={NO_MATCHES_REASON}
            onClick={() => handleMoveActiveMatch(-1)}
          >
            <ChevronUp className='size-4 text-[var(--text-icon)]' />
          </Button>
          <Button
            aria-label='Next match'
            variant='ghost'
            size='icon'
            className='max-md:pointer-coarse:size-11'
            disabled={hydratedMatches.length === 0}
            disabledReason={NO_MATCHES_REASON}
            onClick={() => handleMoveActiveMatch(1)}
          >
            <ChevronDown className='size-4 text-[var(--text-icon)]' />
          </Button>

          {isReplaceShown && (
            <div className='col-start-2 col-end-5'>
              <ReplacementControls
                replacement={replacement}
                compatibleResourceOptions={compatibleResourceOptions}
                usesResourceReplacement={usesResourceReplacement}
                eligibleCount={eligibleMatchIds.length}
                disabled={searchReadOnly || !userPermissions.canEdit}
                disabledReason={readonlyReason ?? userPermissions.editPausedReason}
                isApplying={isApplying}
                replaceActiveBlockedReason={replaceActiveBlockedReason}
                replaceAllBlockedReason={replaceAllBlockedReason}
                onReplacementChange={handleReplacementChange}
                onReplacementSearchChange={setReplacementSearch}
                onReplaceActive={handleReplaceActive}
                onReplaceAll={handleReplaceAll}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
