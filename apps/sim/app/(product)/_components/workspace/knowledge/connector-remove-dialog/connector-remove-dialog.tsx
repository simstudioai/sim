'use client'

import { useRef } from 'react'
import { Checkbox } from '@sim/emcn/checkbox'
import { ConfirmDialog } from '@sim/emcn/modal/confirm-dialog'
import { InlineNotice } from '@sim/emcn/status'
import {
  type ConnectorData,
  useConnectorActions,
} from '@/app/(product)/_lib/data/knowledge/connectors'

type ConnectorRemoval = ReturnType<typeof useConnectorActions>['removal']

interface ConnectorRemoveDialogProps {
  /** The connection being removed; the dialog is open while it is set. */
  connector: ConnectorData | null
  removal: ConnectorRemoval
  onClose: () => void
  /** Runs the removal; returning `false` keeps the dialog open, as after a refusal. */
  onConfirm: () => Promise<unknown>
}

/**
 * The question before a knowledge base connection goes: what happens to its synced documents,
 * and, where the connection allows it, whether to delete them too.
 */
export function ConnectorRemoveDialog({
  connector,
  removal,
  onClose,
  onConfirm,
}: ConnectorRemoveDialogProps) {
  return (
    <ConfirmDialog
      target={connector}
      onClose={onClose}
      title='Remove connection'
      description={
        removal.requiresDocumentDeletion
          ? 'This removes the connection, stops future syncs, and deletes its synced documents from Sim.'
          : 'This removes the connection and stops future syncs. Synced documents remain unless you delete them below.'
      }
      confirmLabel='Remove'
      pendingLabel='Removing…'
      onConfirm={onConfirm}
    >
      {!removal.requiresDocumentDeletion && (
        <Checkbox
          label='Also delete synced documents'
          checked={removal.deleteDocuments}
          disabled={removal.pending}
          onCheckedChange={removal.setDeleteDocuments}
        />
      )}
      {removal.error && <InlineNotice intent='danger' message={removal.error.message} />}
    </ConfirmDialog>
  )
}

interface ConnectorRemovalProps {
  connector: ConnectorData
  knowledgeBaseId: string
  canEdit: boolean
  onClose: () => void
}

/**
 * Removing a connection from the connectors rail's ×: the same question the connection's dialog
 * asks, which stays open with the reason when the removal is refused.
 */
export function ConnectorRemoval({
  connector,
  knowledgeBaseId,
  canEdit,
  onClose,
}: ConnectorRemovalProps) {
  const removed = useRef(false)
  const actions = useConnectorActions({
    connector,
    knowledgeBaseId,
    canEdit,
    onRemoved: () => {
      removed.current = true
    },
  })
  return (
    <ConnectorRemoveDialog
      connector={connector}
      removal={actions.removal}
      onClose={onClose}
      onConfirm={async () => {
        await actions.removal.onConfirm()
        return removed.current ? undefined : false
      }}
    />
  )
}
