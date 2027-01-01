'use client'

import { useEffect, useState } from 'react'
import {
  ActivityRow,
  Chip,
  ChipModalBody,
  ChipModalFooter,
  ChipModalHeader,
  ChipModalTabs,
  ChipSwitch,
} from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { formatRelativeTime } from '@sim/utils/formatting'
import type {
  ConnectorData,
  ConnectorDocumentFilter,
} from '@/lib/api/contracts/knowledge/connectors'
import type { ResourceScope } from '@/lib/core/resource-scope'
import { countLabel } from '@/lib/core/utils/count-label'
import { StatusText } from '@/app/workspace/[workspaceId]/components/resource/components/status-text'
import { ConnectorDocuments } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-documents/connector-documents'
import { ConnectorRecovery } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-recovery'
import { ConnectorSyncHistory } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-sync-history'
import { getConnectorSyncState } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-sync-state'
import { ConnectorDocumentsTabFilter } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/edit-connector-modal/connector-documents-tab'
import { ConnectorSettingsFields } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/edit-connector-modal/connector-settings-fields'
import { useConnectorSettingsForm } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/edit-connector-modal/use-connector-settings-form'
import { BrandIcon } from '@/blocks/brand-icon'

export type ConnectorDetailsTab = 'settings' | 'documents' | 'history'

interface ConnectorDetailsProps {
  scope: ResourceScope
  knowledgeBaseId: string
  isSearchIndex?: boolean
  connector: ConnectorData
  /** The viewer's role can edit: Settings and Documents show, and the settings save. */
  canEdit: boolean
  initialTab: ConnectorDetailsTab
  onBack: () => void
  onClose: () => void
  /** Tells the modal a save is running, so it refuses every way out until it settles. */
  onSavingChange: (saving: boolean) => void
}

/**
 * One connection's settings, documents, and sync history: a view inside the Connected sources
 * modal, with a Back chip to its list, never a second modal over it.
 */
export function ConnectorDetails({
  scope,
  knowledgeBaseId,
  isSearchIndex = false,
  connector,
  canEdit,
  initialTab,
  onBack,
  onClose,
  onSavingChange,
}: ConnectorDetailsProps) {
  const [tab, setTab] = useState<ConnectorDetailsTab>(canEdit ? initialTab : 'history')
  const [documentFilter, setDocumentFilter] = useState<ConnectorDocumentFilter>('active')
  const form = useConnectorSettingsForm({
    scope,
    knowledgeBaseId,
    isSearchIndex,
    connector,
    onSaved: onBack,
  })
  useEffect(() => {
    onSavingChange(form.saving)
    // A save that ends by leaving this view must not leave the modal locked.
    return () => onSavingChange(false)
  }, [form.saving, onSavingChange])

  return (
    <>
      <ChipModalHeader onClose={onClose}>
        <span className='flex min-w-0 items-center gap-2'>
          <Chip
            leftIcon={ArrowLeft}
            aria-label='Back to sources'
            disabled={form.saving}
            disabledReason='Saving'
            onClick={onBack}
          />
          {form.icon && <BrandIcon icon={form.icon} className='size-4 shrink-0' />}
          <span className='truncate'>{form.displayName}</span>
        </span>
      </ChipModalHeader>
      {canEdit && (
        <ChipModalTabs className='justify-between'>
          <ChipSwitch
            className='shrink-0'
            options={[
              { value: 'settings', label: 'Settings' },
              { value: 'documents', label: 'Documents' },
              { value: 'history', label: 'History' },
            ]}
            value={tab}
            onChange={setTab}
            aria-label='Connection views'
          />
          {tab === 'documents' && (
            <ConnectorDocumentsTabFilter
              knowledgeBaseId={knowledgeBaseId}
              connectorId={connector.id}
              filter={documentFilter}
              onFilterChange={setDocumentFilter}
            />
          )}
        </ChipModalTabs>
      )}
      <ChipModalBody>
        {tab === 'settings' ? (
          <ConnectorSettingsFields {...form.fieldsProps} />
        ) : tab === 'documents' ? (
          <div className='px-2'>
            <ConnectorDocuments
              knowledgeBaseId={knowledgeBaseId}
              connectorId={connector.id}
              filter={documentFilter}
            />
          </div>
        ) : (
          <ConnectorHistory
            connector={connector}
            scope={scope}
            knowledgeBaseId={knowledgeBaseId}
            isSearchIndex={isSearchIndex}
            canEdit={canEdit}
            onEdit={() => setTab('settings')}
          />
        )}
      </ChipModalBody>
      {tab === 'settings' && (
        <ChipModalFooter
          onCancel={onBack}
          secondaryActions={
            form.docsUrl
              ? [
                  {
                    label: 'Setup guide',
                    onClick: () => window.open(form.docsUrl, '_blank', 'noopener,noreferrer'),
                  },
                ]
              : undefined
          }
          primaryAction={{
            label: form.saving ? 'Saving…' : 'Save',
            onClick: form.save,
            disabled: !form.canSave,
            disabledReason: form.saveBlockedReason,
          }}
        />
      )}
    </>
  )
}

interface ConnectorHistoryProps {
  connector: ConnectorData
  scope: ResourceScope
  knowledgeBaseId: string
  isSearchIndex: boolean
  canEdit: boolean
  onEdit: () => void
}

/** Where the connection's sync stands, what it needs to recover, then its recent runs. */
function ConnectorHistory({
  connector,
  scope,
  knowledgeBaseId,
  isSearchIndex,
  canEdit,
  onEdit,
}: ConnectorHistoryProps) {
  const { syncsPerMember, syncInFlight, status, nextSyncAt, lastSyncError } =
    getConnectorSyncState(connector)
  const schedule = [
    !syncsPerMember &&
      connector.lastSyncDocCount !== null &&
      countLabel(connector.lastSyncDocCount, 'doc'),
    nextSyncAt &&
      connector.status === 'active' &&
      !syncInFlight &&
      `Next sync ${
        new Date(nextSyncAt).getTime() <= Date.now() ? 'pending' : formatRelativeTime(nextSyncAt)
      }`,
  ].filter(Boolean)

  return (
    <div className='flex flex-col gap-2 px-2'>
      <p className='text-caption text-[var(--text-muted)]'>
        <StatusText tone={status.tone}>{status.label}</StatusText>
        {schedule.map((fact) => ` · ${fact}`)}
      </p>
      {lastSyncError && <ActivityRow readOnly flush title={lastSyncError} />}
      <ConnectorRecovery
        connector={connector}
        scope={scope}
        knowledgeBaseId={knowledgeBaseId}
        isSearchIndex={isSearchIndex}
        canEdit={canEdit}
        onEdit={onEdit}
      />
      <ConnectorSyncHistory connector={connector} knowledgeBaseId={knowledgeBaseId} />
    </div>
  )
}
