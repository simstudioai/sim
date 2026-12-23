'use client'

import { useId } from 'react'
import { ChipModal, ChipModalBody, ChipModalHeader } from '@sim/emcn'
import { ResourceLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { Preview } from '@/app/workspace/[workspaceId]/w/components/preview'
import { useDeploymentVersionState } from '@/hooks/queries/workflows'

interface WorkflowVersionPreviewProps {
  workflowId: string
  version: number
  title: string
  onClose: () => void
}

/** A deployed workflow version on a read-only canvas, as the deploy modal shows it. */
export function WorkflowVersionPreview({
  workflowId,
  version,
  title,
  onClose,
}: WorkflowVersionPreviewProps) {
  const descriptionId = useId()
  const versionQuery = useDeploymentVersionState(workflowId, version)
  const { error } = versionQuery
  const workflowState = isBlockingQueryError(versionQuery) ? undefined : versionQuery.data
  return (
    <ChipModal
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      srTitle='Workflow preview'
      aria-describedby={descriptionId}
      size='full'
      className='h-[90vh] [&>div]:h-full'
    >
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody fullBleed>
        <p id={descriptionId} className='sr-only'>
          The workflow version this test ran against.
        </p>
        {error && (
          <div className='p-6'>
            <ResourceLoadError
              message={getUserFacingErrorMessage(error, "Couldn't load this version")}
              isRetrying={versionQuery.isFetching}
              onRetry={() => void versionQuery.refetch()}
            />
          </div>
        )}
        {workflowState && <Preview workflowState={workflowState} autoSelectLeftmost />}
      </ChipModalBody>
    </ChipModal>
  )
}
