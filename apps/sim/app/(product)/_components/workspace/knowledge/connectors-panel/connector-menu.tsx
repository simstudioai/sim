'use client'

import type { IconName } from '@sim/emcn/icon'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { FailureNotice } from '@sim/emcn/status'
import { ConnectorRemoveDialog } from '@/app/(product)/_components/workspace/knowledge/connector-remove-dialog/connector-remove-dialog'
import {
  type ConnectorData,
  getConnectorSyncState,
  useConnectorActions,
} from '@/app/(product)/_lib/data/knowledge/connectors'

interface ConnectorMenuProps {
  connector: ConnectorData
  name: string
  knowledgeBaseId: string
}

/**
 * A connector's commands, on its row and beside its tabs: Sync now, Pause or Resume, and Remove,
 * which asks what happens to the synced documents first.
 */
export function ConnectorMenu({ connector, name, knowledgeBaseId }: ConnectorMenuProps) {
  const { actions, removal, error } = useConnectorActions({
    connector,
    knowledgeBaseId,
    canEdit: true,
  })
  const icons: Record<string, IconName> = {
    sync: 'I065',
    pause: getConnectorSyncState(connector).canResume ? 'play' : 'pause',
    delete: 'trash',
  }
  return (
    <>
      <Menu
        label='Connector options'
        icon='I108'
        actions={actions.map(
          (action): MenuAction => ({
            id: action.id,
            label: action.text,
            icon: icons[action.id],
            disabled: action.disabled,
            disabledReason: action.tooltip,
            destructive: action.id === 'delete',
            separatorBefore: action.id === 'delete',
            onSelect: action.onSelect,
          })
        )}
      />
      {error && <FailureNotice message={error.message} />}
      <ConnectorRemoveDialog connector={connector} name={name} removal={removal} />
    </>
  )
}
