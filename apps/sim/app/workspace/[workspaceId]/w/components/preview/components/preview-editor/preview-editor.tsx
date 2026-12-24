'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  Chip,
  cn,
  Code,
  Combobox,
  FieldDivider,
  focusRingClass,
  handleKeyboardActivation,
  Input,
  Label,
  OverflowText,
  PanelResizer,
  type PanelResizerKey,
  Spinner,
  stepPanelSize,
  Tooltip,
} from '@sim/emcn'
import { ArrowUpRight, ChevronDown, ChevronUp, Key, X } from '@sim/emcn/icons'
import { evaluateSubBlockCondition } from '@sim/workflow-code/catalog/canonical-index'
import { ReactFlowProvider } from '@xyflow/react'
import { DELETED_WORKFLOW_LABEL } from '@/lib/workflows/labels'
import { extractReferencePrefixes } from '@/lib/workflows/sanitization/references'
import {
  buildCanonicalIndexForSurface,
  hasAdvancedValues,
  isSubBlockFeatureEnabled,
  isSubBlockVisibleForMode,
  isToolInputOnlySubBlock,
} from '@/lib/workflows/subblocks/visibility'
import { copyWithToast } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { SubBlock } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components'
import { EDITOR_SECTION_HEADER_CLASS } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/utils'
import { PreviewContextMenu } from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-context-menu'
import { PreviewWorkflow } from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-workflow'
import { PreviewScope } from '@/app/workspace/[workspaceId]/w/components/preview/preview-scope'
import { getBlock } from '@/blocks'
import { BlockTile } from '@/blocks/block-tile'
import type { BlockConfig, SubBlockConfig, SubBlockType } from '@/blocks/types'
import { normalizeName } from '@/executor/constants'
import { useWorkflowState } from '@/hooks/queries/workflows'
import { useContextMenu } from '@/hooks/use-context-menu'
import type { BlockState, Loop, Parallel } from '@/stores/workflows/workflow/types'

/**
 * CSS override to show full opacity and prevent interaction in readonly preview mode.
 * Extracted to avoid duplicating the style block in multiple places.
 */
const READONLY_PREVIEW_STYLES = `
  .readonly-preview,
  .readonly-preview * {
    cursor: default !important;
  }
  .readonly-preview [disabled],
  .readonly-preview [data-disabled],
  .readonly-preview input,
  .readonly-preview textarea,
  .readonly-preview [role="combobox"],
  .readonly-preview [role="slider"],
  .readonly-preview [role="switch"],
  .readonly-preview [role="checkbox"] {
    opacity: 1 !important;
    pointer-events: none;
  }
  .readonly-preview .opacity-50 {
    opacity: 1 !important;
  }
`

interface ExtractedReferences {
  workflowVars: string[]
  envVars: string[]
}

/**
 * Extract all variable references from nested subblock values
 */
function extractAllReferencesFromSubBlocks(
  subBlockValues: Record<string, unknown>
): ExtractedReferences {
  const workflowVars = new Set<string>()
  const envVars = new Set<string>()

  const processValue = (value: unknown) => {
    if (typeof value === 'string') {
      const extracted = extractReferencePrefixes(value)
      for (const ref of extracted) {
        if (ref.prefix === 'variable') workflowVars.add(ref.raw)
      }

      const envMatches = value.match(/\{\{([^{}]+)\}\}/g)
      if (envMatches) {
        envMatches.forEach((match) => envVars.add(match))
      }
    } else if (Array.isArray(value)) {
      value.forEach(processValue)
    } else if (value && typeof value === 'object') {
      if ('value' in value) {
        processValue((value as { value: unknown }).value)
      } else {
        Object.values(value).forEach(processValue)
      }
    }
  }

  Object.values(subBlockValues).forEach(processValue)
  return {
    workflowVars: Array.from(workflowVars),
    envVars: Array.from(envVars),
  }
}

/**
 * Format a value for inline display (single line, truncated)
 */
function formatInlineValue(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

interface ResolvedVariable {
  ref: string
  name: string
  value: string
}

interface ConnectionsSectionProps {
  workflowVars: ResolvedVariable[]
  envVars: ResolvedVariable[]
  onContextMenu?: (e: React.MouseEvent, value: string) => void
  /** Height of the connections section */
  height: number
  /** Whether the section is being resized */
  isResizing: boolean
  /** Whether the connections are at minimum height (collapsed) */
  isAtMinHeight: boolean
  /** Handler for resize mouse down */
  onResizeMouseDown: (e: React.MouseEvent) => void
  /** Handler for an arrow or Home/End key on the focused resize handle */
  onResizeStep: (key: PanelResizerKey) => void
  /** Handler for toggling collapsed state */
  onToggleCollapsed: () => void
}

/**
 * Section showing resolved variable references - styled like the connections section in editor
 */
function ConnectionsSection({
  workflowVars,
  envVars,
  onContextMenu,
  height,
  isResizing,
  isAtMinHeight,
  onResizeMouseDown,
  onResizeStep,
  onToggleCollapsed,
}: ConnectionsSectionProps) {
  const [expandedVariables, setExpandedVariables] = useState(true)
  const [expandedEnvVars, setExpandedEnvVars] = useState(true)

  if (workflowVars.length === 0 && envVars.length === 0) return null

  const handleValueContextMenu = (e: React.MouseEvent, value: string) => {
    if (value && value !== '—' && value !== '[REDACTED]' && onContextMenu) {
      onContextMenu(e, value)
    }
  }

  return (
    <div
      className={cn(
        'flex shrink-0 flex-col overflow-hidden border-t border-[var(--border)]',
        !isResizing && 'transition-[height] duration-100 ease-out'
      )}
      style={{ height: `${height}px` }}
    >
      <div className='relative'>
        <PanelResizer
          orientation='horizontal'
          aria-label='Resize connections'
          value={height}
          aria-valuemin={MIN_CONNECTIONS_HEIGHT}
          aria-valuemax={MAX_CONNECTIONS_HEIGHT}
          onStep={onResizeStep}
          onMouseDown={onResizeMouseDown}
          className='absolute -top-1 right-0 left-0 z-30 h-2'
        />
      </div>

      {/* Header with Chevron */}
      <div
        className={cn(EDITOR_SECTION_HEADER_CLASS, focusRingClass)}
        onClick={onToggleCollapsed}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onToggleCollapsed()
          }
        }}
        role='button'
        tabIndex={0}
        aria-label={isAtMinHeight ? 'Expand connections' : 'Collapse connections'}
      >
        <ChevronUp
          className={cn('size-3.5 transition-transform', !isAtMinHeight && 'rotate-180')}
        />
        <div className='text-control text-[var(--text-primary)]'>Connections</div>
      </div>

      {/* Content - styled like ConnectionBlocks */}
      <div className='flex-1 space-y-0.5 overflow-x-hidden overflow-y-auto px-1.5 pb-2'>
        {/* Workflow Variables */}
        {workflowVars.length > 0 && (
          <div className='mb-0.5 last:mb-0'>
            <div
              role='button'
              tabIndex={0}
              aria-expanded={expandedVariables}
              className='group flex h-6.5 cursor-pointer items-center gap-2 rounded-lg px-1.5 text-sm hover-hover:bg-[var(--surface-hover)]'
              onClick={() => setExpandedVariables(!expandedVariables)}
              onKeyDown={(event) =>
                handleKeyboardActivation(event, () => setExpandedVariables(!expandedVariables))
              }
            >
              <BlockTile blockType='variables' size='sm' />
              <OverflowText
                label='Variables'
                className='flex-1 text-[var(--text-muted)] group-hover:text-[var(--text-primary)]'
                focusTarget='nearest-interactive'
              />
              <ChevronDown
                className={cn(
                  'size-3.5 shrink-0 transition-transform duration-100',
                  'text-[var(--text-muted)] group-hover:text-[var(--text-primary)]',
                  expandedVariables && 'rotate-180'
                )}
              />
            </div>
            {expandedVariables && (
              <div className='relative mt-0.5 ml-3 space-y-0.5 pl-2.5'>
                <div className='pointer-events-none absolute top-1 bottom-1 left-0 w-px bg-[var(--border)]' />
                {workflowVars.map((v) => (
                  <div
                    key={v.ref}
                    className='group flex min-h-6.5 flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-lg px-1.5 py-1 text-sm hover-hover:bg-[var(--surface-hover)]'
                    onContextMenu={(e) => handleValueContextMenu(e, v.value)}
                  >
                    <span className='shrink-0 text-[var(--text-muted)] group-hover:text-[var(--text-primary)]'>
                      {v.name}
                    </span>
                    <span className='min-w-0 break-all text-[var(--text-muted)]'>{v.value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Secrets */}
        {envVars.length > 0 && (
          <div className='mb-0.5 last:mb-0'>
            <div
              role='button'
              tabIndex={0}
              aria-expanded={expandedEnvVars}
              className='group flex h-6.5 cursor-pointer items-center gap-2 rounded-lg px-1.5 text-sm hover-hover:bg-[var(--surface-hover)]'
              onClick={() => setExpandedEnvVars(!expandedEnvVars)}
              onKeyDown={(event) =>
                handleKeyboardActivation(event, () => setExpandedEnvVars(!expandedEnvVars))
              }
            >
              <Key className='size-3.5 shrink-0 text-[var(--text-icon)]' />
              <OverflowText
                label='Secrets'
                className='flex-1 text-[var(--text-muted)] group-hover:text-[var(--text-primary)]'
                focusTarget='nearest-interactive'
              />
              <ChevronDown
                className={cn(
                  'size-3.5 shrink-0 transition-transform duration-100',
                  'text-[var(--text-muted)] group-hover:text-[var(--text-primary)]',
                  expandedEnvVars && 'rotate-180'
                )}
              />
            </div>
            {expandedEnvVars && (
              <div className='relative mt-0.5 ml-3 space-y-0.5 pl-2.5'>
                <div className='pointer-events-none absolute top-1 bottom-1 left-0 w-px bg-[var(--border)]' />
                {envVars.map((v) => (
                  <div
                    key={v.ref}
                    className='group flex min-h-6.5 flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-lg px-1.5 py-1 text-sm hover-hover:bg-[var(--surface-hover)]'
                  >
                    <span className='shrink-0 text-[var(--text-muted)] group-hover:text-[var(--text-primary)]'>
                      {v.name}
                    </span>
                    <span className='min-w-0 break-all text-[var(--text-muted)]'>{v.value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Configuration for subflow types (loop and parallel) - matches use-subflow-editor.ts
 */
const SUBFLOW_CONFIG = {
  loop: {
    typeLabels: {
      for: 'For loop',
      forEach: 'For each',
      while: 'While loop',
      doWhile: 'Do while loop',
    },
  },
  parallel: {
    typeLabels: {
      count: 'Parallel count',
      collection: 'Parallel each',
    },
  },
} as const

interface SubflowConfigDisplayProps {
  block: BlockState
  loop?: Loop
  parallel?: Parallel
}

/**
 * Display subflow (loop/parallel) configuration in preview mode.
 * Matches the exact UI structure of SubflowEditor.
 */
function SubflowConfigDisplay({ block, loop, parallel }: SubflowConfigDisplayProps) {
  const isLoop = block.type === 'loop'
  const config = isLoop ? SUBFLOW_CONFIG.loop : SUBFLOW_CONFIG.parallel

  const currentType = isLoop
    ? loop?.loopType || (block.data?.loopType as string) || 'for'
    : parallel?.parallelType || (block.data?.parallelType as string) || 'count'

  const typeOptions = Object.entries(config.typeLabels).map(([value, label]) => ({
    value,
    label,
  }))

  const isCountMode = currentType === 'for' || currentType === 'count'
  const isConditionMode = currentType === 'while' || currentType === 'doWhile'

  const iterations = isLoop
    ? (loop?.iterations ?? (block.data?.count as number) ?? 5)
    : (parallel?.count ?? (block.data?.count as number) ?? 1)

  const getEditorValue = (): string => {
    if (isConditionMode && isLoop) {
      if (currentType === 'while') {
        return loop?.whileCondition || (block.data?.whileCondition as string) || ''
      }
      return loop?.doWhileCondition || (block.data?.doWhileCondition as string) || ''
    }

    if (isLoop) {
      const items = loop?.forEachItems ?? block.data?.collection
      return typeof items === 'string' ? items : JSON.stringify(items) || ''
    }

    const distribution = parallel?.distribution ?? block.data?.collection
    return typeof distribution === 'string' ? distribution : JSON.stringify(distribution) || ''
  }

  const editorValue = getEditorValue()

  const getConfigLabel = (): string => {
    if (isCountMode) {
      return `${isLoop ? 'Loop' : 'Parallel'} iterations`
    }
    if (isConditionMode) {
      return 'While condition'
    }
    return `${isLoop ? 'Collection' : 'Parallel'} items`
  }

  return (
    <div className='flex-1 overflow-x-hidden overflow-y-auto pt-2 pb-2'>
      {/* Type Selection - matches SubflowEditor */}
      <div>
        <Label className='mb-2 block pl-0.5'>{isLoop ? 'Loop type' : 'Parallel type'}</Label>
        <Combobox
          options={typeOptions}
          value={currentType}
          onChange={() => {}}
          disabled
          placeholder='Select type'
        />
      </div>

      {/* Dashed Line Separator - matches SubflowEditor */}
      <FieldDivider className='pb-2.5' />

      {/* Configuration - matches SubflowEditor */}
      <div>
        <Label className='mb-2 block pl-0.5'>{getConfigLabel()}</Label>

        {isCountMode ? (
          <Input
            type='text'
            value={iterations.toString()}
            onChange={() => {}}
            disabled
            className='mb-1'
          />
        ) : (
          <div className='relative'>
            <Code.Container>
              <Code.Content>
                <Code.Placeholder gutterWidth={0} show={editorValue.length === 0}>
                  {isConditionMode ? '<counter.value> < 10' : "['item1', 'item2', 'item3']"}
                </Code.Placeholder>
                <div
                  className='min-h-6 px-3 py-2 font-mono text-control break-all whitespace-pre-wrap text-[var(--text-muted)]'
                  style={{ pointerEvents: 'none' }}
                >
                  {editorValue || (
                    <span className='text-[var(--text-muted)]'>
                      {isConditionMode ? '<counter.value> < 10' : "['item1', 'item2', 'item3']"}
                    </span>
                  )}
                </div>
              </Code.Content>
            </Code.Container>
          </div>
        )}
      </div>
    </div>
  )
}

interface WorkflowVariable {
  id: string
  name: string
  type: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'plain'
  value: unknown
}

interface PreviewEditorProps {
  block: BlockState
  /** Workflow variables for resolving variable references */
  workflowVariables?: Record<string, WorkflowVariable>
  /** Loop configurations for subflow blocks */
  loops?: Record<string, Loop>
  /** Parallel configurations for subflow blocks */
  parallels?: Record<string, Parallel>
  /** Optional close handler - if not provided, no close button is shown */
  onClose?: () => void
}

/** Minimum height for the connections section (header only) */
const MIN_CONNECTIONS_HEIGHT = 30
/** Maximum height for the connections section */
const MAX_CONNECTIONS_HEIGHT = 300
/** Default height for the connections section */
const DEFAULT_CONNECTIONS_HEIGHT = 150

/**
 * Readonly sidebar panel showing block configuration using SubBlock components.
 */
function PreviewEditorContent({
  block,
  workflowVariables,
  loops,
  parallels,
  onClose,
}: PreviewEditorProps) {
  const normalizedWorkflowVariables = useMemo(() => {
    if (!workflowVariables) return []
    return Object.values(workflowVariables)
  }, [workflowVariables])

  const blockConfig = getBlock(block.type) as BlockConfig | undefined
  const subBlockValues = block.subBlocks || {}

  const { workspaceId } = useWorkflowScope()

  const isWorkflowBlock = block.type === 'workflow' || block.type === 'workflow_input'

  /** Extracts child workflow ID from subblock values for workflow blocks */
  const childWorkflowId = useMemo(() => {
    if (!isWorkflowBlock) return null
    const workflowIdValue = subBlockValues?.workflowId
    if (workflowIdValue && typeof workflowIdValue === 'object' && 'value' in workflowIdValue) {
      return (workflowIdValue as { value: unknown }).value as string | null
    }
    return workflowIdValue as string | null
  }, [isWorkflowBlock, subBlockValues?.workflowId])

  const { data: childWorkflowState, isLoading: isLoadingChildWorkflow } = useWorkflowState(
    childWorkflowId ?? undefined
  )
  const isMissingChildWorkflow =
    Boolean(childWorkflowId) && !isLoadingChildWorkflow && !childWorkflowState

  const handleExpandChildWorkflow = useCallback(() => {
    if (!childWorkflowId || !workspaceId) return
    window.open(`/workspace/${workspaceId}/w/${childWorkflowId}`, '_blank', 'noopener,noreferrer')
  }, [childWorkflowId, workspaceId])

  const subBlocksRef = useRef<HTMLDivElement>(null)

  const [connectionsHeight, setConnectionsHeight] = useState(DEFAULT_CONNECTIONS_HEIGHT)
  const [isResizing, setIsResizing] = useState(false)
  const startYRef = useRef<number>(0)
  const startHeightRef = useRef<number>(0)

  const {
    isOpen: isContextMenuOpen,
    position: contextMenuPosition,
    menuRef: contextMenuRef,
    handleContextMenu,
    closeMenu: closeContextMenu,
  } = useContextMenu()

  const [contextMenuContent, setContextMenuContent] = useState('')

  const openContextMenu = useCallback(
    (e: React.MouseEvent, content: string) => {
      setContextMenuContent(content)
      handleContextMenu(e)
    },
    [handleContextMenu]
  )

  const handleSubblockContextMenu = useCallback(
    (e: React.MouseEvent, config: SubBlockConfig) => {
      if (config.password || config.type === 'oauth-input') return

      const valueObj = subBlockValues[config.id]
      const value =
        valueObj && typeof valueObj === 'object' && 'value' in valueObj
          ? (valueObj as { value: unknown }).value
          : valueObj

      if (value !== undefined && value !== null && value !== '') {
        const content = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
        openContextMenu(e, content)
      }
    },
    [subBlockValues, openContextMenu]
  )

  const handleCopy = useCallback(() => {
    if (contextMenuContent) void copyWithToast(contextMenuContent, 'value')
  }, [contextMenuContent])

  const handleConnectionsResizeMouseDown = useCallback(
    (e: React.MouseEvent) => {
      setIsResizing(true)
      startYRef.current = e.clientY
      startHeightRef.current = connectionsHeight
    },
    [connectionsHeight]
  )

  const handleConnectionsResizeStep = useCallback((key: PanelResizerKey) => {
    setConnectionsHeight((height) =>
      stepPanelSize(key, height, {
        min: MIN_CONNECTIONS_HEIGHT,
        max: MAX_CONNECTIONS_HEIGHT,
        grows: 'up',
      })
    )
  }, [])

  const toggleConnectionsCollapsed = useCallback(() => {
    setConnectionsHeight((prev) =>
      prev <= MIN_CONNECTIONS_HEIGHT ? DEFAULT_CONNECTIONS_HEIGHT : MIN_CONNECTIONS_HEIGHT
    )
  }, [])

  useEffect(() => {
    if (!isResizing) return

    const handleMouseMove = (e: MouseEvent) => {
      const deltaY = startYRef.current - e.clientY
      let newHeight = startHeightRef.current + deltaY
      newHeight = Math.max(MIN_CONNECTIONS_HEIGHT, Math.min(MAX_CONNECTIONS_HEIGHT, newHeight))
      setConnectionsHeight(newHeight)
    }

    const handleMouseUp = () => {
      setIsResizing(false)
    }

    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
    document.body.style.cursor = 'ns-resize'
    document.body.style.userSelect = 'none'

    return () => {
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }, [isResizing])

  const isConnectionsAtMinHeight = connectionsHeight <= MIN_CONNECTIONS_HEIGHT + 5

  const extractedRefs = useMemo(
    () => extractAllReferencesFromSubBlocks(subBlockValues),
    [subBlockValues]
  )

  const resolvedWorkflowVars = useMemo((): ResolvedVariable[] => {
    return extractedRefs.workflowVars.map((ref) => {
      const inner = ref.slice(1, -1)
      const parts = inner.split('.')
      const varName = parts.slice(1).join('.')

      let value = '—'
      if (normalizedWorkflowVariables.length > 0) {
        const normalizedVarName = normalizeName(varName)
        const matchedVar = normalizedWorkflowVariables.find(
          (v) => normalizeName(v.name) === normalizedVarName
        )
        if (matchedVar !== undefined) {
          value = formatInlineValue(matchedVar.value)
        }
      }

      return { ref, name: varName, value }
    })
  }, [extractedRefs.workflowVars, normalizedWorkflowVariables])

  const resolvedEnvVars = useMemo((): ResolvedVariable[] => {
    return extractedRefs.envVars.map((ref) => {
      const varName = ref.slice(2, -2)
      return { ref, name: varName, value: '[REDACTED]' }
    })
  }, [extractedRefs.envVars])

  const rawValues = useMemo(() => {
    return Object.entries(subBlockValues).reduce<Record<string, unknown>>((acc, [key, entry]) => {
      if (entry && typeof entry === 'object' && 'value' in entry) {
        acc[key] = (entry as { value: unknown }).value
      } else {
        acc[key] = entry
      }
      return acc
    }, {})
  }, [subBlockValues])

  const effectiveTrigger = block.triggerMode === true
  const canonicalIndex = useMemo(
    () => buildCanonicalIndexForSurface(blockConfig?.subBlocks || [], effectiveTrigger),
    [blockConfig?.subBlocks, effectiveTrigger]
  )

  const isSubflow = block.type === 'loop' || block.type === 'parallel'
  const loopConfig = block.type === 'loop' ? loops?.[block.id] : undefined
  const parallelConfig = block.type === 'parallel' ? parallels?.[block.id] : undefined

  if (isSubflow) {
    const isLoop = block.type === 'loop'
    const subflowName = block.name || (isLoop ? 'Loop' : 'Parallel')

    return (
      <div className='relative flex size-full flex-col overflow-hidden border-l border-[var(--border)] bg-[var(--surface-1)]'>
        {/* Header - styled like subflow header */}
        <div className='-mx-px flex shrink-0 items-center gap-2 rounded-b-sm border-x border-b border-[var(--border)] bg-[var(--surface-4)] px-3 py-1.5'>
          <BlockTile blockType={block.type} size='lg' />
          <OverflowText label={subflowName} className='flex-1 text-sm text-[var(--text-primary)]' />
          {onClose && (
            <Button
              aria-label='Close preview'
              variant='ghost'
              iconPadding='sm'
              className='shrink-0'
              onClick={onClose}
            >
              <X className='size-3.5' />
            </Button>
          )}
        </div>

        {/* Subflow Configuration */}
        <div className='flex flex-1 flex-col overflow-hidden'>
          <div className='flex-1 overflow-x-hidden overflow-y-auto'>
            <div className='readonly-preview px-2'>
              <style>{READONLY_PREVIEW_STYLES}</style>
              <SubflowConfigDisplay block={block} loop={loopConfig} parallel={parallelConfig} />
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (!blockConfig) {
    return (
      <div className='flex size-full flex-col overflow-hidden border-l border-[var(--border)] bg-[var(--surface-1)]'>
        <div className='-mx-px flex items-center gap-2 rounded-b-sm border-x border-b border-[var(--border)] bg-[var(--surface-4)] px-3 py-1.5'>
          <div className='size-4.5 rounded-md bg-[var(--surface-3)]' />
          <span className='text-sm text-[var(--text-primary)]'>
            {block.name || 'Unknown block'}
          </span>
        </div>
        <div className='p-3'>
          <p className='text-control text-[var(--text-muted)]'>Block settings not found</p>
        </div>
      </div>
    )
  }

  const canonicalModeOverrides = block.data?.canonicalModes
  const effectiveAdvanced =
    (block.advancedMode ?? false) ||
    hasAdvancedValues(blockConfig.subBlocks, rawValues, canonicalIndex)

  const isPureTriggerBlock = blockConfig.triggers?.enabled && blockConfig.category === 'triggers'

  const visibleSubBlocks = blockConfig.subBlocks.filter((subBlock) => {
    if (subBlock.hidden || subBlock.hideFromPreview) return false

    if (subBlock.type === ('trigger-config' as SubBlockType)) {
      return effectiveTrigger || isPureTriggerBlock
    }
    if ((subBlock.mode === 'trigger' || subBlock.mode === 'trigger-advanced') && !effectiveTrigger)
      return false
    if (effectiveTrigger && subBlock.mode !== 'trigger' && subBlock.mode !== 'trigger-advanced')
      return false
    if (!isSubBlockFeatureEnabled(subBlock)) return false

    // Configures the block as an agent tool; it has no meaning on the canvas.
    if (isToolInputOnlySubBlock(subBlock)) return false
    if (
      !isSubBlockVisibleForMode(
        subBlock,
        effectiveAdvanced,
        canonicalIndex,
        rawValues,
        canonicalModeOverrides
      )
    ) {
      return false
    }
    return evaluateSubBlockCondition(subBlock.condition, rawValues)
  })

  return (
    <div className='relative flex size-full flex-col overflow-hidden border-l border-[var(--border)] bg-[var(--surface-1)]'>
      {/* Header - styled like editor */}
      <div className='-mx-px flex shrink-0 items-center gap-2 rounded-b-sm border-x border-b border-[var(--border)] bg-[var(--surface-4)] px-3 py-1.5'>
        {block.type !== 'note' && <BlockTile blockType={block.type} size='lg' />}
        <OverflowText
          label={block.name || blockConfig.name}
          className='flex-1 text-sm text-[var(--text-primary)]'
        />
        {onClose && (
          <Button
            aria-label='Close preview'
            variant='ghost'
            iconPadding='sm'
            className='shrink-0'
            onClick={onClose}
          >
            <X className='size-3.5' />
          </Button>
        )}
      </div>

      {/* Content area */}
      <div className='flex flex-1 flex-col overflow-hidden'>
        {/* Main content sections */}
        <div ref={subBlocksRef} className='subblocks-section flex flex-1 flex-col overflow-hidden'>
          <div className='flex-1 overflow-x-hidden overflow-y-auto'>
            {/* Workflow Preview - only for workflow blocks with a selected child workflow */}
            {isWorkflowBlock && childWorkflowId && (
              <div className='px-2 pt-3'>
                <div className='subblock-content flex flex-col gap-2'>
                  <Label className='pl-0.5'>Workflow preview</Label>
                  <div className='relative h-[160px] overflow-hidden rounded-sm border border-[var(--border)]'>
                    {isLoadingChildWorkflow ? (
                      <div className='flex h-full items-center justify-center bg-[var(--surface-3)]'>
                        <Spinner />
                      </div>
                    ) : childWorkflowState ? (
                      <>
                        <div className='size-full [&_*]:cursor-grab! [&_*:active]:cursor-grabbing! [&_.react-flow__handle]:hidden!'>
                          <PreviewWorkflow
                            workflowState={childWorkflowState}
                            height={160}
                            width='100%'
                            isPannable={true}
                            defaultZoom={0.6}
                            fitPadding={0.15}
                            cursorStyle='grab'
                          />
                        </div>
                        <Tooltip.Root>
                          <Tooltip.Trigger asChild>
                            <Chip
                              aria-label='Open in new tab'
                              type='button'
                              variant='border-shadow'
                              size='sm'
                              iconOnly
                              onClick={handleExpandChildWorkflow}
                              className='absolute right-1.5 bottom-1.5 z-10'
                              leftIcon={ArrowUpRight}
                            />
                          </Tooltip.Trigger>
                          <Tooltip.Content side='top'>Open in new tab</Tooltip.Content>
                        </Tooltip.Root>
                      </>
                    ) : (
                      <div className='flex h-full items-center justify-center bg-[var(--surface-3)]'>
                        <span className='text-control text-[var(--text-muted)]'>
                          {isMissingChildWorkflow
                            ? DELETED_WORKFLOW_LABEL
                            : "Couldn't load preview"}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
                <FieldDivider subblockMarker />
              </div>
            )}

            {/* Subblock Values - Using SubBlock components in preview mode */}
            <div className='readonly-preview px-2 pt-3 pb-2'>
              <style>{READONLY_PREVIEW_STYLES}</style>
              {visibleSubBlocks.length > 0 ? (
                <div className='flex flex-col'>
                  {visibleSubBlocks.map((subBlockConfig, index) => (
                    <div
                      key={subBlockConfig.id}
                      className='subblock-row'
                      onContextMenu={(e) => handleSubblockContextMenu(e, subBlockConfig)}
                    >
                      <SubBlock
                        blockId={block.id}
                        config={subBlockConfig}
                        isPreview={true}
                        subBlockValues={subBlockValues}
                        dependencyContext={{
                          ...subBlockValues,
                          __canonicalModes: canonicalModeOverrides,
                        }}
                        disabled={true}
                      />
                      {index < visibleSubBlocks.length - 1 && (
                        <FieldDivider
                          subblockMarker
                          className={
                            visibleSubBlocks[index + 1]?.hideDividerBefore
                              ? '[&>div]:invisible'
                              : undefined
                          }
                        />
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className='py-4 text-center'>
                  <p className='text-control text-[var(--text-muted)]'>
                    This block has no settings
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Connections Section - Only show when there are connections */}
        {(resolvedWorkflowVars.length > 0 || resolvedEnvVars.length > 0) && (
          <ConnectionsSection
            workflowVars={resolvedWorkflowVars}
            envVars={resolvedEnvVars}
            onContextMenu={openContextMenu}
            height={connectionsHeight}
            isResizing={isResizing}
            isAtMinHeight={isConnectionsAtMinHeight}
            onResizeMouseDown={handleConnectionsResizeMouseDown}
            onResizeStep={handleConnectionsResizeStep}
            onToggleCollapsed={toggleConnectionsCollapsed}
          />
        )}
      </div>

      {/* Context Menu */}
      <PreviewContextMenu
        isOpen={isContextMenuOpen}
        position={contextMenuPosition}
        menuRef={contextMenuRef}
        onClose={closeContextMenu}
        onCopy={handleCopy}
      />
    </div>
  )
}

/**
 * Preview editor wrapped in ReactFlowProvider for hook compatibility.
 */
export function PreviewEditor(props: PreviewEditorProps) {
  return (
    <PreviewScope>
      <ReactFlowProvider>
        <PreviewEditorContent {...props} />
      </ReactFlowProvider>
    </PreviewScope>
  )
}
