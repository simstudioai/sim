'use client'

import { useRef, useState } from 'react'
import { PanelResizer, stepPanelSize } from '@sim/emcn'
import { PreviewEditor } from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-editor'
import {
  getLeftmostBlockId,
  PreviewWorkflow,
} from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-workflow'
import { useDragResize } from '@/hooks/use-drag-resize'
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
  const panelRef = useRef<HTMLDivElement>(null)

  /** The handle sits on the panel's left edge, so the panel grows as it moves left. */
  const { handlePointerDown } = useDragResize({
    cursor: 'ew-resize',
    cssVar: '--preview-panel-width',
    getTarget: () => panelRef.current,
    compute: (ev) => {
      const panel = panelRef.current
      if (!panel) return null
      const width = panel.getBoundingClientRect().right - ev.clientX
      return Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, width))
    },
    commit: setPanelWidth,
  })

  const [pinnedBlockId, setPinnedBlockId] = useState<string | null>(() =>
    getLeftmostBlockId(workflowState)
  )

  function clearPinnedBlock() {
    setPinnedBlockId(null)
  }

  return (
    <div className='relative flex size-full overflow-hidden'>
      <div className='h-full flex-1'>
        <PreviewWorkflow
          workflowState={workflowState}
          onNodeClick={(blockId) => setPinnedBlockId(blockId)}
          onPaneClick={clearPinnedBlock}
          cursorStyle='pointer'
          selectedBlockId={pinnedBlockId}
        />
      </div>

      {pinnedBlockId && workflowState.blocks[pinnedBlockId] && (
        <div
          ref={panelRef}
          style={{ width: `var(--preview-panel-width, ${panelWidth}px)` }}
          className='relative h-full shrink-0'
        >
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
            onPointerDown={handlePointerDown}
            className='absolute top-0 bottom-0 left-0 z-10 w-1 transition-colors hover-hover:bg-[var(--border)]'
          />
          <PreviewEditor
            block={workflowState.blocks[pinnedBlockId]}
            workflowVariables={workflowState.variables}
            loops={workflowState.loops}
            parallels={workflowState.parallels}
            onClose={clearPinnedBlock}
          />
        </div>
      )}
    </div>
  )
}
