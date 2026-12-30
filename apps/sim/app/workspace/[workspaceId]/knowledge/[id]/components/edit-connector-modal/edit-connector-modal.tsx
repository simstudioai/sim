'use client'

import { useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalFooter,
  ChipModalHeader,
  ChipModalTabs,
  ChipSwitch,
} from '@sim/emcn'
import type { ConnectorDocumentFilter } from '@/lib/api/contracts/knowledge/connectors'
import type { ResourceScope } from '@/lib/core/resource-scope'
import { ConnectorDocuments } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-documents/connector-documents'
import { ConnectorDocumentsTabFilter } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/edit-connector-modal/connector-documents-tab'
import { ConnectorSettingsFields } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/edit-connector-modal/connector-settings-fields'
import { useConnectorSettingsForm } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/edit-connector-modal/use-connector-settings-form'
import { withBrandIcon } from '@/blocks/brand-icon'
import type { ConnectorData } from '@/hooks/queries/kb/connectors'

interface EditConnectorModalProps {
  scope?: ResourceScope
  open: boolean
  onOpenChange: (open: boolean) => void
  knowledgeBaseId: string
  isSearchIndex?: boolean
  connector: ConnectorData
}

export function EditConnectorModal({
  open,
  onOpenChange,
  knowledgeBaseId,
  isSearchIndex = false,
  connector,
  scope,
}: EditConnectorModalProps) {
  const [activeTab, setActiveTab] = useState('settings')
  const [documentFilter, setDocumentFilter] = useState<ConnectorDocumentFilter>('active')
  const form = useConnectorSettingsForm({
    scope,
    knowledgeBaseId,
    isSearchIndex,
    connector,
    onSaved: () => onOpenChange(false),
  })

  return (
    <ChipModal
      open={open}
      onOpenChange={onOpenChange}
      srTitle={`Edit ${form.displayName}`}
      size='md'
      fixedHeight
      dismissDisabled={form.saving}
    >
      <ChipModalHeader
        icon={form.icon ? withBrandIcon(form.icon) : null}
        onClose={() => onOpenChange(false)}
      >
        Edit {form.displayName}
      </ChipModalHeader>
      <ChipModalTabs className='justify-between'>
        <ChipSwitch
          className='shrink-0'
          options={[
            { value: 'settings', label: 'Settings' },
            { value: 'documents', label: 'Documents' },
          ]}
          value={activeTab}
          onChange={setActiveTab}
          aria-label='Connection views'
        />
        {activeTab === 'documents' && (
          <ConnectorDocumentsTabFilter
            knowledgeBaseId={knowledgeBaseId}
            connectorId={connector.id}
            filter={documentFilter}
            onFilterChange={setDocumentFilter}
          />
        )}
      </ChipModalTabs>
      <ChipModalBody>
        {activeTab === 'settings' ? (
          <ConnectorSettingsFields {...form.fieldsProps} />
        ) : (
          <div className='px-2'>
            <ConnectorDocuments
              knowledgeBaseId={knowledgeBaseId}
              connectorId={connector.id}
              filter={documentFilter}
            />
          </div>
        )}
      </ChipModalBody>
      {activeTab === 'settings' && (
        <ChipModalFooter
          onCancel={() => onOpenChange(false)}
          secondaryActions={
            form.docsUrl
              ? [
                  {
                    label: 'Setup guide',
                    onClick: () => window.open(form.docsUrl, '_blank', 'noopener,noreferrer'),
                  },
                ]
              : undefined
          }
          primaryAction={{
            label: form.saving ? 'Saving…' : 'Save',
            onClick: form.save,
            disabled: !form.canSave,
            disabledReason: form.saveBlockedReason,
          }}
        />
      )}
    </ChipModal>
  )
}
