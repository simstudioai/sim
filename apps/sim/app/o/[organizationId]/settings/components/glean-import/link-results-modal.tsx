'use client'

import { Badge, ChipModal, ChipModalBody, ChipModalHeader } from '@sim/emcn'
import { LinkTable } from '@/app/o/[organizationId]/settings/components/glean-import/link-table'
import {
  byOutcome,
  describeLinkReason,
  OUTCOMES,
} from '@/app/o/[organizationId]/settings/components/glean-import/organization-copy'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { useGleanOrganizationResults } from '@/hooks/queries/glean-import'

interface LinkResultsModalProps {
  organizationId: string
  runId: string
  onClose: () => void
}

/** What became of each link the latest import was for. */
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
                .map(({ id, name, url, outcome, detail, owner }) => ({
                  id,
                  name,
                  url,
                  note:
                    describeLinkReason(outcome, detail) ?? (owner && `Belongs to ${owner.name}`),
                  ownerName: owner?.name ?? '',
                  end: (
                    <Badge variant={OUTCOMES[outcome].variant} size='sm'>
                      {OUTCOMES[outcome].label}
                    </Badge>
                  ),
                  isTicked: null,
                }))}
            />
          ) : results.isError ? (
            <SettingsQueryErrorState
              variant='inline'
              error={results.error}
              fallback="Couldn't load the links"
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
