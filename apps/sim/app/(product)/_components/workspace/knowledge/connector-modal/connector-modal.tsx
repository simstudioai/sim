'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { Dialog } from '@sim/emcn/dialog'
import { InlineNotice } from '@sim/emcn/status'
import { Tabs } from '@sim/emcn/tabs'
import { ConnectorSettingsFields } from '@/app/(product)/_components/connector-settings-fields/connector-settings-fields'
import {
  ConnectorDocumentFilterMenu,
  ConnectorDocuments,
} from '@/app/(product)/_components/workspace/knowledge/connector-documents/connector-documents'
import { ConnectorHistory } from '@/app/(product)/_components/workspace/knowledge/connector-history/connector-history'
import { ConnectorRemoveDialog } from '@/app/(product)/_components/workspace/knowledge/connector-remove-dialog/connector-remove-dialog'
import {
  CONNECTOR_META_REGISTRY,
  type ConnectorData,
  type ConnectorDocumentFilter,
  describeSearchSource,
  getConnectorSyncState,
  useConnectorActions,
  useConnectorList,
  useConnectorSettingsForm,
  useWorkspaceConnectorScope,
} from '@/app/(product)/_lib/data/knowledge/connectors'

type Tab = 'settings' | 'documents' | 'history'

interface ConnectorModalProps {
  workspaceId: string
  knowledgeBaseId: string
  isSearchIndex: boolean
  connectorId: string
  canEdit: boolean
  onClose: () => void
}

/**
 * A connector's dialog: its settings, the documents it synced and its sync history, with Sync now,
 * Pause or Resume and Remove beside the tabs. It follows the connector as the list refreshes and
 * closes once the connector is gone.
 */
export function ConnectorModal({
  workspaceId,
  knowledgeBaseId,
  isSearchIndex,
  connectorId,
  canEdit,
  onClose,
}: ConnectorModalProps) {
  const connectors = useConnectorList(knowledgeBaseId).data
  const connector = connectors?.find((item) => item.id === connectorId)
  if (!connector) return null
  return (
    <ConnectorDialog
      key={connector.id}
      workspaceId={workspaceId}
      knowledgeBaseId={knowledgeBaseId}
      isSearchIndex={isSearchIndex}
      connector={connector}
      canEdit={canEdit}
      onClose={onClose}
    />
  )
}

interface ConnectorDialogProps extends Omit<ConnectorModalProps, 'connectorId'> {
  connector: ConnectorData
}

function ConnectorDialog({
  workspaceId,
  knowledgeBaseId,
  isSearchIndex,
  connector,
  canEdit,
  onClose,
}: ConnectorDialogProps) {
  const [tab, setTab] = useState<Tab>('settings')
  const [filter, setFilter] = useState<ConnectorDocumentFilter>('active')
  const form = useConnectorSettingsForm({
    connectorScope: useWorkspaceConnectorScope(workspaceId),
    knowledgeBaseId,
    isSearchIndex,
    connector,
    onSaved: () => {},
  })
  const actions = useConnectorActions({
    connector,
    knowledgeBaseId,
    canEdit,
    onRemoved: onClose,
  })
  const meta = form.connectorConfig ?? CONNECTOR_META_REGISTRY[connector.connectorType] ?? null
  const name = meta?.name ?? connector.connectorType
  const state = getConnectorSyncState(connector)
  const syncAction = actions.actions.find((action) => action.id === 'sync')
  const pauseAction = actions.actions.find((action) => action.id === 'pause')
  const removeAction = actions.actions.find((action) => action.id === 'delete')
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
        title={name}
        description={
          meta ? describeSearchSource(meta, connector.sourceConfig) || undefined : undefined
        }
        accessibleName={`${name} connector`}
        cancelLabel={tab === 'settings' && canEdit ? 'Cancel' : 'Close'}
        confirmLabel={
          tab === 'settings' && canEdit ? (form.saving ? 'Saving…' : 'Save') : undefined
        }
        confirmDisabled={!form.canSave}
        pending={form.saving}
        footerStartAction={
          form.docsUrl && tab === 'settings'
            ? {
                label: 'Setup guide',
                href: form.docsUrl,
              }
            : undefined
        }
        onConfirm={() => form.save()}
      >
        <Tabs
          label='Connector views'
          current={tab}
          onSelect={(id) => {
            if (id === 'settings' || id === 'documents' || id === 'history') setTab(id)
          }}
          actions={
            tab === 'documents' ? (
              <ConnectorDocumentFilterMenu
                knowledgeBaseId={knowledgeBaseId}
                connectorId={connector.id}
                filter={filter}
                onFilterChange={setFilter}
              />
            ) : canEdit ? (
              <>
                {syncAction && (
                  <Button
                    size='sm'
                    iconLeft='I065'
                    disabled={syncAction.disabled}
                    disabledReason={syncAction.tooltip}
                    onClick={syncAction.onSelect}
                  >
                    {syncAction.text}
                  </Button>
                )}
                {pauseAction && (
                  <Button
                    size='sm'
                    iconLeft={state.canResume ? 'play' : 'pause'}
                    disabled={pauseAction.disabled}
                    disabledReason={pauseAction.tooltip}
                    onClick={pauseAction.onSelect}
                  >
                    {state.canResume ? 'Resume' : 'Pause'}
                  </Button>
                )}
                {removeAction && (
                  <Button
                    iconLeft='I105'
                    variant='destructive'
                    size='sm'
                    disabled={removeAction.disabled}
                    onClick={removeAction.onSelect}
                  >
                    Remove
                  </Button>
                )}
              </>
            ) : undefined
          }
          items={[
            { id: 'settings', label: 'Settings', content: <ConnectorSettingsFields form={form} /> },
            {
              id: 'documents',
              label: 'Documents',
              content: (
                <ConnectorDocuments
                  knowledgeBaseId={knowledgeBaseId}
                  connectorId={connector.id}
                  filter={filter}
                />
              ),
            },
            {
              id: 'history',
              label: 'Sync history',
              content: <ConnectorHistory knowledgeBaseId={knowledgeBaseId} connector={connector} />,
            },
          ]}
        />
        {(actions.error ?? actions.removal.error) && (
          <InlineNotice
            intent='danger'
            message={(actions.error ?? actions.removal.error)?.message ?? ''}
          />
        )}
      </Dialog>
      <ConnectorRemoveDialog
        connector={actions.removal.open ? connector : null}
        removal={actions.removal}
        onClose={() => actions.removal.onOpenChange(false)}
        onConfirm={() => actions.removal.onConfirm()}
      />
    </>
  )
}
