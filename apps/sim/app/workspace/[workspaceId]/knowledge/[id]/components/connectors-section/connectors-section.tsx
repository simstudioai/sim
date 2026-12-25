'use client'

import { useId, useRef, useState } from 'react'
import { ActivityRow, Badge, Chip, cn, EmptyLine, Spinner } from '@sim/emcn'
import { Users } from '@sim/emcn/icons'
import { formatCount, formatRelativeTime } from '@sim/utils/formatting'
import type { ConnectorData } from '@/lib/api/contracts/knowledge/connectors'
import { type ResourceScope, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { formatDayTime } from '@/lib/core/utils/date-display'
import { describeSearchSource } from '@/lib/knowledge/connectors/source-identity'
import {
  ConnectorActionFeedback,
  ConnectorActions,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-actions'
import { ConnectorMemberEnrollment } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-member-enrollment'
import { ConnectorRecovery } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-recovery'
import { ConnectorSyncHistory } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-sync-history'
import { getConnectorSyncState } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-sync-state'
import { RestorableConnectors } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/restorable-connectors'
import { useConnectorActions } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/use-connector-actions'
import { EditConnectorModal } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/edit-connector-modal/edit-connector-modal'
import { BrandIcon } from '@/blocks/brand-icon'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'

interface ConnectorsSectionProps {
  scope?: ResourceScope
  workspaceId?: string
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
  /** Why editing is paused (the connection is down): the commands stay, disabled with it. */
  editPausedReason?: string
  className?: string
}

const STATUS_CONFIG = {
  active: { label: 'Active', variant: 'green' as const },
  pending: { label: 'Queued', variant: 'blue' as const },
  syncing: { label: 'Syncing', variant: 'amber' as const },
  error: { label: 'Error', variant: 'red' as const },
  paused: { label: 'Paused', variant: 'gray' as const },
  disabled: { label: 'Disabled', variant: 'orange' as const },
} as const

export function ConnectorsSection({
  workspaceId,
  scope: explicitScope,
  knowledgeBaseId,
  isSearchIndex = false,
  connectors,
  restorableConnectors,
  isLoading,
  loadFailed = false,
  canEdit,
  editPausedReason,
  className,
}: ConnectorsSectionProps) {
  const scope = explicitScope ?? resourceScopeFromOwner({ workspaceId })
  const [editingConnector, setEditingConnector] = useState<ConnectorData | null>(null)

  return (
    <div className={cn('mt-4', className)}>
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
              editPausedReason={editPausedReason}
              isSearchIndex={isSearchIndex}
              onEdit={() => setEditingConnector(connector)}
            />
          ))}
        </div>
      )}
      <RestorableConnectors
        connectors={restorableConnectors}
        knowledgeBaseId={knowledgeBaseId}
        canEdit={canEdit}
        editPausedReason={editPausedReason}
      />
      {editingConnector && (
        <EditConnectorModal
          scope={scope}
          open
          onOpenChange={(open) => !open && setEditingConnector(null)}
          knowledgeBaseId={knowledgeBaseId}
          isSearchIndex={isSearchIndex}
          connector={editingConnector}
        />
      )}
    </div>
  )
}

interface ConnectorCardProps {
  connector: ConnectorData
  scope: ResourceScope
  knowledgeBaseId: string
  canEdit: boolean
  editPausedReason?: string
  isSearchIndex: boolean
  onEdit: () => void
}

function ConnectorCard({
  connector,
  scope,
  knowledgeBaseId,
  canEdit,
  editPausedReason,
  isSearchIndex,
  onEdit,
}: ConnectorCardProps) {
  const actionsTriggerRef = useRef<HTMLButtonElement>(null)
  const actions = useConnectorActions({
    connector,
    knowledgeBaseId,
    canEdit,
    pausedReason: editPausedReason,
    onEdit,
  })
  const historyId = useId()
  const [expanded, setExpanded] = useState(false)
  const connectorDef = CONNECTOR_META_REGISTRY[connector.connectorType]
  const sourceDescription = connectorDef
    ? describeSearchSource(connectorDef, connector.sourceConfig)
    : ''
  const Icon = connectorDef?.icon
  const { syncsPerMember, syncInFlight, effectiveStatus, lastSyncAt, nextSyncAt, lastSyncError } =
    getConnectorSyncState(connector)
  const statusConfig =
    STATUS_CONFIG[effectiveStatus as keyof typeof STATUS_CONFIG] || STATUS_CONFIG.active
  const syncDetails = [
    lastSyncAt && `Last sync: ${formatDayTime(lastSyncAt)}`,
    !syncsPerMember &&
      connector.lastSyncDocCount !== null &&
      `${formatCount(connector.lastSyncDocCount)} docs`,
    nextSyncAt &&
      connector.status === 'active' &&
      !syncInFlight &&
      `Next sync: ${
        new Date(nextSyncAt).getTime() <= Date.now() ? 'pending' : formatRelativeTime(nextSyncAt)
      }`,
  ]
    .filter(Boolean)
    .join(' · ')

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
            <Badge variant={statusConfig.variant} dot>
              {statusConfig.label}
            </Badge>
            {syncsPerMember && <Badge leftIcon={Users}>Per member</Badge>}
          </>
        }
        actions={
          <ConnectorActions
            subject={connectorDef?.name || connector.connectorType}
            state={actions}
            triggerRef={actionsTriggerRef}
            history={{
              expanded,
              onToggle: () => setExpanded((previous) => !previous),
            }}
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
        disabledReason={editPausedReason}
        onEdit={onEdit}
      />
      <ConnectorActionFeedback state={actions} />
      {expanded && (
        <div id={historyId} className='border-t border-[var(--border)] pt-3'>
          <div className='mb-2 flex items-start justify-end gap-2'>
            {syncDetails && (
              <p className='flex-1 text-caption text-[var(--text-muted)]'>{syncDetails}</p>
            )}
            <Chip
              aria-expanded={expanded}
              aria-controls={historyId}
              onClick={() => {
                setExpanded(false)
                actionsTriggerRef.current?.focus()
              }}
            >
              Hide history
            </Chip>
          </div>
          {lastSyncError && <ActivityRow readOnly flush title={lastSyncError} />}
          <ConnectorSyncHistory connector={connector} knowledgeBaseId={knowledgeBaseId} />
        </div>
      )}
    </div>
  )
}
