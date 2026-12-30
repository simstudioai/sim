'use client'

import { useCallback, useMemo, useState } from 'react'
import {
  Button,
  cn,
  Code,
  Combobox,
  EmptyLine,
  FieldDivider,
  handleKeyboardActivation,
  Input,
  Label,
  OverflowText,
  type PanelResizerKey,
} from '@sim/emcn'
import { ChevronDown, Key, X } from '@sim/emcn/icons'
import { evaluateSubBlockCondition } from '@sim/workflow-code/catalog/canonical-index'
import { ReactFlowProvider } from '@xyflow/react'
import { EmptyState } from '@/components/empty-state/empty-state'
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
import {
  ConnectionsSection,
  SubBlock,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components'
import {
  getSubflowConfigLabel,
  getSubflowTypeOptions,
  PARALLEL_BATCH_SIZE_HINT,
  SUBFLOW_ITERATIONS_HINT,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/subflow-editor/subflow-fields'
import { useConnectionsResize } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/hooks'
import { ChildWorkflowPreview } from '@/app/workspace/[workspaceId]/w/components/preview/components/child-workflow-preview'
import { PreviewContextMenu } from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-context-menu'
import { PreviewScope } from '@/app/workspace/[workspaceId]/w/components/preview/preview-scope'
import { getBlock } from '@/blocks'
import { BlockTile } from '@/blocks/block-tile'
import type { BlockConfig, SubBlockConfig } from '@/blocks/types'
import { normalizeName } from '@/executor/constants'
import { useContextMenu } from '@/hooks/use-context-menu'
import { EDITOR_CONNECTIONS_HEIGHT, isConnectionsCollapsed } from '@/stores/constants'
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

interface ResolvedVariablesSectionProps {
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
  onResizePointerDown: (e: React.PointerEvent<HTMLElement>) => void
  /** Handler for an arrow or Home/End key on the focused resize handle */
  onResizeStep: (key: PanelResizerKey) => void
  /** Handler for toggling collapsed state */
  onToggleCollapsed: () => void
}

/**
 * The Connections section of the preview: the resolved variable references the block reads.
 */
function ResolvedVariablesSection({
  workflowVars,
  envVars,
  onContextMenu,
  height,
  isResizing,
  isAtMinHeight,
  onResizePointerDown,
  onResizeStep,
  onToggleCollapsed,
}: ResolvedVariablesSectionProps) {
  const [expandedVariables, setExpandedVariables] = useState(true)
  const [expandedEnvVars, setExpandedEnvVars] = useState(true)

  if (workflowVars.length === 0 && envVars.length === 0) return null

  const handleValueContextMenu = (e: React.MouseEvent, value: string) => {
    if (value && value !== '—' && value !== '[REDACTED]' && onContextMenu) {
      onContextMenu(e, value)
    }
  }

  return (
    <ConnectionsSection
      height={height}
      isResizing={isResizing}
      isAtMinHeight={isAtMinHeight}
      onResizePointerDown={onResizePointerDown}
      onResizeStep={onResizeStep}
      onToggleCollapsed={onToggleCollapsed}
    >
      <div className='space-y-0.5'>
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
    </ConnectionsSection>
  )
}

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

  const currentType = isLoop
    ? loop?.loopType || block.data?.loopType || 'for'
    : parallel?.parallelType || block.data?.parallelType || 'count'

  const isCountMode = currentType === 'for' || currentType === 'count'
  const isConditionMode = currentType === 'while' || currentType === 'doWhile'

  const iterations = isLoop
    ? (loop?.iterations ?? block.data?.count ?? 5)
    : (parallel?.count ?? block.data?.count ?? 1)
  const batchSize = parallel?.batchSize ?? block.data?.batchSize ?? 20

  const getEditorValue = (): string => {
    if (isConditionMode && isLoop) {
      if (currentType === 'while') {
        return loop?.whileCondition || block.data?.whileCondition || ''
      }
      return loop?.doWhileCondition || block.data?.doWhileCondition || ''
    }

    if (isLoop) {
      const items = loop?.forEachItems ?? block.data?.collection
      return typeof items === 'string' ? items : JSON.stringify(items) || ''
    }

    const distribution = parallel?.distribution ?? block.data?.collection
    return typeof distribution === 'string' ? distribution : JSON.stringify(distribution) || ''
  }

  const editorValue = getEditorValue()

  return (
    <div className='flex-1 overflow-x-hidden overflow-y-auto pt-2 pb-2'>
      <div>
        <Label className='mb-2 block pl-0.5'>{isLoop ? 'Loop type' : 'Parallel type'}</Label>
        <Combobox
          options={getSubflowTypeOptions(block.type)}
          value={currentType}
          onChange={() => {}}
          disabled
          placeholder='Select type'
        />
      </div>

      <FieldDivider className='pb-2.5' />

      <div>
        <Label className='mb-2 block pl-0.5'>
          {getSubflowConfigLabel(block.type, currentType)}
        </Label>

        {isCountMode ? (
          <>
            <Input
              type='text'
              value={iterations.toString()}
              onChange={() => {}}
              disabled
              className='mb-1'
            />
            <div className='text-caption text-[var(--text-muted)]'>{SUBFLOW_ITERATIONS_HINT}</div>
          </>
        ) : (
          <div className='relative'>
            <Code.Container>
              <Code.Content>
                <Code.Placeholder gutterWidth={0} show={editorValue.length === 0}>
                  {isConditionMode ? '<counter.value> < 10' : "['item1', 'item2', 'item3']"}
                </Code.Placeholder>
                <div className='pointer-events-none min-h-6 px-3 py-2 font-mono text-control break-all whitespace-pre-wrap text-[var(--text-muted)]'>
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

      {!isLoop && (
        <div className='mt-4'>
          <Label className='mb-2 block pl-0.5'>Parallel batch size</Label>
          <Input
            type='text'
            value={batchSize.toString()}
            onChange={() => {}}
            disabled
            className='mb-1'
          />
          <div className='text-caption text-[var(--text-muted)]'>{PARALLEL_BATCH_SIZE_HINT}</div>
        </div>
      )}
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

const { MIN: MIN_CONNECTIONS_HEIGHT } = EDITOR_CONNECTIONS_HEIGHT
/** The preview opens its Connections section a little shorter than the live editor's. */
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

  const [connectionsHeight, setConnectionsHeight] = useState(DEFAULT_CONNECTIONS_HEIGHT)
  const {
    handlePointerDown: handleConnectionsResizePointerDown,
    handleStep: handleConnectionsResizeStep,
    isResizing,
  } = useConnectionsResize(connectionsHeight, setConnectionsHeight)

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

  const toggleConnectionsCollapsed = useCallback(() => {
    setConnectionsHeight((prev) =>
      isConnectionsCollapsed(prev) ? DEFAULT_CONNECTIONS_HEIGHT : MIN_CONNECTIONS_HEIGHT
    )
  }, [])

  const isConnectionsAtMinHeight = isConnectionsCollapsed(connectionsHeight)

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
        <EmptyState inset='panel' title='Block not found' />
      </div>
    )
  }

  const canonicalModeOverrides = block.data?.canonicalModes
  const effectiveAdvanced =
    (block.advancedMode ?? false) ||
    hasAdvancedValues(blockConfig.subBlocks, rawValues, canonicalIndex)

  const visibleSubBlocks = blockConfig.subBlocks.filter((subBlock) => {
    if (subBlock.hidden || subBlock.hideFromPreview) return false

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
        <div className='flex flex-1 flex-col overflow-hidden'>
          <div className='flex-1 overflow-x-hidden overflow-y-auto'>
            {isWorkflowBlock && childWorkflowId && (
              <div className='px-2 pt-3'>
                <ChildWorkflowPreview workspaceId={workspaceId} workflowId={childWorkflowId} />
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
                            visibleSubBlocks[index + 1]?.hideDividerBefore ? 'pt-2 pb-0' : undefined
                          }
                        />
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyLine className='pl-0.5'>This block has no settings</EmptyLine>
              )}
            </div>
          </div>
        </div>

        {/* Connections Section - Only show when there are connections */}
        {(resolvedWorkflowVars.length > 0 || resolvedEnvVars.length > 0) && (
          <ResolvedVariablesSection
            workflowVars={resolvedWorkflowVars}
            envVars={resolvedEnvVars}
            onContextMenu={openContextMenu}
            height={connectionsHeight}
            isResizing={isResizing}
            isAtMinHeight={isConnectionsAtMinHeight}
            onResizePointerDown={handleConnectionsResizePointerDown}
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
