'use client'

import { type ReactNode, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Checkbox } from '@sim/emcn/checkbox'
import { EmptyState } from '@sim/emcn/empty-state'
import { CopyField } from '@sim/emcn/field/value-fields'
import { Menu } from '@sim/emcn/menu'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import { ConnectorSettingsFields } from '@/app/(product)/_components/connector-settings-fields/connector-settings-fields'
import { SettingsSaveBar } from '@/app/(product)/_components/settings-parts/save-bar'
import {
  ActionRow,
  DetailHeader,
  FieldStack,
  Muted,
  SectionStack,
} from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import {
  CONNECTOR_META_REGISTRY,
  describeSearchSource,
  getConnectorSyncState,
  useConnectorActions,
  useConnectorSettingsForm,
  useOAuthReturnForKBConnectors,
  useOrganizationConnectorScope,
} from '@/app/(product)/_lib/data/knowledge/connectors'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import {
  type ConnectorData,
  type ConnectorDetailData,
  type ResourceScope,
  useSourceConnection,
  useSourceIntegrationStatus,
} from '@/app/(product)/_lib/data/search-sources'
import { requestSettingsLeave } from '@/app/(product)/_lib/data/settings-guard'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { ExternalLink } from '@/app/(product)/o/[organizationId]/settings/_components/section-parts/external-link'
import { sourceTypeMeta } from '@/app/(product)/o/[organizationId]/settings/_components/sections/integrations/model'

type OrganizationScope = Extract<ResourceScope, { kind: 'organization' }>

interface SourceDetailProps {
  connectorId: string
}

export function SourceDetail({ connectorId }: SourceDetailProps) {
  const { organization, viewer } = useOrganization()
  const surface = useSurfaceScope()
  const router = useRouter()
  const scope: OrganizationScope = { kind: 'organization', organizationId: organization.id }
  const backHref = surfaceHref(surface, '/settings/integrations')
  const { knowledgeBaseId, indexPending, connector, syncing, failure } = useSourceConnection(
    scope,
    connectorId,
    viewer.isAdmin
  )
  const shell = (title: string, children: ReactNode) => (
    <SectionStack>
      <DetailHeader backLabel='Sources' onBack={() => router.push(backHref)} title={title} />
      {children}
    </SectionStack>
  )

  if (!viewer.isAdmin)
    return shell('Connection', <EmptyState title='Only organization admins can manage sources' />)
  if (failure?.blocking)
    return shell(
      'Connection',
      failure.gone ? (
        <EmptyState title='This connection is no longer available' />
      ) : (
        <FailureNotice
          message={getErrorMessage(failure.error, 'Failed to load connection')}
          retrying={failure.retrying}
          onRetry={failure.retry}
        />
      )
    )
  if (!indexPending && !knowledgeBaseId)
    return shell('Connection', <EmptyState title='This connection is no longer available' />)
  if (!connector) return shell('Connection', null)
  if (
    connector.accessMode === 'members' &&
    !(
      sourceTypeMeta(connector.connectorType).appInstallation &&
      connector.sourceConfig.githubRepositoryId
    )
  )
    return shell(
      'Member accounts',
      <>
        <Muted>
          Members search all content their connected accounts can access. Manage this integration’s
          account mode in Sources
        </Muted>
        <ActionRow>
          <Button width='full' href={backHref}>
            Manage sources
          </Button>
        </ActionRow>
      </>
    )
  return (
    <SourceDetailContent
      key={`${organization.id}:${connectorId}`}
      connector={connector}
      syncing={syncing}
      scope={scope}
      backHref={surfaceHref(
        surface,
        `/settings/integrations/providers/${encodeURIComponent(connector.connectorType)}`
      )}
      backText={CONNECTOR_META_REGISTRY[connector.connectorType]?.name ?? 'Integration'}
      queryError={
        failure ? (
          <FailureNotice
            message={getErrorMessage(failure.error, 'Failed to refresh connection')}
            retrying={failure.retrying}
            onRetry={failure.retry}
          />
        ) : undefined
      }
    />
  )
}

interface SourceDetailContentProps {
  connector: ConnectorDetailData
  syncing: boolean
  scope: OrganizationScope
  backHref: string
  backText: string
  queryError?: ReactNode
}

function SourceDetailContent({
  connector,
  syncing,
  scope,
  backHref,
  backText,
  queryError,
}: SourceDetailContentProps) {
  useOAuthReturnForKBConnectors(
    connector.knowledgeBaseId,
    undefined,
    connector.connectorType,
    scope,
    connector.id
  )
  const { organization } = useOrganization()
  const surface = useSurfaceScope()
  const integration = useSourceIntegrationStatus(organization.id, connector.connectorType)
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
  const onBack = () => router.push(backHref)
  const onRemoved = () => router.replace(surfaceHref(surface, '/settings/integrations'))
  const integrationFailure = integration.failure && (
    <FailureNotice
      message={integration.failure.message}
      retrying={integration.failure.retrying}
      onRetry={integration.failure.retry}
    />
  )
  if (integration.accessDenied)
    return (
      <SectionStack>
        <DetailHeader backLabel={backText} onBack={onBack} title='Connection' />
        {integrationFailure}
      </SectionStack>
    )
  return (
    <SourceSettingsEditor
      key={connector.id}
      connector={connector}
      syncing={syncing}
      scope={scope}
      title={title}
      description={description}
      queryError={
        <>
          {queryError}
          {integrationFailure}
          {integration.deactivated && (
            <InlineNotice
              intent='warning'
              title={`${meta?.name ?? 'This integration'} is deactivated`}
              message='Its content is unavailable in Search, Assistant, and MCP.'
            />
          )}
        </>
      }
      backText={backText}
      onBack={onBack}
      onRemoved={onRemoved}
    />
  )
}

interface SourceSettingsEditorProps {
  connector: ConnectorData
  syncing: boolean
  scope: OrganizationScope
  title: string
  description?: string
  queryError?: ReactNode
  backText: string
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
      connector={props.connector}
      syncing={props.syncing}
      scope={props.scope}
      title={props.title}
      description={props.description}
      queryError={props.queryError}
      backText={props.backText}
      onBack={props.onBack}
      onRemoved={props.onRemoved}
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
  syncing,
  baseline,
  scope,
  title,
  description,
  queryError,
  backText,
  onBack,
  onRemoved,
  onSaved,
  onDiscard,
}: SourceSettingsFormProps) {
  const form = useConnectorSettingsForm({
    connectorScope: useOrganizationConnectorScope(scope),
    connector: baseline,
    syncing,
    knowledgeBaseId: connector.knowledgeBaseId,
    isSearchIndex: true,
    onSaved,
  })
  const [saveError, setSaveError] = useState<string | null>(null)
  const save = () => {
    setSaveError(null)
    form.save().catch((failure: unknown) => {
      if (toError(failure).name !== 'AbortError')
        setSaveError(getErrorMessage(failure, 'Could not save this source.'))
    })
  }
  const lifecycle = useConnectorActions({
    connector,
    knowledgeBaseId: connector.knowledgeBaseId,
    canEdit: true,
    disabled: form.dirty || form.saving,
    primarySync: false,
    onRemoved,
  })
  const { removal } = lifecycle
  const menu = lifecycle.actions
    .filter((action) => action.id !== 'sync')
    .map((action) => ({
      id: action.id ?? action.text,
      label: `${
        action.id === 'pause'
          ? connector.status === 'paused'
            ? 'Resume search'
            : 'Pause search'
          : action.text
      }${action.disabled && action.tooltip ? ` (${action.tooltip})` : ''}`,
      disabled: action.disabled,
      destructive: action.id === 'delete',
      separatorBefore: action.id === 'delete',
      onSelect: action.onSelect,
    }))
  return (
    <SectionStack>
      <DetailHeader
        backLabel={backText}
        onBack={() => requestSettingsLeave(onBack)}
        title={title}
        description={description}
      >
        {form.docsUrl && <ExternalLink href={form.docsUrl} label='Docs' />}
        <Menu label='Connection actions' icon='I108' actions={menu} />
      </DetailHeader>
      {lifecycle.error && <FailureNotice message={lifecycle.error.message} />}
      {queryError}
      <SettingsSection title='Connection'>
        {connector.connectorType === 'gitlab' && (
          <SettingsRow
            label='Organization-managed GitLab'
            description='Admin tokens check current permissions; other tokens use the CSV mappings below'
          />
        )}
        <FieldStack>
          <CopyField label='Source ID' value={connector.id} />
          <ConnectorSettingsFields form={form} />
          {saveError && <InlineNotice intent='danger' message={saveError} />}
        </FieldStack>
      </SettingsSection>
      <SettingsSaveBar
        dirty={form.dirty}
        saving={form.saving}
        blocked={!form.canSave}
        blockedReason={form.saveBlockedReason}
        onSave={save}
        onDiscard={onDiscard}
      />
      <AlertDialog
        target={removal.open}
        onClose={() => removal.onOpenChange(false)}
        title={`Remove ${title}`}
        description={
          removal.requiresDocumentDeletion
            ? 'Future syncs stop and its synced documents are deleted from Sim'
            : 'Future syncs stop. Synced documents remain unless you delete them below'
        }
        confirmLabel='Remove'
        pendingLabel='Removing…'
        confirmDisabled={removal.disabled}
        pending={removal.pending}
        onConfirm={async () => {
          await removal.onConfirm()
          return false
        }}
      >
        {!removal.requiresDocumentDeletion && (
          <Checkbox
            label='Also delete synced documents'
            checked={removal.deleteDocuments}
            disabled={removal.pending}
            onCheckedChange={(checked) => removal.setDeleteDocuments(checked)}
          />
        )}
        {removal.error && <InlineNotice intent='danger' message={removal.error.message} />}
      </AlertDialog>
    </SectionStack>
  )
}
