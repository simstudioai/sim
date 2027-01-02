'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow, ChipCopyInput, EmptyLine } from '@sim/emcn'
import { ArrowUpRight } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { QueryLoadError } from '@/components/resource-states'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsField } from '@/components/settings/settings-field'
import { BUSY_DISABLED_REASON, type SettingsAction, type SettingsBackAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsSection } from '@/components/settings/settings-section'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import {
  isBlockingQueryError,
  isNotFoundRead,
  isRefusedReadError,
  readableData,
} from '@/lib/api/client/errors'
import type { ConnectorData, ConnectorDetailData } from '@/lib/api/contracts/knowledge/connectors'
import type { ResourceScope } from '@/lib/core/resource-scope'
import { describeSearchSource } from '@/lib/knowledge/connectors/source-identity'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { ConnectorSettingsFields } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-settings/connector-settings-fields'
import { useConnectorSettingsForm } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-settings/use-connector-settings-form'
import { ConnectorActionFeedback } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-actions'
import { getConnectorSyncState } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/connector-sync-state'
import { useConnectorActions } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connectors-section/use-connector-actions'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import {
  isConnectorSyncingOrPending,
  useConnectorDetail,
  useSearchIndex,
} from '@/hooks/queries/kb/connectors'
import { useSearchIntegrations } from '@/hooks/queries/search-integrations'
import { useOAuthReturnForKBConnectors } from '@/hooks/use-oauth-return'

interface OrganizationSourceDetailProps {
  connectorId: string
}

export function OrganizationSourceDetail({ connectorId }: OrganizationSourceDetailProps) {
  const { organization, viewer } = useOrganizationContext()
  const router = useRouter()
  const scope: ResourceScope = { kind: 'organization', organizationId: organization.id }
  const backHref = organizationRoutes(organization.id).settingsSection('integrations')
  const index = useSearchIndex(scope, { enabled: viewer.isAdmin })
  const knowledgeBaseId = viewer.isAdmin ? (index.data?.knowledgeBaseId ?? undefined) : undefined
  const detail = useConnectorDetail(knowledgeBaseId, connectorId)
  const back = { onSelect: () => leaveToSettingsPage(router, backHref) }

  const blockingQuery = [index, detail].find((query) => isBlockingQueryError(query))
  const failedQuery = blockingQuery ?? (index.isError ? index : detail.isError ? detail : null)
  const hasCanonicalDetail = Boolean(
    detail.data &&
    !detail.isPlaceholderData &&
    detail.data.id === connectorId &&
    detail.data.knowledgeBaseId === knowledgeBaseId
  )
  if (failedQuery && (!hasCanonicalDetail || blockingQuery))
    return (
      <SettingsPanel back={back} title='Connection'>
        {isNotFoundRead(failedQuery) ? (
          <EmptyLine>Connection not found</EmptyLine>
        ) : (
          <QueryLoadError query={failedQuery} fallback="Couldn't load connection" />
        )}
      </SettingsPanel>
    )
  if (!index.isPending && !knowledgeBaseId)
    return (
      <SettingsPanel back={back} title='Connection'>
        <EmptyLine>Connection not found</EmptyLine>
      </SettingsPanel>
    )
  if (
    !detail.data ||
    detail.isPlaceholderData ||
    detail.data.id !== connectorId ||
    detail.data.knowledgeBaseId !== knowledgeBaseId
  )
    return <SettingsPanel back={back} title='Connection' />
  if (
    detail.data.accessMode === 'members' &&
    !(detail.data.connectorType === 'github' && detail.data.sourceConfig.githubRepositoryId)
  )
    return (
      <SettingsPanel back={back} title='Member accounts'>
        <EmptyLine>Members search all content their connected accounts can access</EmptyLine>
      </SettingsPanel>
    )
  return (
    <SourceDetailContent
      key={`${organization.id}:${connectorId}`}
      connector={detail.data}
      scope={scope}
      backHref={organizationRoutes(organization.id).searchProvider(detail.data.connectorType)}
      queryError={
        failedQuery ? (
          <QueryLoadError query={failedQuery} fallback="Couldn't refresh connection" />
        ) : undefined
      }
    />
  )
}

interface SourceDetailContentProps {
  connector: ConnectorDetailData
  scope: ResourceScope
  backHref: string
  queryError?: ReactNode
}

function SourceDetailContent({ connector, scope, backHref, queryError }: SourceDetailContentProps) {
  useOAuthReturnForKBConnectors(
    connector.knowledgeBaseId,
    undefined,
    connector.connectorType,
    scope,
    connector.id
  )
  const { organization } = useOrganizationContext()
  const integrations = useSearchIntegrations(organization.id)
  const router = useRouter()
  const meta = CONNECTOR_META_REGISTRY[connector.connectorType]
  const title = meta
    ? describeSearchSource(meta, connector.sourceConfig) || meta.name
    : 'Connection'
  const { effectiveStatus } = getConnectorSyncState(connector)
  const status =
    effectiveStatus === 'paused'
      ? 'Search paused'
      : effectiveStatus === 'disabled'
        ? 'Search disabled'
        : undefined
  const description =
    [title === meta?.name ? undefined : meta?.name, status].filter(Boolean).join(' · ') || undefined
  const onBack = () => leaveToSettingsPage(router, backHref)
  const onRemoved = () =>
    router.replace(organizationRoutes(organization.id).settingsSection('integrations'))
  if (integrations.isError && isRefusedReadError(integrations.error))
    return (
      <SettingsPanel back={{ onSelect: onBack }} title='Connection'>
        <QueryLoadError query={integrations} fallback="Couldn't load integration status" />
      </SettingsPanel>
    )
  const integrationsData = readableData(integrations)
  const integrationFeedback = (
    <>
      {queryError}
      {integrations.error && (
        <QueryLoadError query={integrations} fallback="Couldn't load integration status" />
      )}
      {integrationsData?.find((item) => item.connectorType === connector.connectorType)
        ?.approved === false && (
        <ActivityRow
          readOnly
          flush
          title={`${meta?.name ?? 'This integration'} is deactivated`}
          detail='Its content is unavailable in Search, Assistant, and MCP'
        />
      )}
    </>
  )
  return (
    <SourceSettingsEditor
      key={connector.id}
      connector={connector}
      scope={scope}
      title={title}
      description={description}
      queryError={integrationFeedback}
      onBack={onBack}
      onRemoved={onRemoved}
    />
  )
}

interface SourcePanelProps {
  connector: ConnectorData
  back: SettingsBackAction
  title: string
  meta?: string
  /** The source's setup guide, opened from a header action. */
  docsUrl?: string
  actions?: SettingsAction[]
  /** Why Sync, Pause and Remove are unavailable, if they are: an unsaved or saving form. */
  lifecycleDisabledReason?: string
  onRemoved: () => void
  children: ReactNode
}

function SourcePanel({
  connector,
  docsUrl,
  actions,
  lifecycleDisabledReason,
  onRemoved,
  children,
  ...panel
}: SourcePanelProps) {
  const lifecycle = useConnectorActions({
    connector,
    knowledgeBaseId: connector.knowledgeBaseId,
    canEdit: true,
    disabledReason: lifecycleDisabledReason,
    onRemoved,
  })
  return (
    <SettingsPanel
      {...panel}
      actions={[
        ...lifecycle.actions
          .filter((action) => action.id !== 'sync')
          .map((action) =>
            action.id === 'pause'
              ? {
                  ...action,
                  label: connector.status === 'paused' ? 'Resume search' : 'Pause search',
                }
              : action
          ),
        ...(docsUrl
          ? [
              {
                id: 'setup-guide',
                label: 'Setup guide',
                icon: ArrowUpRight,
                onSelect: () => window.open(docsUrl, '_blank', 'noopener,noreferrer'),
              },
            ]
          : []),
        ...(actions ?? []),
      ]}
    >
      <ConnectorActionFeedback state={lifecycle} />
      {children}
    </SettingsPanel>
  )
}

interface SourceSettingsEditorProps {
  connector: ConnectorData
  scope: ResourceScope
  title: string
  description?: string
  queryError?: ReactNode
  onBack: () => void
  onRemoved: () => void
}

function SourceSettingsEditor(props: SourceSettingsEditorProps) {
  const [draft, setDraft] = useState({ connector: props.connector, revision: 0 })
  const reset = (connector: ConnectorData) =>
    setDraft((previous) => ({ connector, revision: previous.revision + 1 }))
  return (
    <SourceSettingsForm
      key={draft.revision}
      {...props}
      baseline={draft.connector}
      onSaved={reset}
      onDiscard={() => reset(props.connector)}
    />
  )
}

interface SourceSettingsFormProps extends SourceSettingsEditorProps {
  baseline: ConnectorData
  onSaved: (connector: ConnectorData) => void
  onDiscard: () => void
}

function SourceSettingsForm({
  connector,
  baseline,
  scope,
  title,
  description,
  queryError,
  onBack,
  onRemoved,
  onSaved,
  onDiscard,
}: SourceSettingsFormProps) {
  const form = useConnectorSettingsForm({
    connector: baseline,
    syncing: isConnectorSyncingOrPending(connector),
    scope,
    knowledgeBaseId: connector.knowledgeBaseId,
    isSearchIndex: true,
    onSaved,
  })
  useSettingsUnsavedGuard({
    isDirty: form.dirty,
    navigationBlocked: form.saving,
    onDiscard,
  })
  return (
    <SourcePanel
      connector={connector}
      back={{ onSelect: onBack }}
      title={title}
      meta={description}
      docsUrl={form.docsUrl}
      lifecycleDisabledReason={
        form.saving
          ? BUSY_DISABLED_REASON
          : form.dirty
            ? 'Save or discard changes first'
            : undefined
      }
      onRemoved={onRemoved}
      actions={saveDiscardActions({
        dirty: form.dirty,
        saving: form.saving,
        saveDisabled: !form.canSave,
        saveDisabledReason: form.saveBlockedReason,
        onSave: form.save,
        onDiscard,
      })}
    >
      {queryError}
      <SettingsSection label='Sync'>
        <div className='flex flex-col gap-4'>
          {connector.connectorType === 'gitlab' && (
            <p className='text-caption text-pretty text-[var(--text-muted)]'>
              Tokens without admin access need the CSV mappings below
            </p>
          )}
          <ConnectorSettingsFields {...form.fieldsProps} />
        </div>
        <SettingsField label='Source ID'>
          <ChipCopyInput value={connector.id} aria-label='Source ID' copyLabel='Copy source ID' />
        </SettingsField>
      </SettingsSection>
    </SourcePanel>
  )
}
