'use client'

import { useState } from 'react'
import type { MenuIcon } from '@sim/emcn'
import { CirclePause, Play, RefreshCw, Settings } from '@sim/emcn/icons'
import type { SettingsAction } from '@/components/settings/settings-header'
import { toastError } from '@/lib/api/client/error-toast'
import type { ConnectorData } from '@/lib/api/contracts/knowledge/connectors'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { getConnectorSyncState } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-sync-state'
import {
  useDeleteConnector,
  useTriggerSync,
  useUpdateConnector,
} from '@/hooks/queries/kb/connectors'
import { usePermissionConfig } from '@/hooks/use-permission-config'

export interface ConnectorActionsOptions {
  connector: ConnectorData
  knowledgeBaseId: string
  canEdit: boolean
  disabled?: boolean
  /** Why editing is paused (the connection is down): every action shows, disabled with it. */
  pausedReason?: string
  primarySync?: boolean
  onEdit?: () => void
  onRemoved?: () => void
}

export function useConnectorActions({
  connector,
  knowledgeBaseId,
  canEdit,
  disabled = false,
  pausedReason,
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
  const actionsDisabled =
    disabled || Boolean(pausedReason) || sync.isPending || update.isPending || remove.isPending
  const syncRunning =
    connector.status === 'syncing' ||
    (state.syncsPerMember && connector.memberSyncStatus === 'running')
  const pauseDisabled = actionsDisabled || syncRunning

  function triggerSync() {
    if (!canEdit || !canSync || actionsDisabled || state.syncDisabled) return
    sync.mutate(
      { knowledgeBaseId, connectorId: connector.id },
      { onError: (error) => toastError("Couldn't start the sync", error) }
    )
  }

  function setRemoveOpen(open: boolean) {
    if (remove.isPending) return
    setConfirmRemove(open)
    if (!open) setDeleteDocuments(false)
  }

  /** Every connection action carries its mark: they also render as `⋯` menu rows. */
  const actions: (SettingsAction & { icon: MenuIcon })[] = canEdit
    ? [
        ...(canSync
          ? [
              {
                id: 'sync',
                label: state.syncLabel,
                icon: RefreshCw,
                variant: primarySync ? ('primary' as const) : undefined,
                disabled: state.syncDisabled || actionsDisabled,
                disabledReason: pausedReason ?? state.syncTooltip,
                onSelect: () => triggerSync(),
              },
            ]
          : []),
        ...(onEdit
          ? [
              {
                id: 'settings',
                label: 'Settings',
                icon: Settings,
                disabled: actionsDisabled,
                disabledReason: pausedReason,
                onSelect: onEdit,
              },
            ]
          : []),
        {
          id: 'pause',
          label: state.canResume ? 'Resume syncing' : 'Pause syncing',
          icon: state.canResume ? Play : CirclePause,
          disabled: pauseDisabled,
          disabledReason:
            pausedReason ?? (syncRunning ? 'Wait for the current sync to finish' : undefined),
          onSelect: () => {
            if (!canEdit || pauseDisabled) return
            update.mutate(
              {
                knowledgeBaseId,
                connectorId: connector.id,
                updates: { status: state.canResume ? 'active' : 'paused' },
              },
              {
                onError: (error) =>
                  toastError(
                    state.canResume ? "Couldn't resume syncing" : "Couldn't pause syncing",
                    error
                  ),
              }
            )
          },
        },
        deleteAction(
          () => {
            if (actionsDisabled) return
            remove.reset()
            setRemoveOpen(true)
          },
          { label: 'Remove connection', disabled: actionsDisabled, disabledReason: pausedReason }
        ),
      ]
    : []

  return {
    actions,
    actionsDisabled,
    canEdit,
    removal: {
      open: confirmRemove,
      onOpenChange: setRemoveOpen,
      requiresDocumentDeletion,
      keptDocumentRetentionHours: connector.keptDocumentRetentionHours,
      deleteDocuments,
      setDeleteDocuments,
      pending: remove.isPending,
      disabled: actionsDisabled,
      error: remove.error,
      onConfirm: () => {
        if (!canEdit || actionsDisabled) return
        remove.mutate({
          knowledgeBaseId,
          connectorId: connector.id,
          deleteDocuments: requiresDocumentDeletion || deleteDocuments,
        })
      },
    },
  }
}

export type ConnectorActionState = ReturnType<typeof useConnectorActions>
