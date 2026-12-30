'use client'

import { Chip, FieldDivider, Label, Spinner } from '@sim/emcn'
import { ArrowUpRight } from '@sim/emcn/icons'
import { QueryLoadError } from '@/components/resource-states/query-load-error'
import { isApiClientError } from '@/lib/api/client/errors'
import { DELETED_WORKFLOW_LABEL } from '@/lib/workflows/labels'
import { PreviewWorkflow } from '@/app/workspace/[workspaceId]/w/components/preview/components/preview-workflow'
import { useWorkflowState } from '@/hooks/queries/workflows'

interface ChildWorkflowPreviewProps {
  workspaceId: string
  /** The workflow a Workflow block runs. */
  workflowId: string
  /** Whether the thumbnail carries an Open in new tab button. Defaults to true. */
  showOpen?: boolean
}

/**
 * The "Workflow preview" field shown above a workflow's settings (a Workflow block, a table's
 * workflow column): a thumbnail of the workflow with a button that opens it in a new tab.
 */
export function ChildWorkflowPreview({
  workspaceId,
  workflowId,
  showOpen = true,
}: ChildWorkflowPreviewProps) {
  const workflowStateQuery = useWorkflowState(workflowId)
  const { data: workflowState, isLoading, error } = workflowStateQuery
  const isDeleted = isApiClientError(error) && error.status === 404

  return (
    <>
      <div className='subblock-content flex flex-col gap-2'>
        <Label className='pl-0.5'>Workflow preview</Label>
        <div className='relative h-40 overflow-hidden rounded-sm border border-[var(--border)]'>
          {isLoading ? (
            <div className='flex h-full items-center justify-center bg-[var(--surface-3)]'>
              <Spinner />
            </div>
          ) : workflowState ? (
            <>
              <div className='size-full [&_*]:cursor-grab! [&_*:active]:cursor-grabbing! [&_.react-flow__handle]:hidden!'>
                <PreviewWorkflow
                  workflowState={workflowState}
                  height={160}
                  width='100%'
                  defaultZoom={0.6}
                  fitPadding={0.15}
                  cursorStyle='grab'
                  lightweight
                />
              </div>
              {showOpen && (
                <Chip
                  aria-label='Open in new tab'
                  type='button'
                  variant='border-shadow'
                  size='sm'
                  iconOnly
                  onClick={() =>
                    window.open(
                      `/workspace/${workspaceId}/w/${workflowId}`,
                      '_blank',
                      'noopener,noreferrer'
                    )
                  }
                  className='absolute right-1.5 bottom-1.5 z-10'
                  leftIcon={ArrowUpRight}
                />
              )}
            </>
          ) : isDeleted ? (
            <div className='flex h-full items-center justify-center bg-[var(--surface-3)]'>
              <span className='text-control text-[var(--text-muted)]'>
                {DELETED_WORKFLOW_LABEL}
              </span>
            </div>
          ) : (
            <div className='flex h-full items-center justify-center bg-[var(--surface-3)] p-2'>
              <QueryLoadError inline query={workflowStateQuery} fallback="Couldn't load preview" />
            </div>
          )}
        </div>
      </div>
      <FieldDivider subblockMarker />
    </>
  )
}
