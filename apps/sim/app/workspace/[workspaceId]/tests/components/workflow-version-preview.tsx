'use client'

import { useId } from 'react'
import { ChipModal, ChipModalBody, ChipModalHeader } from '@sim/emcn'
import { QueryLoadError } from '@/components/resource-states'
import { readableData } from '@/lib/api/client/errors'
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
  const workflowState = readableData(versionQuery)
  return (
    <ChipModal
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      srTitle='Workflow preview'
      aria-describedby={descriptionId}
      size='full'
    >
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody fullBleed>
        <p id={descriptionId} className='sr-only'>
          The workflow version this test ran against.
        </p>
        {versionQuery.error && (
          <div className='p-6'>
            <QueryLoadError query={versionQuery} fallback="Couldn't load this version" />
          </div>
        )}
        {workflowState && <Preview workflowState={workflowState} />}
      </ChipModalBody>
    </ChipModal>
  )
}
