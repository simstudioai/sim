'use client'

import { useState } from 'react'
import type { ConnectorData } from '@/lib/api/contracts/knowledge/connectors'
import { getConnectorSyncState } from '@/hooks/kb/connectors/sync-state'
import {
  useDeleteConnector,
  useTriggerSync,
  useUpdateConnector,
} from '@/hooks/queries/kb/connectors'
import { usePermissionConfig } from '@/hooks/use-permission-config'

/** A command on a connector, in the order its row or header shows them. */
interface ConnectorAction {
  id: string
  text: string
  variant?: 'primary'
  disabled?: boolean
  tooltip?: string
  onSelect: () => void
}

export interface ConnectorActionsOptions {
  connector: ConnectorData
  knowledgeBaseId: string
  canEdit: boolean
  disabled?: boolean
  primarySync?: boolean
  onEdit?: () => void
  onRemoved?: () => void
}

export function useConnectorActions({
  connector,
  knowledgeBaseId,
  canEdit,
  disabled = false,
  primarySync = false,
  onEdit,
  onRemoved,
}: ConnectorActionsOptions) {
  const { isCapabilityAllowed } = usePermissionConfig()
  const canSync = isCapabilityAllowed('knowledge.connectors', connector.connectorType)
  const sync = useTriggerSync()
  const update = useUpdateConnector()
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [deleteDocuments, setDeleteDocuments] = useState(false)
  const remove = useDeleteConnector({
    onSuccess: () => {
      setConfirmRemove(false)
      setDeleteDocuments(false)
      onRemoved?.()
    },
  })
  const requiresDocumentDeletion = connector.accessMode !== 'workspace'
  const state = getConnectorSyncState(connector)
  const actionsDisabled = disabled || sync.isPending || update.isPending || remove.isPending
  const syncRunning =
    connector.status === 'syncing' ||
    (state.syncsPerMember && connector.memberSyncStatus === 'running')
  const pauseDisabled = actionsDisabled || syncRunning

  function resetErrors() {
    sync.reset()
    update.reset()
    remove.reset()
  }

  function triggerSync() {
    if (!canEdit || !canSync || actionsDisabled || state.syncDisabled) return
    resetErrors()
    sync.mutate({ knowledgeBaseId, connectorId: connector.id })
  }

  function setRemoveOpen(open: boolean) {
    if (remove.isPending) return
    setConfirmRemove(open)
    if (!open) setDeleteDocuments(false)
  }

  const actions: ConnectorAction[] = canEdit
    ? [
        ...(canSync
          ? [
              {
                id: 'sync',
                text: state.syncLabel,
                variant: primarySync ? ('primary' as const) : undefined,
                disabled: state.syncDisabled || actionsDisabled,
                tooltip: state.syncTooltip,
                onSelect: () => triggerSync(),
              },
            ]
          : []),
        ...(onEdit
          ? [{ id: 'settings', text: 'Settings', disabled: actionsDisabled, onSelect: onEdit }]
          : []),
        {
          id: 'pause',
          text: state.canResume ? 'Resume syncing' : 'Pause syncing',
          disabled: pauseDisabled,
          tooltip: syncRunning ? 'Wait for the current sync to finish' : undefined,
          onSelect: () => {
            if (!canEdit || pauseDisabled) return
            resetErrors()
            update.mutate({
              knowledgeBaseId,
              connectorId: connector.id,
              updates: { status: state.canResume ? 'active' : 'paused' },
            })
          },
        },
        {
          id: 'delete',
          text: 'Remove connection',
          disabled: actionsDisabled,
          onSelect: () => {
            if (actionsDisabled) return
            resetErrors()
            setRemoveOpen(true)
          },
        },
      ]
    : []

  return {
    actions,
    actionsDisabled,
    canEdit,
    error: sync.error ?? update.error,
    removal: {
      open: confirmRemove,
      onOpenChange: setRemoveOpen,
      requiresDocumentDeletion,
      deleteDocuments,
      setDeleteDocuments,
      pending: remove.isPending,
      disabled: actionsDisabled,
      error: remove.error,
      /** Settles with the removal, for a dialog to hold on. A refusal stays on `removal.error`. */
      onConfirm: async () => {
        if (!canEdit || actionsDisabled) return
        try {
          await remove.mutateAsync({
            knowledgeBaseId,
            connectorId: connector.id,
            deleteDocuments: requiresDocumentDeletion || deleteDocuments,
          })
        } catch {
          return
        }
      },
    },
  }
}
