'use client'

import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { PanelResizer, stepPanelSize } from '@sim/emcn'
import { PreviewEditor } from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-editor'
import {
  getLeftmostBlockId,
  PreviewWorkflow,
} from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-workflow'
import { PreviewScope } from '@/app/workspace/[workspaceId]/w/components/preview/preview-scope'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

interface PreviewProps {
  /** The workflow state to display */
  workflowState: WorkflowState
  /** Whether to auto-select the leftmost block on mount */
  autoSelectLeftmost?: boolean
}

const MIN_PANEL_WIDTH = 280
const MAX_PANEL_WIDTH = 600
const DEFAULT_PANEL_WIDTH = 320

/** A read-only workflow canvas with a resizable detail panel for the selected block. */
export function Preview({ workflowState, autoSelectLeftmost = true }: PreviewProps) {
  const [panelWidth, setPanelWidth] = useState(DEFAULT_PANEL_WIDTH)
  const panelWidthRef = useRef(DEFAULT_PANEL_WIDTH)
  panelWidthRef.current = panelWidth
  const isResizingRef = useRef(false)
  const startXRef = useRef(0)
  const startWidthRef = useRef(0)

  function handleResizeMouseDown(e: React.MouseEvent) {
    isResizingRef.current = true
    startXRef.current = e.clientX
    startWidthRef.current = panelWidthRef.current
    document.body.style.cursor = 'ew-resize'
    document.body.style.userSelect = 'none'
  }

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizingRef.current) return
      const delta = startXRef.current - e.clientX
      setPanelWidth(
        Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, startWidthRef.current + delta))
      )
    }
    const handleMouseUp = () => {
      if (!isResizingRef.current) return
      isResizingRef.current = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
    return () => {
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }, [])

  const [pinnedBlockId, setPinnedBlockId] = useState<string | null>(() =>
    autoSelectLeftmost ? getLeftmostBlockId(workflowState) : null
  )

  function handleNodeClick(blockId: string) {
    setPinnedBlockId(blockId)
  }

  function handlePaneClick() {
    setPinnedBlockId(null)
  }

  function handleEditorClose() {
    setPinnedBlockId(null)
  }

  return (
    <PreviewScope>
      <div className='relative flex h-full w-full overflow-hidden'>
        <div role='presentation' className='h-full flex-1'>
          <PreviewWorkflow
            workflowState={workflowState}
            isPannable={true}
            defaultPosition={{ x: 0, y: 0 }}
            defaultZoom={0.8}
            onNodeClick={handleNodeClick}
            onPaneClick={handlePaneClick}
            cursorStyle='pointer'
            selectedBlockId={pinnedBlockId}
          />
        </div>

        {pinnedBlockId && workflowState.blocks[pinnedBlockId] && (
          <div style={{ width: panelWidth }} className='relative h-full shrink-0'>
            <PanelResizer
              aria-label='Resize block details'
              value={panelWidth}
              aria-valuemin={MIN_PANEL_WIDTH}
              aria-valuemax={MAX_PANEL_WIDTH}
              onStep={(key) =>
                setPanelWidth((width) =>
                  stepPanelSize(key, width, {
                    min: MIN_PANEL_WIDTH,
                    max: MAX_PANEL_WIDTH,
                    grows: 'left',
                  })
                )
              }
              onMouseDown={handleResizeMouseDown}
              className='absolute top-0 bottom-0 left-0 z-10 w-1 transition-colors hover-hover:bg-[var(--border)]'
            />
            <PreviewEditor
              block={workflowState.blocks[pinnedBlockId]}
              workflowVariables={workflowState.variables}
              loops={workflowState.loops}
              parallels={workflowState.parallels}
              onClose={handleEditorClose}
            />
          </div>
        )}
      </div>
    </PreviewScope>
  )
}
