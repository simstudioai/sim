'use client'

import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { PanelResizer, stepPanelSize } from '@sim/emcn'
import { PreviewEditor } from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-editor'
import {
  getLeftmostBlockId,
  PreviewWorkflow,
} from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-workflow'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

interface PreviewProps {
  /** The workflow state to display */
  workflowState: WorkflowState
}

const MIN_PANEL_WIDTH = 280
const MAX_PANEL_WIDTH = 600
const DEFAULT_PANEL_WIDTH = 320

/**
 * A read-only workflow canvas with a resizable detail panel for the selected block, opened on the
 * leftmost block.
 */
export function Preview({ workflowState }: PreviewProps) {
  const [panelWidth, setPanelWidth] = useState(DEFAULT_PANEL_WIDTH)
  const resizeTeardownRef = useRef<(() => void) | null>(null)

  function handleResizePointerDown(e: React.PointerEvent<HTMLElement>) {
    if (e.button !== 0 || resizeTeardownRef.current) return
    const handle = e.currentTarget
    const { pointerId, clientX: startX } = e
    const startWidth = panelWidth

    const onPointerMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      setPanelWidth(
        Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, startWidth + startX - ev.clientX))
      )
    }
    const endDrag = () => {
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId)
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerup', onPointerEnd)
      document.removeEventListener('pointercancel', onPointerEnd)
      window.removeEventListener('blur', endDrag)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      resizeTeardownRef.current = null
    }
    function onPointerEnd(ev: PointerEvent) {
      if (ev.pointerId === pointerId) endDrag()
    }

    handle.setPointerCapture?.(pointerId)
    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerup', onPointerEnd)
    document.addEventListener('pointercancel', onPointerEnd)
    window.addEventListener('blur', endDrag)
    document.body.style.cursor = 'ew-resize'
    document.body.style.userSelect = 'none'
    resizeTeardownRef.current = endDrag
  }

  useEffect(() => () => resizeTeardownRef.current?.(), [])

  const [pinnedBlockId, setPinnedBlockId] = useState<string | null>(() =>
    getLeftmostBlockId(workflowState)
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
    <div className='relative flex size-full overflow-hidden'>
      <div role='presentation' className='h-full flex-1'>
        <PreviewWorkflow
          workflowState={workflowState}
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
            onPointerDown={handleResizePointerDown}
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
  )
}
