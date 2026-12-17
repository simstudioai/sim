'use client'

import { Badge, ChipModal, ChipModalBody, ChipModalHeader } from '@sim/emcn'
import { LinkTable } from '@/app/o/[organizationId]/settings/components/glean-import/link-table'
import { LoadFailed } from '@/app/o/[organizationId]/settings/components/glean-import/notice'
import {
  byOutcome,
  describeImported,
  describeLinkReason,
  OUTCOMES,
} from '@/app/o/[organizationId]/settings/components/glean-import/organization-copy'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { useGleanOrganizationResults } from '@/hooks/queries/glean-import'

interface LinkResultsModalProps {
  organizationId: string
  runId: string
  onClose: () => void
}

/** What became of each link one import was for. */
export function LinkResultsModal({ organizationId, runId, onClose }: LinkResultsModalProps) {
  const results = useGleanOrganizationResults(organizationId, runId)
  return (
    <ChipModal
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      srTitle='What happened to each link'
      size='lg'
    >
      <ChipModalHeader onClose={onClose}>What happened to each link</ChipModalHeader>
      <ChipModalBody>
        <div className='flex flex-col gap-3 px-2'>
          {results.data ? (
            <LinkTable
              endLabel='Result'
              rows={[...results.data]
                .sort(byOutcome)
                .map(({ id, name, url, outcome, detail, notes, owner }) => ({
                  id,
                  name,
                  url,
                  note:
                    describeLinkReason(outcome, detail) ??
                    describeImported(owner?.name ?? null, notes),
                  ownerName: owner?.name ?? '',
                  end: (
                    <Badge variant={OUTCOMES[outcome].variant} size='sm'>
                      {OUTCOMES[outcome].label}
                    </Badge>
                  ),
                  isTicked: null,
                }))}
            />
          ) : results.data === null ? (
            <p className='text-pretty py-4 text-[var(--text-body)] text-sm'>
              Another admin started adding links since. Close this, and look at the results when
              that finishes.
            </p>
          ) : results.isError ? (
            <LoadFailed
              message="Couldn't load the links"
              isRetrying={results.isFetching}
              onRetry={() => void results.refetch()}
            />
          ) : (
            <SettingsEmptyState variant='inline'>Loading the links</SettingsEmptyState>
          )}
        </div>
      </ChipModalBody>
    </ChipModal>
  )
}
