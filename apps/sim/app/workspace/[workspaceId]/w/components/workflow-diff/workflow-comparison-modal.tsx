'use client'

import { type ReactNode, useId } from 'react'
import { ChipModal, ChipModalBody, ChipModalHeader } from '@sim/emcn'
import {
  WorkflowDiffLoading,
  WorkflowDiffView,
} from '@/app/workspace/[workspaceId]/w/components/workflow-diff/workflow-diff-view'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

interface WorkflowComparisonModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  header: ReactNode
  baseState: WorkflowState | null
  targetState: WorkflowState | null
  isLoading: boolean
  error?: Error | null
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
  error,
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
      className='h-[84vh] [&>div]:h-full'
    >
      <ChipModalHeader onClose={() => onOpenChange(false)}>{header}</ChipModalHeader>
      <ChipModalBody fullBleed>
        <p id={descriptionId} className='sr-only'>
          Blocks, fields and connections that differ between the two selected versions.
        </p>
        {error ? (
          <p role='alert' className='px-4 py-3 text-sm text-[var(--text-error)]'>
            {error.message || 'Failed to load versions'}
          </p>
        ) : isLoading || !baseState || !targetState ? (
          <WorkflowDiffLoading />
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
