'use client'

import {
  cn,
  Code as CodeEditor,
  Combobox,
  FieldDivider,
  focusRingClass,
  getCodeEditorProps,
  Input,
  Label,
  PanelResizer,
  type PanelResizerKey,
} from '@sim/emcn'
import { ChevronUp } from '@sim/emcn/icons'
import SimpleCodeEditor from 'react-simple-code-editor'
import { WORKFLOW_SEARCH_SUBFLOW_FIELD_IDS } from '@/lib/workflows/search-replace/subflow-fields'
import {
  formatDisplayText,
  getValidWorkflowSearchRange,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/formatted-text'
import { TagDropdown } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/tag-dropdown/tag-dropdown'
import { getActiveWorkflowSearchHighlight } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/workflow-search-highlight'
import { EDITOR_SECTION_HEADER_CLASS } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/utils'
import { useActiveSearchTarget } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/providers/active-search-target-provider'
import { escapeHtml } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/utils'
import { EDITOR_CONNECTIONS_HEIGHT } from '@/stores/constants'
import type { BlockState } from '@/stores/workflows/workflow/types'
import type { ConnectedBlock } from '../../hooks/use-block-connections'
import { useSubflowEditor } from '../../hooks/use-subflow-editor'
import { ConnectionBlocks } from '../connection-blocks'
import { WORKFLOW_SEARCH_HIGHLIGHT_CLASS } from '../constants'

const WORKFLOW_SEARCH_MATCH_PLACEHOLDER = '__WORKFLOW_SEARCH_MATCH__'

interface SubflowEditorProps {
  currentBlock: BlockState
  currentBlockId: string
  subBlocksRef: React.RefObject<HTMLDivElement | null>
  connectionsHeight: number
  isResizing: boolean
  hasIncomingConnections: boolean
  incomingConnections: ConnectedBlock[]
  handleConnectionsResizeMouseDown: (e: React.MouseEvent) => void
  handleConnectionsResizeStep: (key: PanelResizerKey) => void
  toggleConnectionsCollapsed: () => void
  userCanEdit: boolean
  isConnectionsAtMinHeight: boolean
}

/**
 * SubflowEditor component for editing loop and parallel blocks
 *
 * @param props - Component props
 * @returns Rendered subflow editor
 */
export function SubflowEditor({
  currentBlock,
  currentBlockId,
  subBlocksRef,
  connectionsHeight,
  isResizing,
  hasIncomingConnections,
  incomingConnections,
  handleConnectionsResizeMouseDown,
  handleConnectionsResizeStep,
  toggleConnectionsCollapsed,
  userCanEdit,
  isConnectionsAtMinHeight,
}: SubflowEditorProps) {
  const activeSearchTarget = useActiveSearchTarget()
  const {
    subflowConfig,
    currentType,
    isCountMode,
    isConditionMode,
    inputValue,
    batchSizeValue,
    editorValue,
    typeOptions,
    showTagDropdown,
    cursorPosition,
    editorContainerRef,
    handleSubflowTypeChange,
    handleSubflowIterationsChange,
    handleSubflowIterationsBlur,
    handleParallelBatchSizeChange,
    handleParallelBatchSizeBlur,
    handleSubflowEditorChange,
    handleSubflowTagSelect,
    highlightWithReferences,
    setShowTagDropdown,
  } = useSubflowEditor(currentBlock, currentBlockId)

  if (!subflowConfig) return null

  const configSearchFieldId = isCountMode
    ? WORKFLOW_SEARCH_SUBFLOW_FIELD_IDS.iterations
    : isConditionMode
      ? WORKFLOW_SEARCH_SUBFLOW_FIELD_IDS.condition
      : WORKFLOW_SEARCH_SUBFLOW_FIELD_IDS.items
  const configSearchHighlight = getActiveWorkflowSearchHighlight({
    activeSearchTarget,
    subBlockId: configSearchFieldId,
    valuePath: [],
    targetKind: 'subflow',
  })
  const batchSizeSearchHighlight = getActiveWorkflowSearchHighlight({
    activeSearchTarget,
    subBlockId: WORKFLOW_SEARCH_SUBFLOW_FIELD_IDS.batchSize,
    valuePath: [],
    targetKind: 'subflow',
  })
  const highlightEditorValue = (value: string) => {
    const workflowSearchRange = getValidWorkflowSearchRange(value, configSearchHighlight)
    if (!workflowSearchRange) return highlightWithReferences(value)
    const highlightedValue = highlightWithReferences(
      `${value.slice(0, workflowSearchRange.start)}${WORKFLOW_SEARCH_MATCH_PLACEHOLDER}${value.slice(workflowSearchRange.end)}`
    )
    return highlightedValue.replace(
      WORKFLOW_SEARCH_MATCH_PLACEHOLDER,
      () =>
        `<mark class="${WORKFLOW_SEARCH_HIGHLIGHT_CLASS}">${escapeHtml(value.slice(workflowSearchRange.start, workflowSearchRange.end))}</mark>`
    )
  }

  return (
    <div className='flex flex-1 flex-col overflow-hidden'>
      <div ref={subBlocksRef} className='subblocks-section flex flex-1 flex-col overflow-hidden'>
        <div className='flex-1 overflow-x-hidden overflow-y-auto px-2 pt-3 pb-2'>
          <div
            data-workflow-search-subblock-id={WORKFLOW_SEARCH_SUBFLOW_FIELD_IDS.type}
            data-workflow-search-canonical-id={WORKFLOW_SEARCH_SUBFLOW_FIELD_IDS.type}
            className='rounded-md'
          >
            <Label className='mb-2 block pl-0.5'>
              {currentBlock.type === 'loop' ? 'Loop type' : 'Parallel type'}
            </Label>
            <Combobox
              options={typeOptions}
              value={currentType || ''}
              onChange={handleSubflowTypeChange}
              disabled={!userCanEdit}
              placeholder='Select type'
            />
          </div>

          <FieldDivider className='pb-2.5' />

          <div
            data-workflow-search-subblock-id={configSearchFieldId}
            data-workflow-search-canonical-id={configSearchFieldId}
            className='rounded-md'
          >
            <Label className='mb-2 block pl-0.5'>
              {isCountMode
                ? `${currentBlock.type === 'loop' ? 'Loop' : 'Parallel'} iterations`
                : isConditionMode
                  ? 'While condition'
                  : `${currentBlock.type === 'loop' ? 'Collection' : 'Parallel'} items`}
            </Label>

            {isCountMode ? (
              <div className='relative'>
                <Input
                  type='text'
                  value={inputValue}
                  onChange={handleSubflowIterationsChange}
                  onBlur={handleSubflowIterationsBlur}
                  disabled={!userCanEdit}
                  className='mb-1 [letter-spacing:inherit] text-transparent caret-[var(--text-primary)]'
                />
                <div className='pointer-events-none absolute inset-x-0 top-0 flex h-8 items-center overflow-hidden px-2 font-sans text-sm'>
                  {formatDisplayText(inputValue, {
                    workflowSearchHighlight: configSearchHighlight,
                  })}
                </div>
                <div className='text-caption text-[var(--text-muted)]'>
                  Whole number greater than 0
                </div>
              </div>
            ) : (
              <div ref={editorContainerRef} className='relative'>
                <CodeEditor.Container>
                  <CodeEditor.Content>
                    <CodeEditor.Placeholder gutterWidth={0} show={editorValue.length === 0}>
                      {isConditionMode ? '<counter.value> < 10' : "['item1', 'item2', 'item3']"}
                    </CodeEditor.Placeholder>

                    <SimpleCodeEditor
                      value={editorValue}
                      onValueChange={handleSubflowEditorChange}
                      highlight={highlightEditorValue}
                      {...getCodeEditorProps({
                        isPreview: false,
                        disabled: !userCanEdit,
                      })}
                    />

                    {showTagDropdown && (
                      <TagDropdown
                        visible={showTagDropdown}
                        onSelect={handleSubflowTagSelect}
                        blockId={currentBlockId}
                        activeSourceBlockId={null}
                        inputValue={editorValue}
                        cursorPosition={cursorPosition}
                        onClose={() => setShowTagDropdown(false)}
                        inputRef={{
                          current: editorContainerRef.current?.querySelector(
                            'textarea'
                          ) as HTMLTextAreaElement,
                        }}
                      />
                    )}
                  </CodeEditor.Content>
                </CodeEditor.Container>
              </div>
            )}
          </div>

          {currentBlock.type === 'parallel' && (
            <div
              data-workflow-search-subblock-id={WORKFLOW_SEARCH_SUBFLOW_FIELD_IDS.batchSize}
              data-workflow-search-canonical-id={WORKFLOW_SEARCH_SUBFLOW_FIELD_IDS.batchSize}
              className='mt-4 rounded-md'
            >
              <Label className='mb-2 block pl-0.5'>Parallel batch size</Label>
              <div className='relative'>
                <Input
                  type='text'
                  value={batchSizeValue}
                  onChange={handleParallelBatchSizeChange}
                  onBlur={handleParallelBatchSizeBlur}
                  disabled={!userCanEdit}
                  className='mb-1 [letter-spacing:inherit] text-transparent caret-[var(--text-primary)]'
                />
                <div className='pointer-events-none absolute inset-x-0 top-0 flex h-8 items-center overflow-hidden px-2 font-sans text-sm'>
                  {formatDisplayText(batchSizeValue, {
                    workflowSearchHighlight: batchSizeSearchHighlight,
                  })}
                </div>
                <div className='text-caption text-[var(--text-muted)]'>
                  Run 1 to 20 parallel branches at a time
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {hasIncomingConnections && (
        <div
          className={cn(
            'connections-section flex shrink-0 flex-col overflow-hidden border-t border-[var(--border)]',
            !isResizing && 'transition-[height] duration-100 ease-out'
          )}
          style={{ height: `${connectionsHeight}px` }}
        >
          <div className='relative'>
            <PanelResizer
              orientation='horizontal'
              aria-label='Resize connections'
              value={connectionsHeight}
              aria-valuemin={EDITOR_CONNECTIONS_HEIGHT.MIN}
              aria-valuemax={EDITOR_CONNECTIONS_HEIGHT.MAX}
              onStep={handleConnectionsResizeStep}
              onMouseDown={handleConnectionsResizeMouseDown}
              className='absolute -top-1 right-0 left-0 z-30 h-2'
            />
          </div>

          <div
            className={cn(EDITOR_SECTION_HEADER_CLASS, focusRingClass)}
            onClick={toggleConnectionsCollapsed}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                toggleConnectionsCollapsed()
              }
            }}
            role='button'
            tabIndex={0}
            aria-label={isConnectionsAtMinHeight ? 'Expand connections' : 'Collapse connections'}
          >
            <ChevronUp
              className={cn(
                'size-3.5 transition-transform',
                !isConnectionsAtMinHeight && 'rotate-180'
              )}
            />
            <div className='text-control text-[var(--text-primary)]'>Connections</div>
          </div>

          <div className='flex-1 overflow-x-hidden overflow-y-auto px-1.5 pb-2'>
            <ConnectionBlocks connections={incomingConnections} />
          </div>
        </div>
      )}
    </div>
  )
}
