'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Dialog } from '@sim/emcn/dialog'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { useRouter } from 'next/navigation'
import { ConnectorMark } from '@/app/(product)/_components/connector-mark/connector-mark'
import {
  ConnectorSetupDialogs,
  ConnectorSetupFields,
} from '@/app/(product)/_components/connector-setup-fields/connector-setup-fields'
import { RequestAccessModal } from '@/app/(product)/_components/request-access-modal/request-access-modal'
import { RecordRows } from '@/app/(product)/_components/workspace/record-rows/record-rows'
import {
  useAddConnectorForm,
  useWorkspaceConnectorScope,
} from '@/app/(product)/_lib/data/knowledge/connectors'

interface AddConnectorModalProps {
  workspaceId: string
  knowledgeBaseId: string
  isSearchIndex: boolean
  initialConnectorType?: string
  onConnectorTypeChange: (connectorType: string) => void
  onClose: () => void
}

/**
 * Add connector: choose a source from every connector the registry offers, then set how it connects,
 * which account it uses, what it syncs and how often. Connecting a new account goes through the
 * provider and returns here with the draft as it was.
 */
export function AddConnectorModal({
  workspaceId,
  knowledgeBaseId,
  isSearchIndex,
  initialConnectorType,
  onConnectorTypeChange,
  onClose,
}: AddConnectorModalProps) {
  const form = useAddConnectorForm({
    connectorScope: useWorkspaceConnectorScope(workspaceId),
    knowledgeBaseId,
    isSearchIndex,
    initialConnectorType,
    setupDraftKey: `knowledge-base:${knowledgeBaseId}`,
    onConnectorTypeChange,
    onClose,
  })
  const router = useRouter()
  /** A source the viewer's group withholds, whose access they are asking for. */
  const [requesting, setRequesting] = useState<{ type: string; label: string } | null>(null)

  if (form.step === 'select-type' || !form.connectorConfig) {
    if (requesting)
      return (
        <RequestAccessModal
          scope={form.scope}
          target={{ kind: 'knowledge_connector', id: requesting.type }}
          label={requesting.label}
          onViewRequest={(requestId) => router.push(form.requestHref(requestId))}
          onClose={() => setRequesting(null)}
        />
      )
    const reading = form.connectorAccess.hasFailed || form.connectorAccess.discovery.isLoading
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) form.close()
        }}
        title='Add connector'
      >
        <RecordRows
          label='Sources'
          empty={
            reading ? null : form.searchTerm.trim() ? 'No matching sources' : 'No sources available'
          }
          search={
            <SearchField
              variant='quiet'
              label='Search sources'
              placeholder='Search sources…'
              value={form.searchTerm}
              onValueChange={form.setSearchTerm}
            />
          }
          bounded
        >
          {form.availableEntries.map(([type, source]) => (
            <ActivityRow
              key={type}
              density='compact'
              leading={<ConnectorMark type={type} />}
              title={source.name}
              onOpen={() => form.selectType(type)}
            />
          ))}
          {form.requestableEntries.map(({ type, meta: source, pendingRequestId }) => (
            <ActivityRow
              key={type}
              density='compact'
              leading={<ConnectorMark type={type} />}
              title={source.name}
              detail={pendingRequestId ? 'Requested' : 'Request access'}
              onOpen={() => setRequesting({ type, label: source.name })}
            />
          ))}
        </RecordRows>
        {form.connectorAccess.hasFailed && (
          <FailureNotice
            message='Could not load the sources you can request'
            retrying={form.connectorAccess.discovery.isFetching}
            onRetry={() => void form.connectorAccess.discovery.refetch()}
          />
        )}
      </Dialog>
    )
  }

  return (
    <>
      <Dialog
        open={!form.connecting}
        onOpenChange={(open) => {
          if (!open) form.close()
        }}
        title={form.title}
        leading={form.selectedType && <ConnectorMark type={form.selectedType} />}
        description={form.description}
        onBack={form.back}
        confirmLabel={
          form.slackSetupRequired
            ? undefined
            : form.creating
              ? 'Adding…'
              : form.isMembersMode
                ? 'Create & invite'
                : 'Add connector'
        }
        confirmDisabled={!form.canSubmit}
        pending={form.creating}
        footerStartAction={
          form.docsUrl
            ? {
                label: 'Setup guide',
                href: form.docsUrl,
              }
            : undefined
        }
        onConfirm={async () => Boolean(await form.submit())}
      >
        <ConnectorSetupFields form={form} />
      </Dialog>
      <ConnectorSetupDialogs form={form} />
    </>
  )
}
