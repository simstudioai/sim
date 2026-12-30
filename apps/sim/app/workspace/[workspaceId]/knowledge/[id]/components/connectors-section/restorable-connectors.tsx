'use client'

import { ActivityRow } from '@sim/emcn'
import { Undo } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { SettingsRowActions } from '@/components/settings/settings-row-actions'
import { toastError } from '@/lib/api/client/error-toast'
import type { ConnectorData } from '@/lib/api/contracts/knowledge/connectors'
import { describeSearchSource } from '@/lib/knowledge/connectors/source-identity'
import { BrandIcon } from '@/blocks/brand-icon'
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
      <p className='px-2 pb-2 text-sm text-[var(--text-muted)]'>Removed</p>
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
  const name = connectorDef?.name || connector.connectorType

  return (
    <div className='flex min-w-0 flex-col gap-2 py-2 first:pt-0 last:pb-0'>
      <ActivityRow
        readOnly
        flush
        leading={Icon && <BrandIcon icon={Icon} />}
        title={name}
        detail={sourceDescription || undefined}
        actions={
          canEdit && (
            <SettingsRowActions
              subject={name}
              actions={[
                {
                  id: 'restore',
                  label: restore.isPending ? 'Restoring…' : 'Restore',
                  icon: Undo,
                  primary: true,
                  disabled: restore.isPending,
                  onSelect: () =>
                    restore.mutate(
                      { knowledgeBaseId, connectorId: connector.id },
                      { onError: (error) => toastError("Couldn't restore the connection", error) }
                    ),
                },
              ]}
            />
          )
        }
      />
      {connector.restorableUntil && (
        <p className='text-caption text-[var(--text-muted)]'>
          {`Documents hidden until ${formatDate(new Date(connector.restorableUntil))}, then deleted. Restore brings them back and resumes syncing.`}
        </p>
      )}
    </div>
  )
}
