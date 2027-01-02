'use client'

import { useState } from 'react'
import {
  ActivityRow,
  Badge,
  ChipModal,
  ChipModalBody,
  ChipModalHeader,
  EmptyLine,
  Spinner,
} from '@sim/emcn'
import { Users } from '@sim/emcn/icons'
import type { ConnectorData } from '@/lib/api/contracts/knowledge/connectors'
import { type ResourceScope, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { describeSearchSource } from '@/lib/knowledge/connectors/source-identity'
import { StatusText } from '@/app/workspace/[workspaceId]/components/resource/components/status-text'
import {
  ConnectorActionFeedback,
  ConnectorActions,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-actions'
import {
  ConnectorDetails,
  type ConnectorDetailsTab,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-details'
import { ConnectorMemberEnrollment } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-member-enrollment'
import { ConnectorRecovery } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-recovery'
import { getConnectorSyncState } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-sync-state'
import { RestorableConnectors } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/restorable-connectors'
import { useConnectorActions } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/use-connector-actions'
import { BrandIcon } from '@/blocks/brand-icon'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'

interface ConnectorsModalProps {
  onClose: () => void
  /** The connection to open straight into, from its chip on the page; null opens the list. */
  openId: string | null
  workspaceId: string
  knowledgeBaseId: string
  isSearchIndex?: boolean
  connectors: ConnectorData[]
  /** Disconnected connectors whose documents can still be restored. */
  restorableConnectors: ConnectorData[]
  isLoading: boolean
  /** The connector lists failed to load. */
  loadFailed?: boolean
  /** The viewer's role can edit: the connection commands show on it. */
  canEdit: boolean
}

/**
 * The knowledge base's Connected sources: its connections as a list, and one connection's
 * details as a view in the same modal, never a second modal over it. Mount it to open it.
 */
export function ConnectorsModal({
  onClose,
  openId,
  workspaceId,
  knowledgeBaseId,
  isSearchIndex = false,
  connectors,
  restorableConnectors,
  isLoading,
  loadFailed = false,
  canEdit,
}: ConnectorsModalProps) {
  const scope = resourceScopeFromOwner({ workspaceId })
  const [details, setDetails] = useState<{ id: string; tab: ConnectorDetailsTab } | null>(
    openId ? { id: openId, tab: 'history' } : null
  )
  const [saving, setSaving] = useState(false)
  const opened = details && connectors.find((connector) => connector.id === details.id)

  return (
    <ChipModal
      open
      onOpenChange={(open) => !open && onClose()}
      srTitle='Connected sources'
      fixedHeight={Boolean(opened)}
      dismissDisabled={saving}
    >
      {details && opened ? (
        <ConnectorDetails
          key={opened.id}
          scope={scope}
          knowledgeBaseId={knowledgeBaseId}
          isSearchIndex={isSearchIndex}
          connector={opened}
          canEdit={canEdit}
          initialTab={details.tab}
          onBack={() => setDetails(null)}
          onClose={onClose}
          onSavingChange={setSaving}
        />
      ) : (
        <>
          <ChipModalHeader onClose={onClose}>Connected sources</ChipModalHeader>
          <ChipModalBody>
            {isLoading ? null : connectors.length === 0 ? (
              restorableConnectors.length === 0 &&
              !loadFailed && <EmptyLine>No connected sources yet</EmptyLine>
            ) : (
              <div className='divide-y divide-[var(--border)] px-2'>
                {connectors.map((connector) => (
                  <ConnectorCard
                    key={connector.id}
                    connector={connector}
                    scope={scope}
                    knowledgeBaseId={knowledgeBaseId}
                    canEdit={canEdit}
                    isSearchIndex={isSearchIndex}
                    onOpen={(tab) => setDetails({ id: connector.id, tab })}
                  />
                ))}
              </div>
            )}
            <RestorableConnectors
              connectors={restorableConnectors}
              knowledgeBaseId={knowledgeBaseId}
              canEdit={canEdit}
            />
          </ChipModalBody>
        </>
      )}
    </ChipModal>
  )
}

interface ConnectorCardProps {
  connector: ConnectorData
  scope: ResourceScope
  knowledgeBaseId: string
  canEdit: boolean
  isSearchIndex: boolean
  /** Opens the connection's details on a tab. */
  onOpen: (tab: ConnectorDetailsTab) => void
}

function ConnectorCard({
  connector,
  scope,
  knowledgeBaseId,
  canEdit,
  isSearchIndex,
  onOpen,
}: ConnectorCardProps) {
  const onEdit = () => onOpen('settings')
  const actions = useConnectorActions({
    connector,
    knowledgeBaseId,
    canEdit,
    onEdit,
  })
  const connectorDef = CONNECTOR_META_REGISTRY[connector.connectorType]
  const sourceDescription = connectorDef
    ? describeSearchSource(connectorDef, connector.sourceConfig)
    : ''
  const Icon = connectorDef?.icon
  const { syncsPerMember, status } = getConnectorSyncState(connector)

  return (
    <div className='flex min-w-0 flex-col gap-2 py-2 first:pt-0 last:pb-0'>
      <ActivityRow
        readOnly
        flush
        leading={Icon && <BrandIcon icon={Icon} />}
        title={connectorDef?.name || connector.connectorType}
        detail={sourceDescription || undefined}
        textMetadata={
          <>
            <StatusText tone={status.tone}>{status.label}</StatusText>
            {syncsPerMember && <Badge leftIcon={Users}>Per member</Badge>}
          </>
        }
        actions={
          <ConnectorActions
            subject={connectorDef?.name || connector.connectorType}
            state={actions}
            onViewHistory={() => onOpen('history')}
          />
        }
      />
      {connector.accessRewritePending && (
        <span className='flex items-center gap-1 text-caption text-[var(--text-muted)]'>
          <Spinner />
          Updating access
        </span>
      )}
      {connector.viewerMembership && connector.viewerMembership !== 'connected' && (
        <ConnectorMemberEnrollment
          subject={connectorDef?.name || connector.connectorType}
          knowledgeBaseId={knowledgeBaseId}
          connectorId={connector.id}
          isSearchIndex={isSearchIndex}
          membership={connector.viewerMembership}
        />
      )}
      <ConnectorRecovery
        connector={connector}
        scope={scope}
        knowledgeBaseId={knowledgeBaseId}
        isSearchIndex={isSearchIndex}
        canEdit={canEdit}
        onEdit={onEdit}
      />
      <ConnectorActionFeedback state={actions} />
    </div>
  )
}
