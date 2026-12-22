'use client'

import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { SidePanel } from '@sim/emcn/side-panel'
import { StatusText } from '@sim/emcn/status'
import { ConnectorMark } from '@/app/(product)/_components/connector-mark/connector-mark'
import { ConnectorDetails } from '@/app/(product)/_components/workspace/knowledge/connectors-panel/connector-details'
import { ConnectorMenu } from '@/app/(product)/_components/workspace/knowledge/connectors-panel/connector-menu'
import { connectorState } from '@/app/(product)/_components/workspace/knowledge/connectors-panel/model'
import { CONNECTORS_PANEL_WIDTH_KEY } from '@/app/(product)/_components/workspace/knowledge/connectors-panel/panel-width'
import { RecordRows } from '@/app/(product)/_components/workspace/record-rows/record-rows'
import { useMinuteClock } from '@/app/(product)/_lib/data/clock'
import {
  CONNECTOR_META_REGISTRY,
  type ConnectorData,
  describeSearchSource,
} from '@/app/(product)/_lib/data/knowledge/connectors'

interface ConnectorsPanelProps {
  workspaceId: string
  knowledgeBaseId: string
  isSearchIndex: boolean
  /** Absent when they could not be read, which the page reports. */
  connectors: readonly ConnectorData[] | undefined
  /** The connector whose details replace the list. */
  openId: string | null
  onOpen: (connectorId: string | null) => void
  canEdit: boolean
  /** Opens Add connector; absent for a viewer who cannot add one. */
  onAdd?: () => void
  onClose: () => void
}

/**
 * The sources that sync into a knowledge base, docked beside its documents: each a row with its
 * mark, its name and where its sync stands. Picking one swaps its settings, documents and sync
 * history into the same panel, with a way back.
 */
export function ConnectorsPanel({
  workspaceId,
  knowledgeBaseId,
  isSearchIndex,
  connectors,
  openId,
  onOpen,
  canEdit,
  onAdd,
  onClose,
}: ConnectorsPanelProps) {
  const now = useMinuteClock()
  const opened = connectors?.find((connector) => connector.id === openId)

  if (opened)
    return (
      <ConnectorDetails
        key={opened.id}
        workspaceId={workspaceId}
        knowledgeBaseId={knowledgeBaseId}
        isSearchIndex={isSearchIndex}
        connector={opened}
        canEdit={canEdit}
        onBack={() => onOpen(null)}
        onClose={onClose}
      />
    )

  return (
    <SidePanel
      title='Connectors'
      width='rail'
      storageKey={CONNECTORS_PANEL_WIDTH_KEY}
      onClose={onClose}
      footer={
        onAdd && (
          <Button iconLeft='I074' variant='outline' onClick={onAdd}>
            Add connector
          </Button>
        )
      }
    >
      {connectors && (
        <RecordRows label='Connectors' empty='No connectors yet'>
          {connectors.map((connector) => {
            const meta = CONNECTOR_META_REGISTRY[connector.connectorType]
            const name = meta?.name ?? connector.connectorType
            const state = connectorState(connector, now)
            const note =
              state.reason ?? (meta && describeSearchSource(meta, connector.sourceConfig))
            return (
              <ActivityRow
                key={connector.id}
                leading={<ConnectorMark type={connector.connectorType} />}
                title={name}
                detail={[state.label, note].filter(Boolean).join(' · ')}
                detailContent={
                  <>
                    <StatusText label={state.label} intent={state.intent} />
                    {note && ` · ${note}`}
                  </>
                }
                onOpen={() => onOpen(connector.id)}
                options={
                  canEdit ? (
                    <ConnectorMenu
                      connector={connector}
                      name={name}
                      knowledgeBaseId={knowledgeBaseId}
                    />
                  ) : undefined
                }
              />
            )
          })}
        </RecordRows>
      )}
    </SidePanel>
  )
}
