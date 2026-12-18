'use client'

import { Button } from '@sim/emcn/button'
import { FailureNotice } from '@sim/emcn/status'
import { workspacePath } from '@/lib/navigation/paths'
import { WorkflowPreview } from '@/app/(product)/_components/workspace/workflows/canvas/workflow-preview/workflow-preview'
import { useWorkflowState } from '@/app/(product)/_lib/data/workflow-editor'
import styles from '@/app/(product)/workspace/[workspaceId]/workflows/_components/editor/workflow-block-preview/workflow-block-preview.module.css'

/** The legacy editor's preview frame: 160px tall, zoomed out to fit the child's blocks. */
const PREVIEW_HEIGHT = 160

interface WorkflowBlockPreviewProps {
  workspaceId: string
  workflowId: string
}

/**
 * The child workflow a Workflow block runs, as a pannable read-only canvas, with a way to open it
 * in a new tab. The frame stays empty while the child loads.
 */
export function WorkflowBlockPreview({ workspaceId, workflowId }: WorkflowBlockPreviewProps) {
  const child = useWorkflowState(workflowId)
  if (child.isError)
    return (
      <FailureNotice
        message='Failed to load preview'
        retrying={child.isFetching}
        onRetry={() => void child.refetch()}
      />
    )
  return (
    <div className={styles.preview}>
      <span className={styles.label} data-type='T059'>
        Workflow preview
      </span>
      <div className={styles.frame}>
        {child.data && (
          <>
            <div className={styles.canvas}>
              <WorkflowPreview
                workflowState={child.data}
                workspaceId={workspaceId}
                height={PREVIEW_HEIGHT}
                width='100%'
                isPannable
                defaultZoom={0.6}
                fitPadding={0.15}
                cursorStyle='grab'
                lightweight
              />
            </div>
            <span className={styles.open}>
              <Button
                label='Open workflow'
                iconLeft='I030'
                size='sm'
                variant='outline'
                onClick={() =>
                  window.open(
                    `${workspacePath(workspaceId, 'workflows')}/${workflowId}`,
                    '_blank',
                    'noopener,noreferrer'
                  )
                }
              />
            </span>
          </>
        )}
      </div>
    </div>
  )
}
