'use client'

import { type ReactNode, useId } from 'react'
import { ChipModal, ChipModalBody, ChipModalHeader } from '@sim/emcn'
import { type LoadErrorQuery, QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui/loading-status'
import { WorkflowDiffView } from '@/app/workspace/[workspaceId]/w/components/workflow-diff/workflow-diff-view'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

interface WorkflowComparisonModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  header: ReactNode
  baseState: WorkflowState | null
  targetState: WorkflowState | null
  isLoading: boolean
  /** The snapshot read that failed, if any. */
  failedRead?: LoadErrorQuery
  comparisonKey: string
  baseLabel?: string
  targetLabel?: string
}

/**
 * Renders caller-loaded snapshots once both are ready, with errors taking precedence.
 * Changing comparisonKey resets selection in the shared diff view.
 */
export function WorkflowComparisonModal({
  open,
  onOpenChange,
  header,
  baseState,
  targetState,
  isLoading,
  failedRead,
  comparisonKey,
  baseLabel,
  targetLabel,
}: WorkflowComparisonModalProps) {
  const descriptionId = useId()
  return (
    <ChipModal
      open={open}
      onOpenChange={onOpenChange}
      srTitle='Compare versions'
      aria-describedby={descriptionId}
      size='full'
    >
      <ChipModalHeader onClose={() => onOpenChange(false)}>{header}</ChipModalHeader>
      <ChipModalBody fullBleed>
        <p id={descriptionId} className='sr-only'>
          Blocks, fields and connections that differ between the two selected versions.
        </p>
        {failedRead ? (
          <div className='px-4 py-3'>
            <QueryLoadError query={failedRead} fallback="Couldn't load versions" />
          </div>
        ) : isLoading || !baseState || !targetState ? (
          <div className='flex h-full'>
            <LoadingStatus>Loading comparison…</LoadingStatus>
          </div>
        ) : (
          <WorkflowDiffView
            key={comparisonKey}
            baseState={baseState}
            targetState={targetState}
            baseLabel={baseLabel}
            targetLabel={targetLabel}
          />
        )}
      </ChipModalBody>
    </ChipModal>
  )
}
