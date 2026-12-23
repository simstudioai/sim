'use client'

import { useRef, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { SidePanel, SidePanelNote } from '@sim/emcn/side-panel'
import { StatusText } from '@sim/emcn/status'
import { Tabs } from '@sim/emcn/tabs'
import { getErrorMessage } from '@sim/utils/errors'
import { toast } from '@/lib/toast/sink'
import { ConnectorSettingsFields } from '@/app/(product)/_components/connector-settings-fields/connector-settings-fields'
import { useNotificationTrayClearance } from '@/app/(product)/_components/notification-tray/tray-clearance'
import { DirectoryBack } from '@/app/(product)/_components/resource-directory/resource-directory'
import { ConnectorDocuments } from '@/app/(product)/_components/workspace/knowledge/connector-documents/connector-documents'
import { ConnectorHistory } from '@/app/(product)/_components/workspace/knowledge/connector-history/connector-history'
import {
  ConnectorRecovery,
  MemberEnrollment,
} from '@/app/(product)/_components/workspace/knowledge/connector-recovery/connector-recovery'
import { ConnectorMenu } from '@/app/(product)/_components/workspace/knowledge/connectors-panel/connector-menu'
import {
  connectorSchedule,
  connectorState,
} from '@/app/(product)/_components/workspace/knowledge/connectors-panel/model'
import { CONNECTORS_PANEL_WIDTH_KEY } from '@/app/(product)/_components/workspace/knowledge/connectors-panel/panel-width'
import { useMinuteClock } from '@/app/(product)/_lib/data/clock'
import {
  type ConnectorData,
  useConnectorSettingsForm,
  useWorkspaceConnectorScope,
} from '@/app/(product)/_lib/data/knowledge/connectors'

const TABS = ['settings', 'documents', 'history'] as const

interface ConnectorDetailsProps {
  workspaceId: string
  knowledgeBaseId: string
  isSearchIndex: boolean
  connector: ConnectorData
  canEdit: boolean
  /** Returns to the list of connectors. */
  onBack: () => void
  onClose: () => void
}

/**
 * One connector in the connectors panel: where its sync stands, whatever stops it and how to fix
 * that, then its settings, the documents it synced and its sync history as tabs, its commands
 * beside them. Saving its settings returns to the list.
 */
export function ConnectorDetails({
  workspaceId,
  knowledgeBaseId,
  isSearchIndex,
  connector,
  canEdit,
  onBack,
  onClose,
}: ConnectorDetailsProps) {
  const [tab, setTab] = useState<(typeof TABS)[number]>('settings')
  const footer = useRef<HTMLElement>(null)
  const form = useConnectorSettingsForm({
    connectorScope: useWorkspaceConnectorScope(workspaceId),
    knowledgeBaseId,
    isSearchIndex,
    connector,
    onSaved: () => {},
  })
  const editing = canEdit && tab === 'settings'
  useNotificationTrayClearance(footer, editing)
  const name = form.connectorConfig?.name ?? connector.connectorType
  const now = useMinuteClock()
  const state = connectorState(connector, now)
  const facts = state.reason ? [state.reason] : connectorSchedule(connector, now)

  async function save() {
    try {
      if (!(await form.save())) return
      toast.success(`Updated "${name}"`)
      /** The footer is gone once the viewer has moved on, and a late save must not move them back. */
      if (footer.current) onBack()
    } catch (failure) {
      toast.error(getErrorMessage(failure, 'Could not save this connector'))
    }
  }

  return (
    <SidePanel
      title={name}
      width='rail'
      storageKey={CONNECTORS_PANEL_WIDTH_KEY}
      back={<DirectoryBack onBack={onBack} />}
      onClose={onClose}
      footerRef={footer}
      footer={
        editing && (
          <>
            {form.docsUrl && (
              <Button iconLeft='I082' href={form.docsUrl}>
                Setup guide
              </Button>
            )}
            <Button disabled={form.saving} onClick={onBack}>
              Cancel
            </Button>
            <Button
              variant='primary'
              disabled={!form.canSave}
              disabledReason={form.saveBlockedReason}
              onClick={() => void save()}
            >
              {form.saving ? 'Saving…' : 'Save'}
            </Button>
          </>
        )
      }
    >
      <SidePanelNote>
        <StatusText label={state.label} intent={state.intent} />
        {facts.map((fact) => ` · ${fact}`)}
      </SidePanelNote>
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
        onOpenSettings={tab === 'settings' ? undefined : () => setTab('settings')}
      />
      <Tabs
        label='Connector views'
        current={tab}
        onSelect={(id) => {
          const next = TABS.find((item) => item === id)
          if (next) setTab(next)
        }}
        actions={
          canEdit && (
            <ConnectorMenu connector={connector} name={name} knowledgeBaseId={knowledgeBaseId} />
          )
        }
        items={[
          {
            id: 'settings',
            label: 'Settings',
            content: <ConnectorSettingsFields form={form} disabled={!canEdit} />,
          },
          {
            id: 'documents',
            label: 'Documents',
            content: (
              <ConnectorDocuments
                knowledgeBaseId={knowledgeBaseId}
                connectorId={connector.id}
                canEdit={canEdit}
              />
            ),
          },
          {
            id: 'history',
            label: 'History',
            content: <ConnectorHistory knowledgeBaseId={knowledgeBaseId} connector={connector} />,
          },
        ]}
      />
    </SidePanel>
  )
}
