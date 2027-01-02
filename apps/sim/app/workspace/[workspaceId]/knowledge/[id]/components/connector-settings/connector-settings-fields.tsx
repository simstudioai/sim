'use client'

import { useMemo, useState } from 'react'
import {
  BUSY_DISABLED_REASON,
  Chip,
  ChipCombobox,
  ChipDropdown,
  ChipModalError,
  ChipModalField,
  type ComboboxOption,
} from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { QueryLoadError } from '@/components/resource-states'
import { readableData } from '@/lib/api/client/errors'
import type { ConnectorAccessMode } from '@/lib/api/contracts/knowledge/connectors'
import { type ResourceScope, resourceScopeFields } from '@/lib/core/resource-scope'
import { asServiceAccountProviderId } from '@/lib/credentials/service-account-provider-ids'
import type {
  SourceSelectionLabel,
  SourceSelectionLabels,
} from '@/lib/knowledge/connectors/source-identity'
import { liveSearchSourceMeta } from '@/lib/knowledge/connectors/source-settings'
import {
  getProviderIdFromServiceId,
  getServiceAccountProviderForProviderId,
  type OAuthProvider,
} from '@/lib/oauth'
import { GITHUB_INSTALLATION_PROVIDER_ID } from '@/lib/oauth/github-installation-types'
import {
  ConnectServiceAccountModal,
  useServiceAccountConnectTarget,
} from '@/app/workspace/[workspaceId]/integrations/components/connect-service-account-modal'
import { derivedAclCapFieldIds } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-access-field/connector-access'
import {
  ConnectorAccessField,
  type ConnectorAccessSelection,
  ConnectorContentCredentialField,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-access-field/connector-access-field'
import { ConnectorConfigFields } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-config-fields'
import {
  connectorSyncFrequencyHint,
  SYNC_INTERVALS,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/components/consts'
import type {
  ConfigFieldMap,
  ConfigFieldValue,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/hooks/use-connector-config-fields'
import { getConnectorCredentialService, isConnectorCredentialTypeAllowed } from '@/connectors/auth'
import { GitHubInstallationConnectionField } from '@/connectors/github/installation-connection-field'
import {
  GitLabPermissionTabs,
  GitLabPermissionUploads,
} from '@/connectors/gitlab/permission-config/fields'
import type { GitLabPermissionForm } from '@/connectors/gitlab/permission-config/use-permission-form'
import type { ConnectorConfigField, ConnectorMeta } from '@/connectors/types'
import { useOAuthCredentials } from '@/hooks/queries/oauth/credentials'
import { useCredentialRefreshTriggers } from '@/hooks/use-credential-refresh-triggers'
import { useGitHubInstallationSetup } from '@/hooks/use-github-installation-setup'

const SWITCH_NOTICE: Record<ConnectorAccessMode, string> = {
  workspace: 'All workspace members can read every synced document after the next sync',
  members:
    'Teammates are asked to connect their accounts. Each sees documents after their next sync. Item limits are removed',
  admin: 'Documents appear after the next sync updates their permissions. Item limits are removed',
}

const ADMIN_ONLY_REASON = 'Only admins can change the connection'

export interface ConnectorSettingsFieldsProps {
  gitlabPermissions?: GitLabPermissionForm
  availability: {
    error: Error | null
    isFetching: boolean
    isReady: boolean
    refetch: () => unknown
  }
  isSearchIndex: boolean
  usesGitHubInstallation?: boolean
  connectorConfig: ConnectorMeta | null
  selectionLabels: SourceSelectionLabels
  sourceConfig: ConfigFieldMap
  credentialId: string | null
  canonicalGroups: Map<string, ConnectorConfigField[]>
  canonicalModes: Record<string, 'basic' | 'advanced'>
  onToggleCanonicalMode: (canonicalId: string) => void
  onFieldChange: (
    fieldId: string,
    value: ConfigFieldValue,
    selectedOptions?: SourceSelectionLabel[]
  ) => void
  isFieldVisible: (field: ConnectorConfigField) => boolean
  syncInterval: number
  setSyncInterval: (v: number) => void
  hasMaxAccess: boolean
  isSaving: boolean
  error: string | null
  saveBlockedReason?: string
  access: ConnectorAccessSelection
  onAccessChange: (access: ConnectorAccessSelection) => void
  canAdmin: boolean
  showAccessField: boolean
  allowMembers: boolean
  allowAdmin: boolean
  allowWorkspace: boolean
  canReenableMemberSync: boolean
  accessDirty: boolean
  accessModeChanged: boolean
  accessComplete: boolean
  accessSetupHint?: string
  isSwitchingAccess: boolean
  onApplyAccess: () => void
  onResetAccess: () => void
  scope: ResourceScope
  needsWorkspaceCredential: boolean
  workspaceCredentialId: string | null
  contentCredentialId: string | null
  onContentCredentialChange: (credentialId: string | null) => void
  onWorkspaceCredentialChange: (credentialId: string) => void
}

export function ConnectorSettingsFields({
  gitlabPermissions,
  availability,
  isSearchIndex,
  usesGitHubInstallation = false,
  connectorConfig: originalConfig,
  sourceConfig,
  selectionLabels,
  credentialId,
  canonicalGroups,
  canonicalModes,
  onToggleCanonicalMode,
  onFieldChange,
  isFieldVisible,
  syncInterval,
  setSyncInterval,
  hasMaxAccess,
  isSaving,
  error,
  saveBlockedReason,
  access,
  onAccessChange,
  canAdmin,
  showAccessField,
  allowMembers,
  allowAdmin,
  allowWorkspace,
  canReenableMemberSync,
  accessDirty,
  accessModeChanged,
  accessComplete,
  accessSetupHint,
  isSwitchingAccess,
  onApplyAccess,
  onResetAccess,
  scope,
  needsWorkspaceCredential,
  workspaceCredentialId,
  contentCredentialId,
  onContentCredentialChange,
  onWorkspaceCredentialChange,
}: ConnectorSettingsFieldsProps) {
  const liveSearch = isSearchIndex
  const connectorConfig = liveSearchSourceMeta(originalConfig, Boolean(liveSearch), {
    githubInstallation: usesGitHubInstallation && scope.kind === 'organization',
  })
  const credentialServiceId = connectorConfig
    ? getConnectorCredentialService(connectorConfig.auth)
    : undefined
  const providerId = credentialServiceId
    ? (getProviderIdFromServiceId(credentialServiceId) as OAuthProvider)
    : null
  const savedCredentialConfig =
    connectorConfig?.auth.mode === 'apiKey' ? connectorConfig.auth.savedCredential : undefined
  const syncsPerMember = access.accessMode === 'members'
  const accessBlockedReason = accessSetupHint ?? 'Finish connection setup first'
  const isGitHubInstallationSource =
    usesGitHubInstallation &&
    isSearchIndex &&
    scope.kind === 'organization' &&
    connectorConfig?.id === 'github' &&
    syncsPerMember
  const requiresServiceAccount = Boolean(
    connectorConfig &&
    !isConnectorCredentialTypeAllowed(connectorConfig.auth, access.accessMode, 'oauth')
  )
  const serviceAccountProviderId = providerId
    ? getServiceAccountProviderForProviderId(providerId)
    : undefined
  const serviceAccountTarget = useServiceAccountConnectTarget({
    serviceAccountProviderId:
      isSearchIndex || requiresServiceAccount || savedCredentialConfig
        ? asServiceAccountProviderId(serviceAccountProviderId)
        : undefined,
    serviceName: connectorConfig?.name,
    serviceIcon: connectorConfig?.icon,
  })
  const [showServiceAccountModal, setShowServiceAccountModal] = useState(false)
  const githubSetup = useGitHubInstallationSetup({
    organizationId:
      isGitHubInstallationSource && canAdmin && scope.kind === 'organization'
        ? scope.organizationId
        : undefined,
    onConnected: onContentCredentialChange,
  })
  const isContentCredentialChange = accessDirty && !accessModeChanged
  const credentialsQuery = useOAuthCredentials(providerId ?? undefined, {
    enabled: (needsWorkspaceCredential || syncsPerMember) && Boolean(providerId),
    purpose: syncsPerMember ? 'browsing' : undefined,
    ...resourceScopeFields(scope),
  })
  const {
    isLoading: credentialsLoading,
    isFetching: credentialsFetching,
    error: credentialsError,
    refetch: refetchCredentials,
  } = credentialsQuery
  const rawCredentials = readableData(credentialsQuery) ?? []
  useCredentialRefreshTriggers(refetchCredentials, providerId ?? '', scope)
  const [browseCredentialId, setBrowseCredentialId] = useState<string | null>(null)
  const selectorCredentialId = isGitHubInstallationSource
    ? contentCredentialId
    : syncsPerMember
      ? browseCredentialId
      : (workspaceCredentialId ?? credentialId)
  const selectorCredential = rawCredentials.find((item) => item.id === selectorCredentialId)
  const installations = rawCredentials.filter(
    (credential) => credential.provider === GITHUB_INSTALLATION_PROVIDER_ID
  )
  const credentialOptions = useMemo<ComboboxOption[]>(
    () =>
      rawCredentials
        .filter(
          (credential) =>
            !connectorConfig ||
            isConnectorCredentialTypeAllowed(
              connectorConfig.auth,
              access.accessMode,
              credential.type
            )
        )
        .map((credential) => ({
          label: credential.name || credential.provider,
          value: credential.id,
        })),
    [rawCredentials, connectorConfig, access.accessMode]
  )

  const hideFixedAccessMode = isSearchIndex && needsWorkspaceCredential && canAdmin && allowAdmin
  const hiddenCapFieldIds = derivedAclCapFieldIds(connectorConfig, access.accessMode)
  const configFieldsProps = connectorConfig
    ? {
        scope,
        accessMode: access.accessMode,
        connectorConfig,
        sourceConfig,
        selectionLabels,
        credentialId: selectorCredential?.id ?? null,
        credentialType: selectorCredential?.type,
        canonicalGroups,
        canonicalModes,
        onFieldChange,
        onToggleCanonicalMode,
        disabled: isSaving,
      }
    : null

  return (
    <>
      {gitlabPermissions && (
        <>
          <GitLabPermissionTabs form={gitlabPermissions} disabled={isSaving || !canAdmin} />
          <ChipModalField
            type='input'
            title='Personal access token'
            value={gitlabPermissions.apiKey}
            onChange={gitlabPermissions.setApiKey}
            inputType='password'
            placeholder='Leave blank to keep the saved token'
            disabled={isSaving || !canAdmin}
          />
        </>
      )}
      {availability.error && (
        <ChipModalField type='custom' title='Connection options'>
          <QueryLoadError query={availability} fallback="Couldn't load connection options" />
        </ChipModalField>
      )}
      {!isGitHubInstallationSource && credentialsError && (
        <QueryLoadError query={credentialsQuery} fallback="Couldn't load accounts" />
      )}
      {isGitHubInstallationSource && (
        <GitHubInstallationConnectionField
          installations={installations}
          credentialId={contentCredentialId}
          isLoading={credentialsLoading}
          isFetching={credentialsFetching}
          error={credentialsError}
          disabled={isSaving || !canAdmin}
          onRetry={() => void refetchCredentials()}
          onConnect={() => void githubSetup.connect(installations.length ? 'install' : undefined)}
          connecting={githubSetup.pending}
          connectionError={githubSetup.error}
          hint={
            accessDirty
              ? 'Keeps the current repository. To add another repository, add a new source'
              : undefined
          }
          onCancel={githubSetup.cancel}
          onCheckConnection={() => void githubSetup.checkConnection()}
          isChecking={githubSetup.isChecking}
          onChange={onContentCredentialChange}
        >
          {(accessDirty || canReenableMemberSync) && (
            <div className='flex items-center gap-2'>
              <Chip
                variant='primary'
                onClick={onApplyAccess}
                disabled={!accessComplete || !contentCredentialId || isSaving || !canAdmin}
                disabledReason={
                  !canAdmin
                    ? ADMIN_ONLY_REASON
                    : isSaving
                      ? BUSY_DISABLED_REASON
                      : !contentCredentialId
                        ? 'Select installation first'
                        : accessBlockedReason
                }
              >
                {isSwitchingAccess
                  ? 'Updating…'
                  : canReenableMemberSync
                    ? 'Re-enable sync'
                    : 'Change connection'}
              </Chip>
              {accessDirty && (
                <Chip
                  onClick={onResetAccess}
                  disabled={isSaving}
                  disabledReason={BUSY_DISABLED_REASON}
                >
                  Cancel
                </Chip>
              )}
            </div>
          )}
        </GitHubInstallationConnectionField>
      )}
      {!isGitHubInstallationSource &&
        syncsPerMember &&
        connectorConfig?.supportsSeparateContentCredential && (
          <ConnectorContentCredentialField
            credentialId={contentCredentialId}
            onChange={onContentCredentialChange}
            options={credentialOptions}
            isLoading={credentialsLoading}
            disabled={isSaving || !canAdmin}
          />
        )}
      {connectorConfig &&
        showAccessField &&
        !isGitHubInstallationSource &&
        !hideFixedAccessMode && (
          <ConnectorAccessField
            scope={scope}
            connectorConfig={connectorConfig}
            value={access}
            onChange={onAccessChange}
            canAdmin={canAdmin}
            lockAccessMode={isSearchIndex}
            isAvailabilityReady={availability.isReady}
            allowMembers={allowMembers}
            allowAdmin={allowAdmin}
            allowWorkspace={allowWorkspace}
            disabled={isSaving}
            footer={
              canReenableMemberSync ? (
                <div className='flex flex-col gap-2'>
                  <div>
                    <Chip
                      variant='primary'
                      onClick={onApplyAccess}
                      disabled={!accessComplete || isSaving}
                      disabledReason={isSaving ? BUSY_DISABLED_REASON : accessBlockedReason}
                    >
                      {isSwitchingAccess ? 'Re-enabling…' : 'Re-enable per-member sync'}
                    </Chip>
                  </div>
                  <p className='text-caption leading-4.5 text-[var(--text-muted)]'>
                    Members and their documents are kept. The next sync restores their access
                  </p>
                </div>
              ) : accessDirty && (!isContentCredentialChange || syncsPerMember) ? (
                <div className='flex flex-col gap-2'>
                  <div className='flex items-center gap-2'>
                    <Chip
                      variant='primary'
                      onClick={onApplyAccess}
                      disabled={!accessComplete || isSaving}
                      disabledReason={isSaving ? BUSY_DISABLED_REASON : accessBlockedReason}
                    >
                      {isSwitchingAccess
                        ? 'Switching…'
                        : isContentCredentialChange
                          ? 'Change sync account'
                          : 'Apply connection method'}
                    </Chip>
                    <Chip
                      onClick={onResetAccess}
                      disabled={isSaving}
                      disabledReason={BUSY_DISABLED_REASON}
                    >
                      {accessSetupHint ? 'Edit settings' : 'Cancel'}
                    </Chip>
                  </div>
                  <p className='text-caption leading-4.5 text-[var(--text-muted)]'>
                    {accessSetupHint ??
                      (isContentCredentialChange
                        ? 'The next sync uses this account. Members keep their connected accounts and source permissions'
                        : SWITCH_NOTICE[access.accessMode])}
                  </p>
                </div>
              ) : undefined
            }
          />
        )}

      {connectorConfig && needsWorkspaceCredential && canAdmin && (
        <ChipModalField
          type='custom'
          title={
            isSearchIndex
              ? requiresServiceAccount
                ? 'Service account'
                : 'Account'
              : 'Sync account'
          }
          hint={
            !requiresServiceAccount &&
            !credentialsLoading &&
            !credentialsError &&
            credentialOptions.length === 0
              ? `Connect a ${connectorConfig.name} account in Integrations first`
              : undefined
          }
        >
          <ChipCombobox
            options={[
              ...credentialOptions,
              ...(serviceAccountTarget && !serviceAccountTarget.hidden && allowAdmin
                ? [
                    {
                      label: serviceAccountTarget.label,
                      value: '__service_account__',
                      icon: Plus,
                      onSelect: () => setShowServiceAccountModal(true),
                    },
                  ]
                : []),
            ]}
            value={workspaceCredentialId ?? credentialId ?? undefined}
            onChange={onWorkspaceCredentialChange}
            placeholder={`Select ${connectorConfig.name} account`}
            isLoading={credentialsLoading}
            disabled={isSaving}
          />
        </ChipModalField>
      )}

      {showServiceAccountModal && serviceAccountTarget && canAdmin && (
        <ConnectServiceAccountModal
          atlassianProduct={connectorConfig?.id === 'confluence' ? 'confluence' : undefined}
          atlassianSetupGuideUrl={
            isSearchIndex && connectorConfig?.id === 'confluence' && connectorConfig.searchDocsUrl
              ? `${connectorConfig.searchDocsUrl}#using-a-service-account`
              : undefined
          }
          open
          onOpenChange={setShowServiceAccountModal}
          {...resourceScopeFields(scope)}
          serviceAccountProviderId={serviceAccountTarget.serviceAccountProviderId}
          serviceName={serviceAccountTarget.serviceName}
          serviceIcon={serviceAccountTarget.serviceIcon}
          onCreated={onWorkspaceCredentialChange}
        />
      )}

      {connectorConfig &&
        !isGitHubInstallationSource &&
        syncsPerMember &&
        connectorConfig.configFields.some(
          (field) => field.type === 'selector' && isFieldVisible(field)
        ) && (
          <ChipModalField type='custom' title='Account for browsing'>
            <ChipCombobox
              options={rawCredentials.map((credential) => ({
                label: credential.name || credential.provider,
                value: credential.id,
              }))}
              value={browseCredentialId ?? undefined}
              onChange={setBrowseCredentialId}
              placeholder={`Select ${connectorConfig.name} account`}
              isLoading={credentialsLoading}
              disabled={isSaving}
            />
          </ChipModalField>
        )}

      {configFieldsProps && (
        <ConnectorConfigFields
          {...configFieldsProps}
          isFieldVisible={(field) => isFieldVisible(field) && !hiddenCapFieldIds.has(field.id)}
        />
      )}

      {gitlabPermissions && (
        <GitLabPermissionUploads form={gitlabPermissions} disabled={isSaving || !canAdmin} />
      )}

      {!isSearchIndex && (
        <ChipModalField
          type='custom'
          title='Sync frequency'
          hint={
            gitlabPermissions?.mode === 'csv'
              ? undefined
              : connectorSyncFrequencyHint(
                  access.accessMode,
                  syncInterval,
                  Boolean(contentCredentialId)
                )
          }
        >
          <ChipDropdown
            fullWidth
            aria-label='Sync frequency'
            value={String(syncInterval)}
            onChange={(value) => setSyncInterval(Number(value))}
            options={SYNC_INTERVALS.map((interval) => ({
              value: String(interval.value),
              label:
                interval.requiresMax && !hasMaxAccess ? `${interval.label} (Max)` : interval.label,
              disabled: interval.requiresMax && !hasMaxAccess,
            }))}
          />
        </ChipModalField>
      )}

      <p role='status' className='sr-only'>
        {saveBlockedReason}
      </p>
      <ChipModalError>{error}</ChipModalError>
    </>
  )
}
