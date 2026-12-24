'use client'

import { Chip } from '@sim/emcn'
import { format } from 'date-fns'
import type { ConnectorData } from '@/lib/api/contracts/knowledge/connectors'
import { describeSearchSource } from '@/lib/knowledge/connectors/source-identity'
import { IntegrationTile } from '@/app/workspace/[workspaceId]/integrations/components/integrations-showcase'
import { SettingsResourceRow } from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import { useRestoreConnector } from '@/hooks/queries/kb/connectors'

interface RestorableConnectorsProps {
  connectors: ConnectorData[]
  knowledgeBaseId: string
  canEdit: boolean
}

/** Disconnected sources whose documents are hidden until a deadline, with a way to bring them back. */
export function RestorableConnectors({
  connectors,
  knowledgeBaseId,
  canEdit,
}: RestorableConnectorsProps) {
  if (connectors.length === 0) return null
  return (
    <div className='mt-4 first:mt-0'>
      <p className='px-2 pb-2 text-small text-[var(--text-muted)]'>Disconnected</p>
      <div className='divide-y divide-[var(--border)] px-2'>
        {connectors.map((connector) => (
          <RestorableConnectorRow
            key={connector.id}
            connector={connector}
            knowledgeBaseId={knowledgeBaseId}
            canEdit={canEdit}
          />
        ))}
      </div>
    </div>
  )
}

interface RestorableConnectorRowProps {
  connector: ConnectorData
  knowledgeBaseId: string
  canEdit: boolean
}

function RestorableConnectorRow({
  connector,
  knowledgeBaseId,
  canEdit,
}: RestorableConnectorRowProps) {
  const restore = useRestoreConnector()
  const connectorDef = CONNECTOR_META_REGISTRY[connector.connectorType]
  const sourceDescription = connectorDef
    ? describeSearchSource(connectorDef, connector.sourceConfig)
    : ''
  const Icon = connectorDef?.icon

  return (
    <div className='flex min-w-0 flex-col gap-2 py-2 first:pt-0 last:pb-0'>
      <SettingsResourceRow
        icon={Icon && <IntegrationTile blockType={connector.connectorType} icon={Icon} />}
        iconVariant='custom'
        title={connectorDef?.name || connector.connectorType}
        description={sourceDescription || undefined}
        trailing={
          canEdit && (
            <Chip
              disabled={restore.isPending}
              onClick={() => restore.mutate({ knowledgeBaseId, connectorId: connector.id })}
            >
              {restore.isPending ? 'Restoring...' : 'Restore'}
            </Chip>
          )
        }
      />
      {connector.restorableUntil && (
        <p className='text-caption text-[var(--text-muted)]'>
          {`Documents hidden until ${format(new Date(connector.restorableUntil), 'MMM d, yyyy')}, then deleted. Restore brings them back and resumes syncing.`}
        </p>
      )}
      {restore.error && (
        <p role='alert' className='text-caption text-[var(--text-error)]'>
          {restore.error.message}
        </p>
      )}
    </div>
  )
}
