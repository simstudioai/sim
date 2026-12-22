'use client'

import type { ReactNode } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Dialog } from '@sim/emcn/dialog'
import { EmptyState } from '@sim/emcn/empty-state'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import { organizationDraftKey } from '@/lib/organizations/draft-key'
import { ConnectorMark } from '@/app/(product)/_components/connector-mark/connector-mark'
import { RecordRows } from '@/app/(product)/_components/workspace/record-rows/record-rows'
import { useOrganizationConnectorSetupScope } from '@/app/(product)/_lib/data/knowledge/connectors'
import {
  getSearchConnectionLabels,
  type ResourceScope,
  useSearchSourceSetup,
} from '@/app/(product)/_lib/data/search-sources'
import { SourceSetupForm } from '@/app/(product)/o/[organizationId]/settings/_components/sections/integrations/source-setup'

interface SourceSetupProps {
  /** The page under setup, kept mounted behind everything but the connection form. */
  children: ReactNode
  scope: Extract<ResourceScope, { kind: 'organization' }>
  canAdmin: boolean
  allowedConnectors: readonly string[] | null
  canConnectAccount: boolean
  memberAccessAvailable: boolean
  mirroredAccessAvailable: boolean
}

/** The URL's setup state: the connection form once its index exists, otherwise why it cannot be. */
export function SourceSetup({ children, ...options }: SourceSetupProps) {
  const { scope } = options
  const setup = useSearchSourceSetup(options)
  const connectorScope = useOrganizationConnectorSetupScope(scope, {
    canConnectAccount: setup.canConnectAccount,
    allowedConnectors: options.allowedConnectors,
  })
  if (setup.hidden) return children
  const { selectedType, knowledgeBaseId, userId } = setup
  if (setup.canShowForm && knowledgeBaseId && selectedType && userId) {
    const accessMode = setup.initialMode(selectedType)
    return (
      <SourceSetupForm
        key={`${userId}:${knowledgeBaseId}:${selectedType}:${accessMode}`}
        connectorScope={connectorScope}
        knowledgeBaseId={knowledgeBaseId}
        connectorType={selectedType}
        accessMode={accessMode}
        draftKey={organizationDraftKey(
          userId,
          scope.organizationId,
          `${knowledgeBaseId}:${selectedType}:${accessMode}`
        )}
        onClose={() => void setup.setSelectedType(null)}
        onCreated={(type, connector) => void setup.handleCreated(type, connector, accessMode)}
      />
    )
  }
  if (setup.waitingForPreparation) return children
  const { failedQuery, prepare } = setup
  const availabilityError = setup.availability.error
  const dismissedByPending = prepare.isPending
  return (
    <>
      {children}
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !dismissedByPending) setup.close()
        }}
        title={
          selectedType
            ? getSearchConnectionLabels(selectedType, setup.selectedAccessMode).title
            : 'Add source'
        }
        cancelLabel='Close'
        confirmLabel='Done'
      >
        {failedQuery ? (
          <FailureNotice
            title='Source setup'
            message={getErrorMessage(failedQuery.error, 'Failed to load source setup')}
            retrying={failedQuery.isFetching}
            onRetry={() => void failedQuery.refetch()}
          />
        ) : availabilityError ? (
          <FailureNotice
            title='Connection availability'
            message={getErrorMessage(availabilityError, 'Failed to load connection availability')}
            retrying={setup.availability.isFetching}
            onRetry={setup.availability.refetch}
          />
        ) : setup.availability.isLoading ? null : setup.managedSource ? (
          setup.index.isPending ? null : (
            <EmptyState title='This source is no longer available.' />
          )
        ) : selectedType ? (
          !setup.selectedAvailable ? (
            <EmptyState title={`Not available in this ${scope.kind}`} />
          ) : prepare.error ? (
            <FailureNotice
              message={getErrorMessage(prepare.error, 'Failed to prepare source setup')}
              retrying={setup.preparing}
              onRetry={setup.retryPrepare}
            />
          ) : null
        ) : (
          <>
            <RecordRows
              label='Sources'
              empty={setup.search.trim() ? 'No matching sources' : 'No sources available'}
              search={
                <SearchField
                  variant='quiet'
                  label='Search sources'
                  placeholder='Search sources…'
                  value={setup.search}
                  onValueChange={setup.setSearch}
                />
              }
              bounded
            >
              {setup.visibleTypes.map(([type, meta]) => {
                const { admin: central, members } = setup.availabilityOf(meta)
                const available = setup.initialMode(type) === 'members' ? members : central
                return available ? (
                  <ActivityRow
                    key={type}
                    density='compact'
                    leading={<ConnectorMark type={type} />}
                    title={meta.name}
                    detail={central ? meta.adminSetupHint : undefined}
                    disabled={prepare.isPending || setup.index.isPending}
                    onOpen={() => setup.startSetup(type)}
                  />
                ) : (
                  <ActivityRow
                    readOnly
                    key={type}
                    density='compact'
                    leading={<ConnectorMark type={type} />}
                    title={meta.name}
                    detail={`Not available in this ${scope.kind}`}
                  />
                )
              })}
            </RecordRows>
            {prepare.error && <InlineNotice intent='danger' message={prepare.error.message} />}
          </>
        )}
      </Dialog>
    </>
  )
}
