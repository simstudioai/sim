'use client'

import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import {
  Checkbox,
  Chip,
  ChipCombobox,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipSelect,
  type ComboboxOption,
  OverflowText,
} from '@sim/emcn'
import { ArrowLeft, ChevronDown, ChevronRight, Plus, Search } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import type { ConnectorData } from '@/lib/api/contracts/knowledge/connectors'
import { type ResourceScope, resourceScopeFields } from '@/lib/core/resource-scope'
import { asServiceAccountProviderId } from '@/lib/credentials/service-account-provider-ids'
import { getIntegrationsForCredentialProvider } from '@/lib/integrations/credential-display'
import { initialConnectorAccessMode } from '@/lib/knowledge/connectors/access-modes'
import {
  getCanonicalScopesForProvider,
  getProviderIdFromServiceId,
  getServiceAccountProviderForProviderId,
  type OAuthProvider,
} from '@/lib/oauth'
import { GITHUB_INSTALLATION_PROVIDER_ID } from '@/lib/oauth/github-installation-types'
import { getSearchConnectionLabels } from '@/lib/sim-search/connection-labels'
import { getConnectorAccessAvailability } from '@/lib/sim-search/connectors'
import { SIM_SEARCH_SYNC_INTERVAL_MINUTES } from '@/lib/sim-search/constants'
import { liveSearchSourceMeta } from '@/lib/sim-search/live/source-settings'
import { isAbortError } from '@/lib/uploads/utils/file'
import { ConnectOAuthModal } from '@/app/workspace/[workspaceId]/components/connect-oauth-modal'
import {
  ConnectServiceAccountModal,
  useServiceAccountConnectTarget,
} from '@/app/workspace/[workspaceId]/integrations/components/connect-service-account-modal'
import { IntegrationTile } from '@/app/workspace/[workspaceId]/integrations/components/integrations-showcase'
import { ConnectorApiKeyInput } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/add-connector-modal/connector-api-key-input'
import {
  derivedAclCapFieldIds,
  isConnectorFieldRequired,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-access-field/connector-access'
import {
  ConnectorAccessField,
  type ConnectorAccessSelection,
  ConnectorContentCredentialField,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-access-field/connector-access-field'
import { ConnectorConfigFields } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-config-fields'
import type { ConnectorConfigFieldsProps } from '@/app/workspace/[workspaceId]/knowledge/[id]/components/connector-config-fields/connector-config-fields'
import {
  connectorSyncFrequencyHint,
  SYNC_INTERVALS,
} from '@/app/workspace/[workspaceId]/knowledge/[id]/components/consts'
import { useConnectorConfigFields } from '@/app/workspace/[workspaceId]/knowledge/[id]/hooks/use-connector-config-fields'
import { useConnectorScope } from '@/app/workspace/[workspaceId]/knowledge/[id]/hooks/use-connector-scope'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsResourceRow } from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { withBrandIcon } from '@/blocks/brand-icon'
import {
  getConnectorApiKeyConfig,
  isConnectorCredentialTypeAllowed,
  isConnectorFieldForAuth,
} from '@/connectors/auth'
import { GitHubInstallationConnectionField } from '@/connectors/github/installation-connection-field'
import {
  GitLabPermissionTabs,
  GitLabPermissionUploads,
} from '@/connectors/gitlab/permission-config/fields'
import { useGitLabPermissionForm } from '@/connectors/gitlab/permission-config/use-permission-form'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import type { ConnectorConfigField, ConnectorMeta } from '@/connectors/types'
import { RequestAccessAction } from '@/ee/access-requests/components/request-access-action'
import { useKnowledgeConnectorAccess } from '@/ee/access-requests/components/use-knowledge-connector-access'
import { type CreateConnectorParams, useCreateConnector } from '@/hooks/queries/kb/connectors'
import { useOAuthCredentials } from '@/hooks/queries/oauth/credentials'
import { useSourceAccounts } from '@/hooks/queries/source-accounts'
import { useCredentialRefreshTriggers } from '@/hooks/use-credential-refresh-triggers'
import { useGitHubInstallationSetup } from '@/hooks/use-github-installation-setup'
import { useOAuthReturnForKBConnectors } from '@/hooks/use-oauth-return'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useConnectorSetupStore } from '@/stores/connector-setup/store'

const CONNECTOR_ENTRIES = Object.entries(CONNECTOR_META_REGISTRY)

/** Bounds one GitLab group submission, since each group runs its own discovery. */
const MAX_GITLAB_GROUPS = 100

function parseGitLabGroups(value: string): string[] {
  return Array.from(new Set(value.split('\n').map((line) => line.trim()))).filter(Boolean)
}

/** The settings a new connector's form starts from; a Search source adds its own defaults. */
function startingSourceConfig(
  meta: Pick<ConnectorMeta, 'defaultSourceConfig' | 'searchDefaultSourceConfig'> | null | undefined,
  isSearchIndex: boolean | undefined
): Record<string, string> {
  return {
    ...meta?.defaultSourceConfig,
    ...(isSearchIndex ? meta?.searchDefaultSourceConfig : undefined),
  }
}

interface AddConnectorModalProps {
  scope?: ResourceScope
  open: boolean
  onOpenChange: (open: boolean) => void
  onConnectorTypeChange?: (connectorType: string | null) => void
  knowledgeBaseId: string
  isSearchIndex?: boolean
  initialConnectorType?: string | null
  initialAccessMode?: ConnectorAccessSelection['accessMode']
  lockConnectorType?: boolean
  /** The organization's policy on connecting a new account; a workspace's is read here. */
  canConnectAccount?: boolean
  /** The entry point has already chosen how this source connects. */
  lockedAccessMode?: 'members' | 'admin'
  initialSyncIntervalMinutes?: number
  onCreated?: (connectorType: string, connector: ConnectorData) => void
  setupDraftKey?: string
}

type Step = 'select-type' | 'configure'

export function AddConnectorModal({
  open,
  onOpenChange,
  onConnectorTypeChange,
  knowledgeBaseId,
  isSearchIndex = false,
  initialConnectorType,
  initialAccessMode = 'workspace',
  lockConnectorType = false,
  canConnectAccount = true,
  lockedAccessMode,
  initialSyncIntervalMinutes = 1440,
  onCreated,
  setupDraftKey,
  scope: explicitScope,
}: AddConnectorModalProps) {
  const metadataId = useId()
  const {
    isCapabilityAllowed,
    integrationAvailability,
    oauthServiceAvailability,
    isIntegrationAvailabilityReady,
    isIntegrationAvailabilityFetching,
    isIntegrationAvailabilityLoading,
    integrationAvailabilityError,
    refetchIntegrationAvailability,
  } = usePermissionConfig()
  const initialType =
    initialConnectorType &&
    isCapabilityAllowed('knowledge.connectors', initialConnectorType) &&
    (!isSearchIndex || CONNECTOR_META_REGISTRY[initialConnectorType]?.search)
      ? initialConnectorType
      : null
  const { scope, canAdmin, memberAccessAvailable, mirroredAccessAvailable, hasMaxAccess } =
    useConnectorScope(explicitScope)
  const owner = resourceScopeFields(scope)
  const [draft] = useState(() =>
    setupDraftKey ? useConnectorSetupStore.getState().getDraft(setupDraftKey) : undefined
  )
  const [step, setStep] = useState<Step>(() => (initialType ? 'configure' : 'select-type'))
  const connectorAccess = useKnowledgeConnectorAccess({
    scope,
    enabled: step === 'select-type',
  })
  const [selectedType, setSelectedType] = useState<string | null>(initialType)
  const [syncInterval, setSyncInterval] = useState(
    isSearchIndex ? SIM_SEARCH_SYNC_INTERVAL_MINUTES : initialSyncIntervalMinutes
  )
  const [selectedCredentialId, setSelectedCredentialId] = useState<string | null>(
    draft?.credentialId ?? null
  )
  const [contentCredentialId, setContentCredentialId] = useState<string | null>(
    draft?.contentCredentialId ?? null
  )
  const [access, setAccess] = useState<ConnectorAccessSelection>(() => ({
    accessMode: initialConnectorAccessMode(
      initialType ? CONNECTOR_META_REGISTRY[initialType] : undefined,
      canAdmin && isSearchIndex && initialType === 'github' && scope.kind === 'organization'
        ? 'members'
        : (lockedAccessMode ??
            (lockConnectorType ? initialAccessMode : draft?.accessMode) ??
            (isSearchIndex && initialAccessMode === 'workspace'
              ? initialType && CONNECTOR_META_REGISTRY[initialType]?.auth.mode === 'apiKey'
                ? 'admin'
                : 'members'
              : initialAccessMode))
    ),
  }))
  const [disabledTagIds, setDisabledTagIds] = useState<Set<string>>(
    () => new Set(draft?.disabledTagIds)
  )
  const [showMetadata, setShowMetadata] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showOAuthModal, setShowOAuthModal] = useState(false)
  const [serviceAccountField, setServiceAccountField] = useState<'browsing' | 'content' | null>(
    null
  )

  const gitlabPermissions = useGitLabPermissionForm()
  const [apiKeyValue, setApiKeyValue] = useState('')
  const [useApiKey, setUseApiKey] = useState(!isSearchIndex)
  const [searchTerm, setSearchTerm] = useState('')

  useOAuthReturnForKBConnectors(
    isSearchIndex ? knowledgeBaseId : undefined,
    setSelectedCredentialId,
    selectedType ?? undefined,
    scope
  )
  const {
    mutate: createConnector,
    mutateAsync: createConnectorAsync,
    isPending: isCreatingConnector,
  } = useCreateConnector()
  const [groupProgress, setGroupProgress] = useState<{ done: number; total: number } | null>(null)
  /** The running bulk add; closing or leaving the dialog stops it before its next group. */
  const groupRun = useRef<{ stopped: boolean; discovery?: AbortController } | null>(null)
  /** Stops the running bulk add, cancelling the group read in progress. */
  const stopGroupRun = () => {
    if (!groupRun.current) return
    groupRun.current.stopped = true
    groupRun.current.discovery?.abort()
    groupRun.current = null
  }
  useEffect(() => stopGroupRun, [])
  const isCreating = isCreatingConnector || groupProgress !== null

  const liveSearch = isSearchIndex
  const canSetUpGitHubInstallation =
    canAdmin && isSearchIndex && selectedType === 'github' && scope.kind === 'organization'
  const connectorConfig = liveSearchSourceMeta(
    selectedType ? (CONNECTOR_META_REGISTRY[selectedType] ?? null) : null,
    Boolean(liveSearch),
    { githubInstallation: canSetUpGitHubInstallation }
  )
  const docsUrl = isSearchIndex ? connectorConfig?.searchDocsUrl : undefined
  const setupGuideActions = docsUrl
    ? [
        {
          label: 'Setup guide',
          onClick: () => window.open(docsUrl, '_blank', 'noopener,noreferrer'),
        },
      ]
    : undefined
  const searchLabels =
    isSearchIndex && selectedType
      ? getSearchConnectionLabels(selectedType, access.accessMode)
      : undefined
  const modalTitle = searchLabels?.title ?? `Configure ${connectorConfig?.name}`
  const showGitLabPermissions = selectedType === 'gitlab' && access.accessMode === 'admin'
  const isMembersMode = access.accessMode === 'members'
  const apiKeyConfig = connectorConfig ? getConnectorApiKeyConfig(connectorConfig.auth) : undefined
  const savedCredentialConfig =
    connectorConfig?.auth.mode === 'apiKey' ? connectorConfig.auth.savedCredential : undefined
  const isApiKeyMode =
    connectorConfig?.auth.mode === 'apiKey'
      ? !savedCredentialConfig || useApiKey
      : Boolean(apiKeyConfig && !isMembersMode && useApiKey)
  const { admin: allowAdmin, members: allowMembers } = connectorConfig
    ? getConnectorAccessAvailability(connectorConfig, integrationAvailability, {
        memberAccessAvailable,
        mirroredAccessAvailable,
        oauthServiceAvailability,
        isIntegrationAvailabilityReady,
      })
    : { admin: false, members: false }
  const needsSlackSetup = selectedType === 'slack' && isMembersMode
  const { data: sourceAccounts } = useSourceAccounts(
    canAdmin && needsSlackSetup ? scope : undefined
  )
  const slackConfigured =
    sourceAccounts?.credentialGroup?.status === 'active' &&
    sourceAccounts.credentialGroup.options.some(
      (option) =>
        option.provider === 'slack' &&
        option.status === 'active' &&
        option.configurationStatus === 'ready'
    )
  const slackSetupRequired = needsSlackSetup && !slackConfigured
  const hiddenCapFieldIds = derivedAclCapFieldIds(connectorConfig, access.accessMode)
  /** True when the connector declares its key optional (public sources need none). */
  const isApiKeyOptional =
    connectorConfig?.auth.mode === 'apiKey' && connectorConfig.auth.optional === true
  const credentialServiceId =
    connectorConfig?.auth.mode === 'oauth'
      ? connectorConfig.auth.provider
      : savedCredentialConfig?.provider
  const connectorProviderId = credentialServiceId
    ? (getProviderIdFromServiceId(credentialServiceId) as OAuthProvider)
    : null

  const serviceAccountProviderId = connectorProviderId
    ? getServiceAccountProviderForProviderId(connectorProviderId)
    : undefined
  const requiresServiceAccount =
    access.accessMode === 'admin' &&
    connectorConfig?.auth.mode === 'oauth' &&
    !isConnectorCredentialTypeAllowed(connectorConfig.auth, access.accessMode, 'oauth')
  const serviceAccountTarget = useServiceAccountConnectTarget({
    serviceAccountProviderId:
      isSearchIndex || requiresServiceAccount || savedCredentialConfig
        ? asServiceAccountProviderId(serviceAccountProviderId)
        : undefined,
    serviceName: connectorConfig?.name,
    serviceIcon: connectorConfig?.icon,
  })
  const deploymentType = connectorProviderId
    ? (getIntegrationsForCredentialProvider(connectorProviderId)[0]?.type ?? selectedType)
    : selectedType
  const deploymentState = deploymentType
    ? integrationAvailability.get(deploymentType.toLowerCase())?.state
    : undefined
  const canConnectServiceAccount =
    serviceAccountTarget &&
    !serviceAccountTarget.hidden &&
    (deploymentState === 'ready' || deploymentState === 'limited')

  const browsePersonalAccounts =
    isMembersMode && (selectedType === 'jira' || selectedType === 'confluence')
  const {
    data: rawCredentials = [],
    isLoading: credentialsLoading,
    isFetching: credentialsFetching,
    error: credentialsError,
    refetch: refetchCredentials,
  } = useOAuthCredentials(connectorProviderId ?? undefined, {
    enabled: Boolean(connectorConfig) && !isApiKeyMode,
    purpose: browsePersonalAccounts ? 'browsing' : undefined,
    ...owner,
  })

  useCredentialRefreshTriggers(refetchCredentials, connectorProviderId ?? '', scope)

  const credentials = rawCredentials.filter(
    (credential) =>
      (browsePersonalAccounts && credential.type === 'managed_oauth') ||
      !connectorConfig ||
      isConnectorCredentialTypeAllowed(connectorConfig.auth, access.accessMode, credential.type)
  )
  const canConnectOAuth =
    connectorConfig?.auth.mode === 'oauth' &&
    isConnectorCredentialTypeAllowed(connectorConfig.auth, access.accessMode, 'oauth')
  const canAddOAuthAccount =
    canConnectOAuth && canConnectAccount && isCapabilityAllowed('credentials.personal')
  const effectiveCredentialId =
    selectedCredentialId && credentials.some((credential) => credential.id === selectedCredentialId)
      ? selectedCredentialId
      : credentials.length === 1
        ? credentials[0].id
        : null
  const installations = credentials.filter(
    (credential) => credential.provider === GITHUB_INSTALLATION_PROVIDER_ID
  )
  const installationCredentialId = contentCredentialId
    ? (installations.find((credential) => credential.id === contentCredentialId)?.id ?? null)
    : installations.length === 1
      ? installations[0].id
      : null
  const effectiveContentCredentialId = canSetUpGitHubInstallation
    ? installationCredentialId
    : contentCredentialId

  const {
    sourceConfig,
    setSourceConfig,
    selectionLabels,
    canonicalModes,
    setCanonicalModes,
    canonicalGroups,
    isFieldVisible: isConfigFieldVisible,
    isFieldPopulated,
    handleFieldChange,
    toggleCanonicalMode,
    resolveSourceConfig,
  } = useConnectorConfigFields({
    connectorConfig,
    accessMode: access.accessMode,
    initialSourceConfig: {
      ...startingSourceConfig(connectorConfig, isSearchIndex),
      ...draft?.sourceConfig,
    },
    initialCanonicalModes: draft?.canonicalModes,
    initialSelectionLabels: draft?.selectionLabels,
  })

  const githubSetup = useGitHubInstallationSetup({
    organizationId:
      canSetUpGitHubInstallation && scope.kind === 'organization'
        ? scope.organizationId
        : undefined,
    onConnected: (credentialId) => {
      if (credentialId !== installationCredentialId) handleFieldChange('repository', '')
      setContentCredentialId(credentialId)
    },
  })

  const indexingCredentialId = isApiKeyMode
    ? null
    : isMembersMode
      ? effectiveContentCredentialId
      : effectiveCredentialId
  const indexingCredential = credentials.find(
    (credential) => credential.id === indexingCredentialId
  )
  const isFieldVisible = (field: ConnectorConfigField) =>
    isConfigFieldVisible(field) &&
    isConnectorFieldForAuth(field, isApiKeyMode) &&
    (connectorConfig?.auth.mode !== 'oauth' ||
      connectorConfig.auth.serviceAccountSubjectFieldId !== field.id ||
      indexingCredential?.type === 'service_account')

  const showCredentialPicker =
    !canSetUpGitHubInstallation &&
    (!isMembersMode ||
      connectorConfig?.configFields.some(
        (field) => field.type === 'selector' && isFieldVisible(field)
      ))

  const saveSetup = () => {
    if (!setupDraftKey) return
    useConnectorSetupStore.getState().saveDraft(setupDraftKey, {
      sourceConfig,
      selectionLabels,
      canonicalModes,
      accessMode: access.accessMode,
      credentialId: effectiveCredentialId,
      contentCredentialId: effectiveContentCredentialId,
      disabledTagIds: Array.from(disabledTagIds),
      savedAt: Date.now(),
    })
  }

  const connectOAuth = () => {
    saveSetup()
    setShowOAuthModal(true)
  }

  const isOptionalSetupField = (field: ConnectorConfigField) =>
    (isSearchIndex || connectorConfig?.supportedAccessModes?.length === 1) &&
    field.setupGroup === 'options' &&
    Boolean(connectorConfig && !isConnectorFieldRequired(field, connectorConfig, access.accessMode))
  const hasOptionalSetupFields = connectorConfig?.configFields.some(
    (field) =>
      isOptionalSetupField(field) && isFieldVisible(field) && !hiddenCapFieldIds.has(field.id)
  )
  const configFieldsProps: Omit<ConnectorConfigFieldsProps, 'isFieldVisible'> | null =
    connectorConfig
      ? {
          scope,
          accessMode: access.accessMode,
          connectorConfig,
          sourceConfig,
          selectionLabels,
          credentialId: canSetUpGitHubInstallation
            ? installationCredentialId
            : effectiveCredentialId,
          credentialType: credentials.find((item) => item.id === effectiveCredentialId)?.type,
          canonicalGroups,
          canonicalModes,
          onFieldChange: handleFieldChange,
          onToggleCanonicalMode: toggleCanonicalMode,
          disabled: isCreating,
          multiLineFieldId: showGitLabPermissions ? 'group' : undefined,
        }
      : null

  const contentCredentialField =
    !canSetUpGitHubInstallation &&
    isMembersMode &&
    connectorConfig?.supportsSeparateContentCredential ? (
      <>
        <ConnectorContentCredentialField
          credentialId={contentCredentialId}
          onChange={setContentCredentialId}
          options={[
            ...credentials.map((credential) => ({
              value: credential.id,
              label: credential.name || credential.provider,
            })),
            ...(canAddOAuthAccount
              ? [
                  {
                    value: '__connect_new__',
                    label: `Connect ${connectorConfig.name} account`,
                    icon: Plus,
                    onSelect: connectOAuth,
                  },
                ]
              : []),
            ...(canConnectServiceAccount
              ? [
                  {
                    value: '__service_account__',
                    label: serviceAccountTarget.label,
                    icon: Plus,
                    onSelect: () => setServiceAccountField('content'),
                  },
                ]
              : []),
          ]}
          isLoading={credentialsLoading}
          disabled={isCreating}
        />
        {!showCredentialPicker && credentialsError && rawCredentials.length === 0 && (
          <SettingsQueryErrorState
            error={credentialsError}
            fallback='Failed to load accounts'
            isRetrying={credentialsFetching}
            onRetry={() => void refetchCredentials()}
            variant='inline'
          />
        )}
      </>
    ) : null

  const closeSetup = (nextOpen: boolean) => {
    if (!nextOpen && setupDraftKey) useConnectorSetupStore.getState().clearDraft(setupDraftKey)
    if (!nextOpen && groupRun.current) {
      stopGroupRun()
      setGroupProgress(null)
    }
    if (!nextOpen) {
      gitlabPermissions.reset()
      setApiKeyValue('')
    }
    onOpenChange(nextOpen)
  }

  const handleSelectType = (type: string) => {
    if (setupDraftKey) useConnectorSetupStore.getState().clearDraft(setupDraftKey)
    gitlabPermissions.reset()
    setSelectedType(type)
    setSourceConfig(startingSourceConfig(CONNECTOR_META_REGISTRY[type], isSearchIndex))
    setSelectedCredentialId(null)
    setContentCredentialId(null)
    setAccess({
      accessMode: initialConnectorAccessMode(
        CONNECTOR_META_REGISTRY[type],
        isSearchIndex
          ? CONNECTOR_META_REGISTRY[type]?.auth.mode === 'apiKey'
            ? 'admin'
            : 'members'
          : 'workspace'
      ),
    })
    setApiKeyValue('')
    setUseApiKey(!isSearchIndex)
    setDisabledTagIds(new Set())
    setShowMetadata(false)
    setCanonicalModes({})
    setError(null)
    setSearchTerm('')
    setStep('configure')
    onConnectorTypeChange?.(type)
  }

  const hasRequiredCredential = isApiKeyMode
    ? isApiKeyOptional || Boolean(apiKeyValue.trim())
    : canSetUpGitHubInstallation
      ? Boolean(installationCredentialId)
      : isMembersMode || Boolean(effectiveCredentialId)
  const hasSearchAccess =
    !isSearchIndex ||
    Boolean(
      connectorConfig?.search &&
        access.accessMode !== 'workspace' &&
        (!isMembersMode || allowMembers) &&
        (access.accessMode !== 'admin' || allowAdmin)
    )
  const canSubmit = Boolean(
    connectorConfig &&
      hasRequiredCredential &&
      (!showGitLabPermissions || gitlabPermissions.complete) &&
      hasSearchAccess &&
      (access.accessMode !== 'admin' || allowAdmin) &&
      (!isMembersMode || allowMembers) &&
      !slackSetupRequired &&
      connectorConfig.configFields.every(
        (field) =>
          !isConnectorFieldRequired(field, connectorConfig, access.accessMode) ||
          !isFieldVisible(field) ||
          hiddenCapFieldIds.has(field.id) ||
          isFieldPopulated(field)
      )
  )

  /** Key-only settings typed before switching to a saved credential are never sent with it. */
  const keyOnlyFieldIds = new Set(
    (connectorConfig?.configFields ?? [])
      .filter((field) => !isConnectorFieldForAuth(field, isApiKeyMode))
      .map((field) => field.canonicalParamId ?? field.id)
  )

  /** Sequential, so groups not added stay in the field to retry. */
  const createGroups = async (request: CreateConnectorParams, groups: string[]) => {
    const run: NonNullable<typeof groupRun.current> = { stopped: false }
    groupRun.current = run
    const groupRequest: CreateConnectorParams = {
      ...request,
      onDiscovery: (progress) => {
        if (run.stopped) return
        run.discovery = progress?.controller
        request.onDiscovery?.(progress)
      },
    }
    const left: string[] = []
    const failures: string[] = []
    for (const [index, group] of groups.entries()) {
      if (run.stopped) return
      setGroupProgress({ done: index, total: groups.length })
      try {
        await createConnectorAsync({
          ...groupRequest,
          sourceConfig: { ...request.sourceConfig, group },
        })
      } catch (err) {
        if (run.stopped) return
        if (isAbortError(err)) {
          left.push(...groups.slice(index))
          break
        }
        left.push(group)
        failures.push(`${group}: ${getErrorMessage(err)}`)
      }
    }
    if (run.stopped) return
    groupRun.current = null
    setGroupProgress(null)
    if (left.length === 0) {
      closeSetup(false)
      return
    }
    handleFieldChange('group', left.join('\n'))
    setError(
      [
        `Added ${groups.length - left.length} of ${groups.length} groups. Save again to retry the rest.`,
        ...failures,
      ].join('\n')
    )
  }

  const handleSubmit = () => {
    if (!selectedType || !canSubmit) return

    setError(null)

    const resolvedConfig: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(resolveSourceConfig())) {
      if (hiddenCapFieldIds.has(key) || keyOnlyFieldIds.has(key)) continue
      if (Array.isArray(value)) {
        if (value.length > 0) resolvedConfig[key] = value
      } else if (typeof value === 'string') {
        if (value) resolvedConfig[key] = value
      } else if (value !== undefined && value !== null) {
        resolvedConfig[key] = value
      }
    }
    if (disabledTagIds.size > 0) {
      resolvedConfig.disabledTagIds = Array.from(disabledTagIds)
    }
    if (Object.keys(canonicalModes).length > 0) {
      resolvedConfig._canonicalModes = canonicalModes
    }
    const finalSourceConfig = resolvedConfig
    const groups =
      showGitLabPermissions &&
      finalSourceConfig.scope === 'group' &&
      typeof finalSourceConfig.group === 'string'
        ? parseGitLabGroups(finalSourceConfig.group)
        : []
    if (groups.length > MAX_GITLAB_GROUPS) {
      setError(`Add up to ${MAX_GITLAB_GROUPS} groups at a time.`)
      return
    }
    const { userMapping, projectPermissions } = gitlabPermissions.input
    if (groups.length > 1 && (userMapping || projectPermissions)) {
      setError(
        "Attach CSV files only when adding one group. Import each group's permissions with the CI uploader."
      )
      return
    }
    if (groups.length === 1) finalSourceConfig.group = groups[0]

    const request: CreateConnectorParams = {
      knowledgeBaseId,
      connectorType: selectedType,
      ...(showGitLabPermissions
        ? {
            permissionConfig: gitlabPermissions.input,
            organizationId: scope.kind === 'organization' ? scope.organizationId : undefined,
            onDiscovery: gitlabPermissions.setDiscovery,
          }
        : {}),
      accessMode: access.accessMode,
      ...(isApiKeyMode
        ? apiKeyValue.trim()
          ? { apiKey: apiKeyValue }
          : {}
        : isMembersMode
          ? {
              accessMode: 'members' as const,
              credentialId: effectiveContentCredentialId ?? undefined,
            }
          : { accessMode: access.accessMode, credentialId: effectiveCredentialId! }),
      sourceConfig: finalSourceConfig,
      syncIntervalMinutes: syncInterval,
    }
    if (groups.length > 1) {
      void createGroups(request, groups)
      return
    }

    createConnector(request, {
      onSuccess: (connector) => {
        closeSetup(false)
        onCreated?.(selectedType, connector)
      },
      onError: (err) => {
        if (isAbortError(err)) return
        setError(err.message)
      },
    })
  }

  const submitLabel = () => {
    if (groupProgress) return `Connecting ${groupProgress.done + 1} of ${groupProgress.total}...`
    if (isCreating) return isMembersMode ? 'Creating...' : 'Connecting...'
    if (isMembersMode)
      return scope.kind === 'organization'
        ? (searchLabels?.add ?? 'Add connection')
        : 'Create and invite'
    return liveSearch ? 'Save connection' : 'Connect and sync'
  }

  const term = searchTerm.toLowerCase().trim()
  const isListed = (config: ConnectorMeta) =>
    (!isSearchIndex || config.search) &&
    (config.name.toLowerCase().includes(term) || config.description.toLowerCase().includes(term))
  const availableEntries = CONNECTOR_ENTRIES.filter(
    ([type, config]) => isListed(config) && connectorAccess.isAvailable(type)
  )
  const requestableEntries = connectorAccess.requestable.flatMap(
    ({ type, pendingRequestId, pendingRequestByAnother }) => {
      const config = CONNECTOR_META_REGISTRY[type]
      return config && isListed(config)
        ? [{ type, config, pendingRequestId, pendingRequestByAnother }]
        : []
    }
  )

  return (
    <>
      <ChipModal
        open={open}
        onOpenChange={closeSetup}
        srTitle={step === 'select-type' ? 'Add source' : modalTitle}
        size='md'
        dismissDisabled={isCreatingConnector && groupProgress === null}
      >
        <ChipModalHeader onClose={() => closeSetup(false)}>
          {step === 'configure' ? (
            <span className='flex items-center gap-2'>
              {!lockConnectorType && !lockedAccessMode && (
                <Chip
                  leftIcon={ArrowLeft}
                  aria-label='Choose another source'
                  disabled={isCreating}
                  onClick={() => {
                    if (setupDraftKey) useConnectorSetupStore.getState().clearDraft(setupDraftKey)
                    setStep('select-type')
                    onConnectorTypeChange?.('')
                  }}
                />
              )}
              {modalTitle}
            </span>
          ) : (
            'Add source'
          )}
        </ChipModalHeader>

        <ChipModalBody
          className={
            step === 'select-type'
              ? 'max-h-[520px] pb-0'
              : slackSetupRequired
                ? undefined
                : 'max-h-[560px]'
          }
        >
          {step === 'select-type' ? (
            <div className='flex min-h-0 flex-col px-2'>
              <ChipInput
                icon={Search}
                placeholder='Search sources...'
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
              <div className='max-h-[390px] min-h-0 overflow-y-auto [scrollbar-gutter:stable]'>
                <div className='flex flex-col gap-0.5 pt-2.5 pr-1 pb-4.5'>
                  {availableEntries.map(([type, config]) => (
                    <ConnectorTypeCard
                      key={type}
                      type={type}
                      config={config}
                      onClick={() => handleSelectType(type)}
                    />
                  ))}
                  {requestableEntries.map(
                    ({ type, config, pendingRequestId, pendingRequestByAnother }) => (
                      <ConnectorTypeCard
                        key={type}
                        type={type}
                        config={config}
                        trailing={
                          <RequestAccessAction
                            scope={scope}
                            target={{ kind: 'knowledge_connector', id: type }}
                            label={config.name}
                            pendingRequestId={pendingRequestId}
                            pendingRequestByAnother={pendingRequestByAnother}
                          />
                        }
                      />
                    )
                  )}
                  {connectorAccess.hasFailed ? (
                    <SettingsQueryErrorState
                      variant='inline'
                      error={connectorAccess.discovery.error}
                      isRetrying={connectorAccess.discovery.isFetching}
                      fallback='Failed to load the sources you can request'
                      onRetry={() => void connectorAccess.discovery.refetch()}
                    />
                  ) : (
                    availableEntries.length + requestableEntries.length === 0 && (
                      <SettingsEmptyState variant='inline'>
                        {connectorAccess.discovery.isLoading
                          ? 'Loading...'
                          : term
                            ? 'No sources found'
                            : 'No sources available'}
                      </SettingsEmptyState>
                    )
                  )}
                </div>
              </div>
            </div>
          ) : connectorConfig ? (
            <>
              {showGitLabPermissions && (
                <GitLabPermissionTabs form={gitlabPermissions} disabled={isCreating} />
              )}
              {integrationAvailabilityError && (
                <ChipModalField type='custom' title='Connection options'>
                  <SettingsQueryErrorState
                    error={integrationAvailabilityError}
                    isRetrying={isIntegrationAvailabilityFetching}
                    fallback='Failed to load connection options'
                    onRetry={() => void refetchIntegrationAvailability()}
                    variant='inline'
                  />
                </ChipModalField>
              )}
              {!canSetUpGitHubInstallation &&
                (!lockedAccessMode || slackSetupRequired) &&
                (memberAccessAvailable || mirroredAccessAvailable || slackSetupRequired) && (
                  <ConnectorAccessField
                    scope={scope}
                    connectorConfig={connectorConfig}
                    value={access}
                    onChange={setAccess}
                    canAdmin={canAdmin}
                    allowMembers={allowMembers}
                    allowAdmin={allowAdmin}
                    allowWorkspace={!isSearchIndex}
                    disabled={isCreating}
                    searchSetupSource={
                      isSearchIndex && selectedType === 'slack' ? 'slack' : undefined
                    }
                    slackSetupOnly={Boolean(lockedAccessMode) && slackSetupRequired}
                    onSetupNavigate={saveSetup}
                  />
                )}

              {!slackSetupRequired && (
                <>
                  {apiKeyConfig &&
                    (savedCredentialConfig ||
                      (connectorConfig.auth.mode === 'oauth' && !isMembersMode)) && (
                      <ChipModalField type='custom' title='Authentication'>
                        <ChipCombobox
                          disabled={isCreating}
                          value={isApiKeyMode ? 'apiKey' : 'oauth'}
                          options={[
                            { label: apiKeyConfig.label || 'API key', value: 'apiKey' },
                            {
                              label: savedCredentialConfig?.label ?? 'Connected account',
                              value: 'oauth',
                            },
                          ]}
                          onChange={(value) => {
                            setUseApiKey(value === 'apiKey')
                            setApiKeyValue('')
                            setSelectedCredentialId(null)
                          }}
                        />
                      </ChipModalField>
                    )}
                  {isApiKeyMode ? (
                    <ChipModalField type='custom' title={apiKeyConfig?.label || 'API Key'}>
                      <ConnectorApiKeyInput
                        value={apiKeyValue}
                        onChange={setApiKeyValue}
                        workspaceId={owner.workspaceId}
                        placeholder={apiKeyConfig?.placeholder || 'Enter API key'}
                      />
                    </ChipModalField>
                  ) : showCredentialPicker ? (
                    <ChipModalField
                      type='custom'
                      title={
                        isMembersMode
                          ? 'Account for browsing'
                          : canConnectOAuth
                            ? 'Account'
                            : (savedCredentialConfig?.label ?? 'Service account')
                      }
                    >
                      {credentialsError && rawCredentials.length === 0 ? (
                        <SettingsQueryErrorState
                          error={credentialsError}
                          fallback='Failed to load accounts'
                          isRetrying={credentialsFetching}
                          onRetry={() => void refetchCredentials()}
                          variant='inline'
                        />
                      ) : (
                        <ChipCombobox
                          options={[
                            ...credentials.map(
                              (cred): ComboboxOption => ({
                                label: cred.name || cred.provider,
                                value: cred.id,
                                icon: withBrandIcon(connectorConfig.icon),
                              })
                            ),
                            ...(canAddOAuthAccount
                              ? [
                                  {
                                    label:
                                      credentials.length > 0
                                        ? `Connect another ${connectorConfig.name} account`
                                        : `Connect ${connectorConfig.name} account`,
                                    value: '__connect_new__',
                                    icon: Plus,
                                    onSelect: connectOAuth,
                                  },
                                ]
                              : []),
                            ...(canConnectServiceAccount
                              ? [
                                  {
                                    label: serviceAccountTarget.label,
                                    value: '__service_account__',
                                    icon: Plus,
                                    onSelect: () => setServiceAccountField('browsing'),
                                  },
                                ]
                              : []),
                          ]}
                          value={effectiveCredentialId ?? undefined}
                          onChange={(value) => setSelectedCredentialId(value)}
                          onOpenChange={(isOpen) => {
                            if (isOpen) void refetchCredentials()
                          }}
                          placeholder={
                            canConnectOAuth
                              ? `Select ${connectorConfig.name} account`
                              : savedCredentialConfig
                                ? 'Select a credential'
                                : 'Select a service account'
                          }
                          isLoading={credentialsLoading || isIntegrationAvailabilityLoading}
                          disabled={isCreating || !isIntegrationAvailabilityReady}
                        />
                      )}
                    </ChipModalField>
                  ) : null}

                  {canSetUpGitHubInstallation && (
                    <GitHubInstallationConnectionField
                      installations={installations}
                      credentialId={installationCredentialId}
                      error={credentialsError}
                      isLoading={credentialsLoading}
                      isFetching={credentialsFetching}
                      onRetry={() => void refetchCredentials()}
                      onConnect={() =>
                        void githubSetup.connect(installations.length ? 'install' : undefined)
                      }
                      connecting={githubSetup.pending}
                      connectionError={githubSetup.error}
                      onCancel={githubSetup.cancel}
                      onCheckConnection={() => void githubSetup.checkConnection()}
                      isChecking={githubSetup.isChecking}
                      onChange={(credentialId) => {
                        if (credentialId !== installationCredentialId)
                          handleFieldChange('repository', '')
                        setContentCredentialId(credentialId)
                      }}
                      disabled={isCreating}
                    />
                  )}
                  {!isSearchIndex && contentCredentialField}

                  {configFieldsProps && (
                    <ConnectorConfigFields
                      {...configFieldsProps}
                      isFieldVisible={(field) =>
                        isFieldVisible(field) &&
                        !hiddenCapFieldIds.has(field.id) &&
                        !isOptionalSetupField(field)
                      }
                    />
                  )}
                  {showGitLabPermissions && (
                    <GitLabPermissionUploads form={gitlabPermissions} disabled={isCreating} />
                  )}

                  {(hasOptionalSetupFields ||
                    contentCredentialField ||
                    Boolean(connectorConfig.tagDefinitions?.length)) && (
                    <>
                      <div className='px-2'>
                        <Chip
                          type='button'
                          leftIcon={showMetadata ? ChevronDown : ChevronRight}
                          aria-expanded={showMetadata}
                          onClick={() => setShowMetadata((visible) => !visible)}
                        >
                          {isSearchIndex || hasOptionalSetupFields
                            ? 'More options'
                            : 'Document details (optional)'}
                        </Chip>
                      </div>
                      {showMetadata && (
                        <>
                          {isSearchIndex && !canSetUpGitHubInstallation && contentCredentialField}
                          {configFieldsProps && hasOptionalSetupFields && (
                            <ConnectorConfigFields
                              {...configFieldsProps}
                              isFieldVisible={(field) =>
                                isFieldVisible(field) &&
                                !hiddenCapFieldIds.has(field.id) &&
                                isOptionalSetupField(field)
                              }
                            />
                          )}
                          {Boolean(connectorConfig.tagDefinitions?.length) && (
                            <ChipModalField type='custom' title='Metadata tags'>
                              <div className='flex flex-col gap-2'>
                                {connectorConfig.tagDefinitions?.map((tagDef) => (
                                  <label
                                    key={tagDef.id}
                                    htmlFor={`${metadataId}-${tagDef.id}`}
                                    className='flex cursor-pointer items-center gap-2 text-small'
                                  >
                                    <Checkbox
                                      id={`${metadataId}-${tagDef.id}`}
                                      disabled={isCreating}
                                      checked={!disabledTagIds.has(tagDef.id)}
                                      onCheckedChange={(checked) => {
                                        setDisabledTagIds((prev) => {
                                          const next = new Set(prev)
                                          if (checked) {
                                            next.delete(tagDef.id)
                                          } else {
                                            next.add(tagDef.id)
                                          }
                                          return next
                                        })
                                      }}
                                    />
                                    <OverflowText
                                      label={tagDef.displayName}
                                      className='flex-1 text-[var(--text-body)]'
                                    />
                                  </label>
                                ))}
                              </div>
                            </ChipModalField>
                          )}
                        </>
                      )}
                    </>
                  )}

                  {!isSearchIndex && (!hasOptionalSetupFields || showMetadata) && (
                    <ChipModalField
                      type='custom'
                      title='Sync frequency'
                      hint={
                        showGitLabPermissions && gitlabPermissions.mode === 'csv'
                          ? undefined
                          : connectorSyncFrequencyHint(
                              access.accessMode,
                              syncInterval,
                              Boolean(contentCredentialId)
                            )
                      }
                    >
                      <ChipSelect
                        fullWidth
                        dropdownWidth='trigger'
                        aria-label='Sync frequency'
                        value={String(syncInterval)}
                        onChange={(value) => setSyncInterval(Number(value))}
                        options={SYNC_INTERVALS.map((interval) => ({
                          value: String(interval.value),
                          label:
                            interval.requiresMax && !hasMaxAccess
                              ? `${interval.label} (Max)`
                              : interval.label,
                          disabled: interval.requiresMax && !hasMaxAccess,
                        }))}
                      />
                    </ChipModalField>
                  )}

                  <ChipModalError className='whitespace-pre-line'>
                    {error ??
                      (lockedAccessMode &&
                      isIntegrationAvailabilityReady &&
                      !integrationAvailabilityError &&
                      !(lockedAccessMode === 'admin' ? allowAdmin : allowMembers)
                        ? `This connection method is not available in this ${scope.kind}.`
                        : null)}
                  </ChipModalError>
                </>
              )}
            </>
          ) : null}
        </ChipModalBody>

        {step === 'configure' &&
          (slackSetupRequired ? (
            <ChipModalFooter
              onCancel={() => closeSetup(false)}
              secondaryActions={setupGuideActions}
              defaultAction='none'
            />
          ) : (
            <ChipModalFooter
              onCancel={() => closeSetup(false)}
              secondaryActions={setupGuideActions}
              primaryAction={{
                label: submitLabel(),
                onClick: handleSubmit,
                disabled: !canSubmit || isCreating || githubSetup.pending,
              }}
            />
          ))}
      </ChipModal>
      {serviceAccountField && canConnectServiceAccount && (
        <ConnectServiceAccountModal
          open
          onOpenChange={(open) => {
            if (!open) setServiceAccountField(null)
          }}
          {...owner}
          serviceAccountProviderId={serviceAccountTarget.serviceAccountProviderId}
          serviceName={serviceAccountTarget.serviceName}
          serviceIcon={serviceAccountTarget.serviceIcon}
          atlassianProduct={selectedType === 'confluence' ? 'confluence' : undefined}
          atlassianSetupGuideUrl={
            selectedType === 'confluence' && docsUrl
              ? `${docsUrl}#using-a-service-account`
              : undefined
          }
          onCreated={
            serviceAccountField === 'content' ? setContentCredentialId : setSelectedCredentialId
          }
        />
      )}
      {showOAuthModal &&
        connectorConfig &&
        connectorConfig.auth.mode === 'oauth' &&
        connectorProviderId && (
          <ConnectOAuthModal
            mode='connect'
            origin='kb-connectors'
            open={showOAuthModal}
            onOpenChange={(open) => {
              if (!open) {
                setShowOAuthModal(false)
              }
            }}
            provider={connectorProviderId}
            serviceId={connectorConfig.auth.provider}
            providerId={connectorProviderId}
            docsUrl={docsUrl}
            requiredScopes={getCanonicalScopesForProvider(connectorProviderId)}
            {...owner}
            knowledgeBaseId={knowledgeBaseId}
            connectorType={selectedType ?? undefined}
            sourceAccess={access.accessMode === 'members' ? 'members' : undefined}
          />
        )}
    </>
  )
}

interface ConnectorTypeCardProps {
  type: string
  config: ConnectorMeta
  /** Opens the connector's setup; leave it out for one the viewer can only request. */
  onClick?: () => void
  trailing?: ReactNode
}

function ConnectorTypeCard({ type, config, onClick, trailing }: ConnectorTypeCardProps) {
  return (
    <SettingsResourceRow
      iconVariant='custom'
      icon={<IntegrationTile blockType={type} icon={config.icon} />}
      title={config.name}
      description={config.description}
      onClick={onClick}
      clickLabel={config.name}
      navigable={Boolean(onClick)}
      trailing={trailing}
    />
  )
}
