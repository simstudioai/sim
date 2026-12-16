'use client'

import { Fragment, useRef, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import { Section } from '@sim/emcn/section'
import { FailureNotice, Spinner, StatusText } from '@sim/emcn/status'
import { PanelResizer } from '@/app/(product)/_components/panel-resizer/panel-resizer'
import {
  ConnectorRecovery,
  MemberEnrollment,
} from '@/app/(product)/_components/workspace/knowledge/connector-recovery/connector-recovery'
import { ConnectorRemoval } from '@/app/(product)/_components/workspace/knowledge/connector-remove-dialog/connector-remove-dialog'
import styles from '@/app/(product)/_components/workspace/knowledge/connectors-rail/connectors-rail.module.css'
import {
  CONNECTOR_STATUS,
  connectorMark,
} from '@/app/(product)/_components/workspace/knowledge/knowledge-base/model'
import {
  CONNECTOR_META_REGISTRY,
  type ConnectorData,
  getConnectorSyncState,
} from '@/app/(product)/_lib/data/knowledge/connectors'

interface ConnectorsRailProps {
  workspaceId: string
  knowledgeBaseId: string
  isSearchIndex: boolean
  connectors: readonly ConnectorData[]
  error: Error | null
  onRetry: () => void
  canEdit: boolean
  /** Opens a connector's settings, documents and history. */
  onOpen: (connectorId: string) => void
}

/**
 * The sources that sync into a knowledge base, beside its documents (docs/platform-brief.md L641):
 * each a wrap button with its mark and name that opens its dialog, its × asking before the
 * connection goes, and beneath it whatever needs attention before it can sync again. The line
 * wraps only the rail's content, and the rail widens from that edge (L647).
 */
export function ConnectorsRail({
  workspaceId,
  knowledgeBaseId,
  isSearchIndex,
  connectors,
  error,
  onRetry,
  canEdit,
  onOpen,
}: ConnectorsRailProps) {
  const frame = useRef<HTMLDivElement>(null)
  const scroller = useScrollEdges<HTMLElement>('vertical')
  const [removing, setRemoving] = useState<ConnectorData | null>(null)
  return (
    <div ref={frame} className={styles.frame}>
      <aside ref={scroller} className={styles.rail} aria-label='Connectors'>
        {error ? (
          <FailureNotice message='Could not load connectors.' onRetry={onRetry} />
        ) : (
          <Section label='Connectors' size='default' empty='No connectors yet'>
            {connectors.map((connector) => {
              const name =
                CONNECTOR_META_REGISTRY[connector.connectorType]?.name ?? connector.connectorType
              const state = getConnectorSyncState(connector)
              const status = CONNECTOR_STATUS[state.effectiveStatus] ?? CONNECTOR_STATUS.active
              const attention =
                connector.accessRewritePending ||
                (connector.viewerMembership && connector.viewerMembership !== 'connected') ||
                state.effectiveStatus === 'error' ||
                state.effectiveStatus === 'paused' ||
                state.effectiveStatus === 'disabled'
              return (
                <Fragment key={connector.id}>
                  <Button
                    iconLeft={{ providerId: connectorMark(connector.connectorType) }}
                    indicator={state.syncInFlight ? 'loading' : undefined}
                    onClick={() => onOpen(connector.id)}
                    onRemove={canEdit ? () => setRemoving(connector) : undefined}
                    removeAt='end'
                  >
                    {name}
                  </Button>
                  {attention && (
                    <div className={styles.attention}>
                      {state.effectiveStatus !== 'active' && (
                        <StatusText label={status.label} intent={status.intent} />
                      )}
                      {connector.accessRewritePending && (
                        <span className={styles.pending}>
                          <Spinner />
                          Updating access
                        </span>
                      )}
                      {connector.viewerMembership && connector.viewerMembership !== 'connected' && (
                        <MemberEnrollment
                          knowledgeBaseId={knowledgeBaseId}
                          connectorId={connector.id}
                          isSearchIndex={isSearchIndex}
                          membership={connector.viewerMembership}
                        />
                      )}
                      <ConnectorRecovery
                        workspaceId={workspaceId}
                        knowledgeBaseId={knowledgeBaseId}
                        connector={connector}
                        isSearchIndex={isSearchIndex}
                        canEdit={canEdit}
                        onOpenSettings={() => onOpen(connector.id)}
                      />
                    </div>
                  )}
                </Fragment>
              )
            })}
          </Section>
        )}
      </aside>
      <div className={styles.edge}>
        <PanelResizer
          label='Resize connectors'
          storageKey='sim-platform-connectors-width'
          side='start'
          panel={() => frame.current}
        />
      </div>
      {removing && (
        <ConnectorRemoval
          key={removing.id}
          connector={removing}
          knowledgeBaseId={knowledgeBaseId}
          canEdit={canEdit}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  )
}
