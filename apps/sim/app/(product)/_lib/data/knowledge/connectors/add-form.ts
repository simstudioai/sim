'use client'

import { useState } from 'react'
import type { ConnectorAccessMode, ConnectorData } from '@/lib/api/contracts/knowledge/connectors'
import { resourceScopeFields } from '@/lib/core/resource-scope'
import {
  derivedAclCapFieldIds,
  isConnectorFieldRequired,
} from '@/lib/knowledge/connectors/access-fields'
import { initialConnectorAccessMode } from '@/lib/knowledge/connectors/access-modes'
import { getProviderIdFromServiceId, type OAuthProvider } from '@/lib/oauth'
import { getSearchConnectionLabels } from '@/lib/sim-search/connection-labels'
import { getConnectorAccessAvailability } from '@/lib/sim-search/connectors'
import { SIM_SEARCH_SYNC_INTERVAL_MINUTES } from '@/lib/sim-search/constants'
import { liveSearchSourceMeta } from '@/lib/sim-search/live/source-settings'
import {
  useConnectorAvailability,
  useConnectorScope,
} from '@/app/(product)/_lib/data/knowledge/connectors/scope'
import { connectorServiceAccount } from '@/app/(product)/_lib/data/knowledge/connectors/service-account'
import { useWorkspaceCapabilities } from '@/app/(product)/_lib/data/workspace-capabilities'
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
import { useOAuthReturnForKBConnectors } from '@/hooks/use-oauth-return'
import { useConnectorSetupStore } from '@/stores/connector-setup/store'

/** Every source the registry offers, in its order. */
const CONNECTOR_ENTRIES = Object.entries(CONNECTOR_META_REGISTRY)

/** The settings a new connector's form starts from; a Search source adds its own defaults. */
export function startingSourceConfig(
  meta: Pick<ConnectorMeta, 'defaultSourceConfig' | 'searchDefaultSourceConfig'> | null | undefined,
  isSearchIndex: boolean | undefined
): Record<string, string> {
  return {
    ...meta?.defaultSourceConfig,
    ...(isSearchIndex ? meta?.searchDefaultSourceConfig : undefined),
  }
}

interface AddConnectorFormOptions {
  workspaceId: string
  knowledgeBaseId: string
  isSearchIndex: boolean
  initialConnectorType?: string
  onConnectorTypeChange: (connectorType: string) => void
  onClose: () => void
}

/**
 * A new connector's form, as the legacy Add connector dialog keeps it: the source, how it connects
 * and authenticates, its configuration and metadata tags, and how often it syncs. The draft is saved
 * before an OAuth round trip and restored when the page reopens the dialog for the same source.
 */
export function useAddConnectorForm({
  workspaceId,
  knowledgeBaseId,
  isSearchIndex,
  initialConnectorType,
  onConnectorTypeChange,
  onClose,
}: AddConnectorFormOptions) {
  const setupDraftKey = `knowledge-base:${knowledgeBaseId}`
  const { isCapabilityAllowed } = useWorkspaceCapabilities(workspaceId)
  /** A link to one connector opens its form only when the viewer's group allows it. */
  const initialType =
    initialConnectorType &&
    CONNECTOR_META_REGISTRY[initialConnectorType] &&
    isCapabilityAllowed('knowledge.connectors', initialConnectorType) &&
    (!isSearchIndex || CONNECTOR_META_REGISTRY[initialConnectorType]?.search)
      ? initialConnectorType
      : null
  const { scope, canAdmin, memberAccessAvailable, mirroredAccessAvailable, hasMaxAccess } =
    useConnectorScope(workspaceId)
  const owner = resourceScopeFields(scope)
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
  const [accessMode, setAccessMode] = useState<ConnectorAccessMode>(() =>
    initialConnectorAccessMode(
      initialType ? CONNECTOR_META_REGISTRY[initialType] : undefined,
      draft?.accessMode ??
        (isSearchIndex
          ? initialType && CONNECTOR_META_REGISTRY[initialType]?.auth.mode === 'apiKey'
            ? 'admin'
            : 'members'
          : 'workspace')
    )
  )
  const [disabledTagIds, setDisabledTagIds] = useState<ReadonlySet<string>>(
    () => new Set(draft?.disabledTagIds)
  )
  const [showMore, setShowMore] = useState(false)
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

  const connectorConfig = liveSearchSourceMeta(
    selectedType ? (CONNECTOR_META_REGISTRY[selectedType] ?? null) : null,
    isSearchIndex,
    { githubInstallation: false }
  )
  const docsUrl = isSearchIndex ? connectorConfig?.searchDocsUrl : undefined
  const searchLabels =
    isSearchIndex && selectedType ? getSearchConnectionLabels(selectedType, accessMode) : undefined
  const title = searchLabels?.title ?? `Configure ${connectorConfig?.name ?? ''}`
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
  const providerId = credentialServiceId
    ? (getProviderIdFromServiceId(credentialServiceId) as OAuthProvider)
    : null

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
  const canConnectOAuth = Boolean(
    connectorConfig?.auth.mode === 'oauth' &&
      isConnectorCredentialTypeAllowed(connectorConfig.auth, accessMode, 'oauth')
  )
  const requiresServiceAccount =
    accessMode === 'admin' && connectorConfig?.auth.mode === 'oauth' && !canConnectOAuth
  /** A group that withholds personal credentials leaves the viewer only the accounts already shared. */
  const canAddOAuthAccount = canConnectOAuth && isCapabilityAllowed('credentials.personal')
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

  const indexingCredentialId = isApiKeyMode
    ? null
    : isMembersMode
      ? contentCredentialId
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
    !isMembersMode ||
    Boolean(
      connectorConfig?.configFields.some(
        (field) => field.type === 'selector' && isFieldVisible(field)
      )
    )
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
      contentCredentialId,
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

  function selectType(type: string) {
    clearDraft()
    gitlabPermissions.reset()
    const meta = CONNECTOR_META_REGISTRY[type]
    setSelectedType(type)
    config.setSourceConfig(startingSourceConfig(meta, isSearchIndex))
    setSelectedCredentialId(null)
    setContentCredentialId(null)
    setAccessMode(
      initialConnectorAccessMode(
        meta,
        isSearchIndex ? (meta?.auth.mode === 'apiKey' ? 'admin' : 'members') : 'workspace'
      )
    )
    setApiKey('')
    setUseApiKey(!isSearchIndex)
    setDisabledTagIds(new Set())
    setShowMore(false)
    config.setCanonicalModes({})
    setSearchTerm('')
    setStep('configure')
    onConnectorTypeChange(type)
  }

  function back() {
    clearDraft()
    setStep('select-type')
    onConnectorTypeChange('')
  }

  const hasRequiredCredential = isApiKeyMode
    ? isApiKeyOptional || Boolean(apiKey.trim())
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

  /** Creates the connector; a refusal rejects with the server's reason and keeps the draft. */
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
    const connector = await createConnector.mutateAsync({
      knowledgeBaseId,
      connectorType: selectedType,
      ...(showGitLabPermissions ? { permissionConfig: gitlabPermissions.input } : {}),
      accessMode,
      ...(isApiKeyMode
        ? apiKey.trim()
          ? { apiKey }
          : {}
        : { credentialId: (isMembersMode ? contentCredentialId : credentialId) ?? undefined }),
      sourceConfig: resolved,
      syncIntervalMinutes: syncInterval,
    })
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
    selectedType,
    connectorConfig,
    title,
    docsUrl,
    searchLabels,
    scope,
    canAdmin,
    hasMaxAccess,
    memberAccessAvailable,
    mirroredAccessAvailable,
    accessMode,
    setAccessMode,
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
    contentCredentialId,
    setContentCredentialId,
    canConnectOAuth: canAddOAuthAccount,
    serviceAccount,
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
    showMore,
    setShowMore,
    syncInterval,
    setSyncInterval,
    creating: createConnector.isPending,
    canSubmit,
    submit,
    saveDraft,
    close,
  }
}
