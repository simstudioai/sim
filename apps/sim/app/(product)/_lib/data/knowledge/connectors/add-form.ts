'use client'

import { useState } from 'react'
import { toError } from '@sim/utils/errors'
import type { ConnectorAccessMode, ConnectorData } from '@/lib/api/contracts/knowledge/connectors'
import { resourceScopeFields } from '@/lib/core/resource-scope'
import {
  derivedAclCapFieldIds,
  isConnectorFieldRequired,
} from '@/lib/knowledge/connectors/access-fields'
import { initialConnectorAccessMode } from '@/lib/knowledge/connectors/access-modes'
import { getProviderIdFromServiceId } from '@/lib/oauth'
import { GITHUB_INSTALLATION_PROVIDER_ID } from '@/lib/oauth/github-installation-types'
import { getSearchConnectionLabels } from '@/lib/sim-search/connection-labels'
import { getConnectorAccessAvailability } from '@/lib/sim-search/connectors'
import { SIM_SEARCH_SYNC_INTERVAL_MINUTES } from '@/lib/sim-search/constants'
import { liveSearchSourceMeta } from '@/lib/sim-search/live/source-settings'
import {
  type ConnectorSetupScope,
  useConnectorAvailability,
} from '@/app/(product)/_lib/data/knowledge/connectors/scope'
import { connectorServiceAccount } from '@/app/(product)/_lib/data/knowledge/connectors/service-account'
import { connectorSetupDescription } from '@/app/(product)/_lib/data/knowledge/connectors/setup-description'
import {
  getConnectorApiKeyConfig,
  isConnectorCredentialTypeAllowed,
  isConnectorFieldForAuth,
} from '@/connectors/auth'
import { useGitLabPermissionForm } from '@/connectors/gitlab/permission-config/use-permission-form'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import type { ConnectorConfigField, ConnectorMeta } from '@/connectors/types'
import { useKnowledgeConnectorAccess } from '@/ee/access-requests/components/use-knowledge-connector-access'
import { getMyAccessRequestHref } from '@/ee/access-requests/lib/navigation'
import { useConnectorConfigFields } from '@/hooks/kb/connectors/use-connector-config-fields'
import { useCreateConnector } from '@/hooks/queries/kb/connectors'
import { useOAuthCredentials } from '@/hooks/queries/oauth/credentials'
import { useSourceAccounts } from '@/hooks/queries/source-accounts'
import { useCredentialRefreshTriggers } from '@/hooks/use-credential-refresh-triggers'
import { useGitHubInstallationSetup } from '@/hooks/use-github-installation-setup'
import { useOAuthReturnForKBConnectors } from '@/hooks/use-oauth-return'
import { useConnectorSetupStore } from '@/stores/connector-setup/store'

/** Every source the registry offers, in its order. */
const CONNECTOR_ENTRIES = Object.entries(CONNECTOR_META_REGISTRY)

/** The settings a new connector's form starts from; a Search source adds its own defaults. */
function startingSourceConfig(
  meta: Pick<ConnectorMeta, 'defaultSourceConfig' | 'searchDefaultSourceConfig'> | null | undefined,
  isSearchIndex: boolean
): Record<string, string> {
  return {
    ...meta?.defaultSourceConfig,
    ...(isSearchIndex ? meta?.searchDefaultSourceConfig : undefined),
  }
}

/** A Search source starts with member accounts, or administrator access for a key source. */
function defaultAccessMode(
  meta: ConnectorMeta | undefined,
  isSearchIndex: boolean
): ConnectorAccessMode {
  if (!isSearchIndex) return 'workspace'
  return meta?.auth.mode === 'apiKey' ? 'admin' : 'members'
}

interface AddConnectorFormOptions {
  /** Where the connector is added, and what the viewer may do there. */
  connectorScope: ConnectorSetupScope
  knowledgeBaseId: string
  isSearchIndex: boolean
  /** Opens on this source's form when the viewer's group allows it. */
  initialConnectorType?: string
  /** The entry point already chose how the source connects, so the form keeps that method. */
  lockedAccessMode?: 'members' | 'admin'
  /** Where the draft is kept through a provider's round trip. */
  setupDraftKey: string
  onConnectorTypeChange?: (connectorType: string) => void
  onClose: () => void
}

/**
 * A new connector's form, shared by a knowledge base's Add source dialog and an organization's
 * Search source setup: the source, how it connects and authenticates, its configuration and
 * metadata tags, and how often it syncs. The draft is saved before an OAuth round trip and restored
 * when the page reopens the form for the same source.
 */
export function useAddConnectorForm({
  connectorScope,
  knowledgeBaseId,
  isSearchIndex,
  initialConnectorType,
  lockedAccessMode,
  setupDraftKey,
  onConnectorTypeChange,
  onClose,
}: AddConnectorFormOptions) {
  const {
    scope,
    canAdmin,
    memberAccessAvailable,
    mirroredAccessAvailable,
    hasMaxAccess,
    canConnectAccount,
    allowsConnector,
  } = connectorScope
  const owner = resourceScopeFields(scope)
  /** A link to one connector opens its form only when the viewer's group allows it. */
  const initialType =
    initialConnectorType &&
    CONNECTOR_META_REGISTRY[initialConnectorType] &&
    allowsConnector(initialConnectorType) &&
    (!isSearchIndex || CONNECTOR_META_REGISTRY[initialConnectorType]?.search)
      ? initialConnectorType
      : null
  const [draft] = useState(() => {
    const saved = useConnectorSetupStore.getState().getDraft(setupDraftKey)
    return saved && initialType ? saved : undefined
  })
  const [step, setStep] = useState<'select-type' | 'configure'>(() =>
    initialType ? 'configure' : 'select-type'
  )
  const connectorAccess = useKnowledgeConnectorAccess({
    scope,
    enabled: step === 'select-type',
  })
  const [selectedType, setSelectedType] = useState<string | null>(initialType)
  const [syncInterval, setSyncInterval] = useState(
    isSearchIndex ? SIM_SEARCH_SYNC_INTERVAL_MINUTES : 1440
  )
  const [selectedCredentialId, setSelectedCredentialId] = useState<string | null>(
    draft?.credentialId ?? null
  )
  const [contentCredentialId, setContentCredentialId] = useState<string | null>(
    draft?.contentCredentialId ?? null
  )
  const [accessMode, setAccessMode] = useState<ConnectorAccessMode>(() => {
    const meta = initialType ? CONNECTOR_META_REGISTRY[initialType] : undefined
    return initialConnectorAccessMode(
      meta,
      lockedAccessMode ?? draft?.accessMode ?? defaultAccessMode(meta, isSearchIndex)
    )
  })
  const [disabledTagIds, setDisabledTagIds] = useState<ReadonlySet<string>>(
    () => new Set(draft?.disabledTagIds)
  )
  /** The provider sign-in that connects a new account, open over the form. */
  const [connecting, setConnecting] = useState(false)
  /** Which picker a new service account fills once it is added. */
  const [serviceAccountFor, setServiceAccountFor] = useState<'account' | 'content' | null>(null)
  const gitlabPermissions = useGitLabPermissionForm()
  const [apiKey, setApiKey] = useState('')
  const [useApiKey, setUseApiKey] = useState(!isSearchIndex)
  const [searchTerm, setSearchTerm] = useState('')

  useOAuthReturnForKBConnectors(
    isSearchIndex ? knowledgeBaseId : undefined,
    setSelectedCredentialId,
    selectedType ?? undefined,
    scope
  )
  const createConnector = useCreateConnector()
  const availability = useConnectorAvailability()

  /** An organization's GitHub source connects through the Sim GitHub App's installations. */
  const canSetUpGitHubInstallation =
    canAdmin && isSearchIndex && selectedType === 'github' && scope.kind === 'organization'
  const connectorConfig = liveSearchSourceMeta(
    selectedType ? (CONNECTOR_META_REGISTRY[selectedType] ?? null) : null,
    isSearchIndex,
    { githubInstallation: canSetUpGitHubInstallation }
  )
  const docsUrl = isSearchIndex ? connectorConfig?.searchDocsUrl : undefined
  const searchLabels =
    isSearchIndex && selectedType ? getSearchConnectionLabels(selectedType, accessMode) : undefined
  const title = searchLabels?.title ?? `Configure ${connectorConfig?.name ?? ''}`
  const description = connectorConfig
    ? connectorSetupDescription(connectorConfig, accessMode)
    : undefined
  const showGitLabPermissions = selectedType === 'gitlab' && accessMode === 'admin'
  const isMembersMode = accessMode === 'members'
  const apiKeyConfig = connectorConfig ? getConnectorApiKeyConfig(connectorConfig.auth) : undefined
  /** A key connector's saved-credential alternative, such as Amazon S3's saved AWS credential. */
  const savedCredentialConfig =
    connectorConfig?.auth.mode === 'apiKey' ? connectorConfig.auth.savedCredential : undefined
  const isApiKeyMode =
    connectorConfig?.auth.mode === 'apiKey'
      ? !savedCredentialConfig || useApiKey
      : Boolean(apiKeyConfig && !isMembersMode && useApiKey)
  const { admin: allowAdmin, members: allowMembers } = connectorConfig
    ? getConnectorAccessAvailability(connectorConfig, availability.integrationAvailability, {
        memberAccessAvailable,
        mirroredAccessAvailable,
        oauthServiceAvailability: availability.oauthServiceAvailability,
        isIntegrationAvailabilityReady: availability.isReady,
      })
    : { admin: false, members: false }
  /** The entry point chose a method this deployment no longer offers. */
  const lockedUnavailable = Boolean(
    lockedAccessMode &&
      availability.isReady &&
      !(lockedAccessMode === 'admin' ? allowAdmin : allowMembers)
  )
  const needsSlackSetup = selectedType === 'slack' && isMembersMode
  const sourceAccounts = useSourceAccounts(canAdmin && needsSlackSetup ? scope : undefined).data
  const slackConfigured =
    sourceAccounts?.credentialGroup?.status === 'active' &&
    sourceAccounts.credentialGroup.options.some(
      (option) =>
        option.provider === 'slack' &&
        option.status === 'active' &&
        option.configurationStatus === 'ready'
    )
  const slackSetupRequired = needsSlackSetup && !slackConfigured
  const hiddenCapFieldIds = derivedAclCapFieldIds(connectorConfig, accessMode)
  const isApiKeyOptional =
    connectorConfig?.auth.mode === 'apiKey' && connectorConfig.auth.optional === true
  const credentialServiceId =
    connectorConfig?.auth.mode === 'oauth'
      ? connectorConfig.auth.provider
      : savedCredentialConfig?.provider
  const providerId = credentialServiceId ? getProviderIdFromServiceId(credentialServiceId) : null

  const browsePersonalAccounts =
    isMembersMode && (selectedType === 'jira' || selectedType === 'confluence')
  const credentialsQuery = useOAuthCredentials(providerId ?? undefined, {
    enabled: Boolean(connectorConfig) && !isApiKeyMode,
    purpose: browsePersonalAccounts ? 'browsing' : undefined,
    ...owner,
  })
  useCredentialRefreshTriggers(credentialsQuery.refetch, providerId ?? '', scope)
  const rawCredentials = credentialsQuery.data ?? []
  const credentials = rawCredentials.filter(
    (credential) =>
      (browsePersonalAccounts && credential.type === 'managed_oauth') ||
      !connectorConfig ||
      isConnectorCredentialTypeAllowed(connectorConfig.auth, accessMode, credential.type)
  )
  const oauthAllowed = Boolean(
    connectorConfig?.auth.mode === 'oauth' &&
      isConnectorCredentialTypeAllowed(connectorConfig.auth, accessMode, 'oauth')
  )
  const requiresServiceAccount =
    accessMode === 'admin' && connectorConfig?.auth.mode === 'oauth' && !oauthAllowed
  /** A group that withholds personal credentials leaves the viewer only the accounts already shared. */
  const canConnectOAuth = oauthAllowed && canConnectAccount
  const serviceAccount = connectorServiceAccount({
    connectorConfig,
    providerId,
    offered: isSearchIndex || requiresServiceAccount || Boolean(savedCredentialConfig),
    integrationAvailability: availability.integrationAvailability,
    docsUrl,
  })
  const credentialId =
    selectedCredentialId && credentials.some((credential) => credential.id === selectedCredentialId)
      ? selectedCredentialId
      : credentials.length === 1
        ? (credentials[0]?.id ?? null)
        : null
  const installations = credentials.filter(
    (credential) => credential.provider === GITHUB_INSTALLATION_PROVIDER_ID
  )
  const installationCredentialId = contentCredentialId
    ? (installations.find((credential) => credential.id === contentCredentialId)?.id ?? null)
    : installations.length === 1
      ? (installations[0]?.id ?? null)
      : null
  /** The account that supplies a members-mode source's content, or its GitHub installation. */
  const effectiveContentCredentialId = canSetUpGitHubInstallation
    ? installationCredentialId
    : contentCredentialId

  const config = useConnectorConfigFields({
    connectorConfig,
    accessMode,
    initialSourceConfig: {
      ...startingSourceConfig(connectorConfig, isSearchIndex),
      ...draft?.sourceConfig,
    },
    initialCanonicalModes: draft?.canonicalModes,
    initialSelectionLabels: draft?.selectionLabels,
  })

  /** Another installation's repositories differ, so switching clears the chosen repository. */
  function selectInstallation(installationId: string) {
    if (installationId !== installationCredentialId) config.handleFieldChange('repository', '')
    setContentCredentialId(installationId)
  }

  const githubSetup = useGitHubInstallationSetup({
    organizationId:
      canSetUpGitHubInstallation && scope.kind === 'organization'
        ? scope.organizationId
        : undefined,
    onConnected: selectInstallation,
  })

  const indexingCredentialId = isApiKeyMode
    ? null
    : isMembersMode
      ? effectiveContentCredentialId
      : credentialId
  const indexingCredential = credentials.find(
    (credential) => credential.id === indexingCredentialId
  )
  const isFieldVisible = (field: ConnectorConfigField) =>
    config.isFieldVisible(field) &&
    isConnectorFieldForAuth(field, isApiKeyMode) &&
    (connectorConfig?.auth.mode !== 'oauth' ||
      connectorConfig.auth.serviceAccountSubjectFieldId !== field.id ||
      indexingCredential?.type === 'service_account')
  const showCredentialPicker =
    !canSetUpGitHubInstallation &&
    (!isMembersMode ||
      Boolean(
        connectorConfig?.configFields.some(
          (field) => field.type === 'selector' && isFieldVisible(field)
        )
      ))
  const isOptionalSetupField = (field: ConnectorConfigField) =>
    (isSearchIndex || connectorConfig?.supportedAccessModes?.length === 1) &&
    field.setupGroup === 'options' &&
    Boolean(connectorConfig && !isConnectorFieldRequired(field, connectorConfig, accessMode))
  const hasOptionalSetupFields = Boolean(
    connectorConfig?.configFields.some(
      (field) =>
        isOptionalSetupField(field) && isFieldVisible(field) && !hiddenCapFieldIds.has(field.id)
    )
  )

  function saveDraft() {
    useConnectorSetupStore.getState().saveDraft(setupDraftKey, {
      sourceConfig: config.sourceConfig,
      selectionLabels: config.selectionLabels,
      canonicalModes: config.canonicalModes,
      accessMode,
      credentialId,
      contentCredentialId: effectiveContentCredentialId,
      disabledTagIds: Array.from(disabledTagIds),
      savedAt: Date.now(),
    })
  }

  function clearDraft() {
    useConnectorSetupStore.getState().clearDraft(setupDraftKey)
  }

  function close() {
    clearDraft()
    gitlabPermissions.reset()
    setApiKey('')
    onClose()
  }

  /** Keeps the draft through the provider's round trip, which returns to this form. */
  function connectAccount() {
    saveDraft()
    setConnecting(true)
  }

  /** Fills the picker that asked for the new service account. */
  function serviceAccountAdded(addedId: string) {
    if (serviceAccountFor === 'content') setContentCredentialId(addedId)
    else setSelectedCredentialId(addedId)
    setServiceAccountFor(null)
  }

  function selectType(type: string) {
    clearDraft()
    gitlabPermissions.reset()
    const meta = CONNECTOR_META_REGISTRY[type]
    setSelectedType(type)
    config.setSourceConfig(startingSourceConfig(meta, isSearchIndex))
    setSelectedCredentialId(null)
    setContentCredentialId(null)
    setAccessMode(initialConnectorAccessMode(meta, defaultAccessMode(meta, isSearchIndex)))
    setApiKey('')
    setUseApiKey(!isSearchIndex)
    setDisabledTagIds(new Set())
    config.setCanonicalModes({})
    setSearchTerm('')
    setStep('configure')
    onConnectorTypeChange?.(type)
  }

  function back() {
    clearDraft()
    setStep('select-type')
    onConnectorTypeChange?.('')
  }

  const hasRequiredCredential = isApiKeyMode
    ? isApiKeyOptional || Boolean(apiKey.trim())
    : canSetUpGitHubInstallation
      ? Boolean(installationCredentialId)
      : isMembersMode || Boolean(credentialId)
  const hasSearchAccess =
    !isSearchIndex ||
    Boolean(
      connectorConfig?.search &&
        accessMode !== 'workspace' &&
        (!isMembersMode || allowMembers) &&
        (accessMode !== 'admin' || allowAdmin)
    )
  const canSubmit = Boolean(
    connectorConfig &&
      hasRequiredCredential &&
      (!showGitLabPermissions || gitlabPermissions.complete) &&
      hasSearchAccess &&
      (accessMode !== 'admin' || allowAdmin) &&
      (!isMembersMode || allowMembers) &&
      !slackSetupRequired &&
      !githubSetup.pending &&
      connectorConfig.configFields.every(
        (field) =>
          !isConnectorFieldRequired(field, connectorConfig, accessMode) ||
          !isFieldVisible(field) ||
          hiddenCapFieldIds.has(field.id) ||
          config.isFieldPopulated(field)
      )
  )

  /** Key-only settings typed before switching to a saved credential are never sent with it. */
  const keyOnlyFieldIds = new Set(
    (connectorConfig?.configFields ?? [])
      .filter((field) => !isConnectorFieldForAuth(field, isApiKeyMode))
      .map((field) => field.canonicalParamId ?? field.id)
  )

  /**
   * Creates the connector; a refusal rejects with the server's reason and keeps the draft. Resolves
   * `undefined` when nothing was created, a cancelled request included.
   */
  async function submit(): Promise<ConnectorData | undefined> {
    if (!selectedType || !canSubmit) return undefined
    const resolved: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(config.resolveSourceConfig())) {
      if (hiddenCapFieldIds.has(key) || keyOnlyFieldIds.has(key)) continue
      if (Array.isArray(value)) {
        if (value.length > 0) resolved[key] = value
      } else if (typeof value === 'string') {
        if (value) resolved[key] = value
      } else if (value !== undefined && value !== null) resolved[key] = value
    }
    if (disabledTagIds.size > 0) resolved.disabledTagIds = Array.from(disabledTagIds)
    if (Object.keys(config.canonicalModes).length > 0)
      resolved._canonicalModes = config.canonicalModes
    let connector: ConnectorData
    try {
      connector = await createConnector.mutateAsync({
        knowledgeBaseId,
        connectorType: selectedType,
        ...(showGitLabPermissions
          ? {
              permissionConfig: gitlabPermissions.input,
              organizationId: scope.kind === 'organization' ? scope.organizationId : undefined,
              onDiscovery: gitlabPermissions.setDiscovery,
            }
          : {}),
        accessMode,
        ...(isApiKeyMode
          ? apiKey.trim()
            ? { apiKey }
            : {}
          : { credentialId: indexingCredentialId ?? undefined }),
        sourceConfig: resolved,
        syncIntervalMinutes: syncInterval,
      })
    } catch (error) {
      if (toError(error).name === 'AbortError') return undefined
      throw error
    }
    clearDraft()
    gitlabPermissions.reset()
    setApiKey('')
    return connector
  }

  const term = searchTerm.toLowerCase().trim()
  const isListed = (meta: ConnectorMeta) =>
    (!isSearchIndex || meta.search) &&
    (meta.name.toLowerCase().includes(term) || meta.description.toLowerCase().includes(term))
  const availableEntries = CONNECTOR_ENTRIES.filter(
    ([type, meta]) => isListed(meta) && connectorAccess.isAvailable(type)
  )
  const requestableEntries = connectorAccess.requestable.flatMap(({ type, pendingRequestId }) => {
    const meta = CONNECTOR_META_REGISTRY[type]
    return meta && isListed(meta) ? [{ type, meta, pendingRequestId }] : []
  })

  return {
    step,
    back,
    selectType,
    searchTerm,
    setSearchTerm,
    availableEntries,
    requestableEntries,
    connectorAccess,
    requestHref: (requestId: string) => getMyAccessRequestHref(scope, requestId),
    isSearchIndex,
    knowledgeBaseId,
    selectedType,
    connectorConfig,
    title,
    description,
    docsUrl,
    searchLabels,
    scope,
    canAdmin,
    hasMaxAccess,
    memberAccessAvailable,
    mirroredAccessAvailable,
    accessMode,
    setAccessMode,
    accessLocked: Boolean(lockedAccessMode),
    lockedUnavailable,
    allowAdmin,
    allowMembers,
    isMembersMode,
    availability,
    slackSetupRequired,
    apiKeyConfig,
    savedCredentialConfig,
    apiKey,
    setApiKey,
    isApiKeyMode,
    setUseApiKey,
    providerId,
    credentials,
    rawCredentials,
    credentialsQuery,
    credentialId,
    setSelectedCredentialId,
    contentCredentialId: effectiveContentCredentialId,
    setContentCredentialId,
    canConnectOAuth,
    connecting,
    setConnecting,
    connectAccount,
    serviceAccount,
    serviceAccountFor,
    setServiceAccountFor,
    serviceAccountAdded,
    canSetUpGitHubInstallation,
    installations,
    githubSetup,
    selectInstallation,
    showCredentialPicker,
    config,
    isFieldVisible,
    isOptionalSetupField,
    hasOptionalSetupFields,
    hiddenCapFieldIds,
    showGitLabPermissions,
    gitlabPermissions,
    disabledTagIds,
    setDisabledTagIds,
    syncInterval,
    setSyncInterval,
    creating: createConnector.isPending,
    canSubmit,
    submit,
    saveDraft,
    close,
  }
}

/** The add form a connector setup surface renders. */
export type AddConnectorForm = ReturnType<typeof useAddConnectorForm>
