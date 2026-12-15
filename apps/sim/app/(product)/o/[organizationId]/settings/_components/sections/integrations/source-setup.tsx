'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { InlineNotice } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import {
  ConnectorSetupDialogs,
  ConnectorSetupFields,
} from '@/app/(product)/_components/connector-setup-fields/connector-setup-fields'
import { GitLabDiscoveryProgress } from '@/app/(product)/_components/gitlab-permissions/gitlab-permissions'
import {
  ActionRow,
  DetailHeader,
  FieldStack,
  FormFieldset,
  Muted,
  SectionStack,
} from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import {
  type ConnectorSetupScope,
  useAddConnectorForm,
} from '@/app/(product)/_lib/data/knowledge/connectors'
import type { ConnectorData } from '@/app/(product)/_lib/data/search-sources'

interface SourceSetupFormProps {
  /** The organization's Search scope with the viewer's group policy, built once by the host. */
  connectorScope: ConnectorSetupScope
  knowledgeBaseId: string
  connectorType: string
  accessMode: 'members' | 'admin'
  draftKey: string
  backLabel: string
  onClose: () => void
  onCreated: (connectorType: string, connector: ConnectorData) => void
}

/** A new Search connection, on a page so its credential dialogs have nothing to fight for focus. */
export function SourceSetupForm({
  connectorScope,
  knowledgeBaseId,
  connectorType,
  accessMode,
  draftKey,
  backLabel,
  onClose,
  onCreated,
}: SourceSetupFormProps) {
  const form = useAddConnectorForm({
    connectorScope,
    knowledgeBaseId,
    isSearchIndex: true,
    initialConnectorType: connectorType,
    lockedAccessMode: accessMode,
    setupDraftKey: draftKey,
    onClose,
  })
  const [error, setError] = useState<string | null>(null)
  if (!form.connectorConfig) return null
  const creating = form.creating
  const submit = () => {
    setError(null)
    form.submit().then(
      (connector) => {
        if (!connector) return
        form.close()
        onCreated(connectorType, connector)
      },
      (failure: unknown) => setError(getErrorMessage(failure, 'Could not add this source.'))
    )
  }
  return (
    <SectionStack>
      <DetailHeader
        backLabel={backLabel}
        onBack={() => {
          if (!creating) form.close()
        }}
        title={form.title}
      >
        {form.docsUrl && (
          <Button size='sm' href={form.docsUrl}>
            Setup guide
          </Button>
        )}
      </DetailHeader>
      <FormFieldset disabled={creating}>
        <SettingsSection title='Connection'>
          <FieldStack>
            <ConnectorSetupFields form={form} />
            {(error || form.lockedUnavailable) && (
              <InlineNotice
                intent='danger'
                message={error ?? 'This connection method is not available in this organization.'}
              />
            )}
          </FieldStack>
        </SettingsSection>
        {!form.slackSetupRequired && (
          <ActionRow>
            <Button variant='primary' disabled={!form.canSubmit || creating} onClick={submit}>
              {creating ? 'Adding…' : (form.searchLabels?.add ?? 'Add source')}
            </Button>
            {!form.canSubmit && <Muted>Complete the required fields to continue.</Muted>}
          </ActionRow>
        )}
      </FormFieldset>
      <GitLabDiscoveryProgress wait={form.gitlabPermissions.discovery} />
      <ConnectorSetupDialogs form={form} />
    </SectionStack>
  )
}
