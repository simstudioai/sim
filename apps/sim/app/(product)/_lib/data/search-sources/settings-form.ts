'use client'

import { useCallback, useMemo, useState } from 'react'
import { createLogger } from '@sim/logger'
import { isEqual } from 'es-toolkit'
import type { UpdateConnectorBody } from '@/lib/api/contracts/knowledge/connectors'
import type { ResourceScope } from '@/lib/core/resource-scope'
import {
  derivedAclCapFieldIds,
  isConnectorFieldRequired,
} from '@/lib/knowledge/connectors/access-fields'
import { isContentEngineAccessMode } from '@/lib/knowledge/connectors/access-modes'
import { CREDENTIAL_REMOVED_SYNC_ERROR } from '@/lib/knowledge/connectors/sync-limits'
import { getConnectorAccessAvailability } from '@/lib/sim-search/connectors'
import { liveSearchSourceMeta } from '@/lib/sim-search/live/source-settings'
import {
  readSourceSelectionLabels,
  SOURCE_LABELS_KEY,
  type SourceSelectionLabel,
  type SourceSelectionLabels,
} from '@/lib/sim-search/source-identity'
import {
  useConnectorScope,
  useSearchAvailability,
} from '@/app/(product)/_lib/data/search-sources/scope'
import type { ConnectorAccessSelection } from '@/app/(product)/_lib/data/search-sources/types'
import { isConnectorCredentialTypeAllowed, isConnectorFieldForAuth } from '@/connectors/auth'
import {
  type GitLabPermissionForm,
  useGitLabPermissionForm,
} from '@/connectors/gitlab/permission-config/use-permission-form'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import type { ConnectorConfigField, ConnectorMeta } from '@/connectors/types'
import {
  type ConfigFieldMap,
  type ConfigFieldValue,
  useConnectorConfigFields,
} from '@/hooks/kb/connectors/use-connector-config-fields'
import {
  type ConnectorData,
  isConnectorSyncingOrPending,
  useUpdateConnector,
  useUpdateConnectorAccess,
} from '@/hooks/queries/kb/connectors'

const logger = createLogger('ConnectorSettingsForm')

/** Keys injected by the sync engine or modal state — not user-editable */
const INTERNAL_CONFIG_KEYS = new Set([
  'tagSlotMapping',
  'disabledTagIds',
  '_canonicalModes',
  SOURCE_LABELS_KEY,
])

const CANONICAL_MODES_KEY = '_canonicalModes'

/** What the connector settings form hands the fields it renders. */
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

function currentAccess(connector: ConnectorData): ConnectorAccessSelection {
  if (connector.accessMode === 'members') return { accessMode: 'members' }
  if (connector.accessMode === 'admin') return { accessMode: 'admin' }
  return { accessMode: 'workspace' }
}

function readPersistedCanonicalModes(
  sourceConfig: Record<string, unknown>
): Record<string, 'basic' | 'advanced'> {
  const raw = sourceConfig[CANONICAL_MODES_KEY]
  if (!raw || typeof raw !== 'object') return {}
  const result: Record<string, 'basic' | 'advanced'> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === 'basic' || value === 'advanced') result[key] = value
  }
  return result
}

/**
 * Equality for sourceConfig values, including serialized source-label metadata.
 *
 * Empty string, empty array, and nullish are treated as equivalent to absence.
 * When either side is an array (multi-value field), both sides are normalized
 * to string[] via CSV-split-and-trim so a persisted legacy scalar `"ENG"`
 * compares equal to an in-memory `["ENG"]` and a persisted CSV `"ENG,PROJ"`
 * compares equal to `["ENG","PROJ"]`. Without this, opening edit on a
 * pre-multi-select connector would falsely show unsaved changes.
 */
function valuesEqual(a: unknown, b: unknown): boolean {
  const isEmpty = (v: unknown): boolean => {
    if (v == null) return true
    if (Array.isArray(v)) return v.length === 0
    if (typeof v === 'string') return v.trim() === ''
    return false
  }
  if (isEmpty(a) && isEmpty(b)) return true

  const toArray = (v: unknown): string[] | null => {
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string')
    if (typeof v === 'string') {
      return v.split(',').flatMap((s) => {
        const t = s.trim()
        return t ? [t] : []
      })
    }
    return null
  }

  if (Array.isArray(a) || Array.isArray(b)) {
    const arrA = toArray(a) ?? []
    const arrB = toArray(b) ?? []
    if (arrA.length !== arrB.length) return false
    /**
     * Order-insensitive: the multi-select UI does not guarantee insertion order
     * matches the server-returned order, so `["PROD","ENG"]` and `["ENG","PROD"]`
     * should be treated as equal to avoid a false unsaved-changes state.
     */
    const setA = new Set(arrA)
    return arrB.every((v) => setA.has(v))
  }
  if (typeof a === 'object' || typeof b === 'object') return isEqual(a, b)
  return a === b
}

function didCanonicalModesChange(
  current: Record<string, 'basic' | 'advanced'>,
  persisted: Record<string, 'basic' | 'advanced'>
): boolean {
  const keys = new Set([...Object.keys(persisted), ...Object.keys(current)])
  for (const key of keys) {
    if ((current[key] ?? 'basic') !== (persisted[key] ?? 'basic')) return true
  }
  return false
}

interface UseConnectorSettingsFormOptions {
  scope: ResourceScope
  knowledgeBaseId: string
  isSearchIndex?: boolean
  connector: ConnectorData
  onSaved: (connector: ConnectorData) => void
  syncing?: boolean
}

/** Editable connector settings shared by the source page and knowledge-base modal. */
export function useConnectorSettingsForm({
  scope: explicitScope,
  knowledgeBaseId,
  isSearchIndex = false,
  connector,
  onSaved,
  syncing = isConnectorSyncingOrPending(connector),
}: UseConnectorSettingsFormOptions) {
  const liveSearch = isSearchIndex
  const connectorConfig = liveSearchSourceMeta(
    CONNECTOR_META_REGISTRY[connector.connectorType] ?? null,
    Boolean(liveSearch),
    {
      githubInstallation:
        connector.connectorType === 'github' &&
        typeof connector.sourceConfig.githubRepositoryId === 'string',
    }
  )

  const [syncInterval, setSyncInterval] = useState(connector.syncIntervalMinutes)
  const [access, setAccess] = useState<ConnectorAccessSelection>(() => currentAccess(connector))
  const [workspaceCredentialId, setWorkspaceCredentialId] = useState<string | null>(null)
  const [contentCredentialId, setContentCredentialId] = useState<string | null>(
    connector.accessMode === 'members' ? connector.credentialId : null
  )
  const [error, setError] = useState<string | null>(null)
  const gitlabPermissions = useGitLabPermissionForm(
    connector.permissionConfig ?? {
      provider: 'gitlab',
      mode: 'administrator',
      revision: 0,
      userMapping: null,
      projectPermissions: null,
    }
  )
  const showGitLabPermissions =
    connector.connectorType === 'gitlab' && connector.accessMode === 'admin'

  /**
   * Seeds from the stored canonical config. For canonical-pair fields (selector +
   * manual input), both field IDs get the same value so toggling preserves it.
   * Captured once on mount; editing state is owned by the hook afterward.
   */
  const [initialSourceConfig] = useState<ConfigFieldMap>(() => {
    const config: ConfigFieldMap = {}
    if (!connectorConfig) {
      for (const [key, value] of Object.entries(connector.sourceConfig)) {
        if (INTERNAL_CONFIG_KEYS.has(key)) continue
        if (Array.isArray(value)) {
          config[key] = value.filter((v): v is string => typeof v === 'string')
        } else {
          config[key] = String(value ?? '')
        }
      }
      return config
    }
    for (const field of connectorConfig.configFields) {
      const canonicalId = field.canonicalParamId ?? field.id
      if (INTERNAL_CONFIG_KEYS.has(canonicalId)) continue
      const rawValue = connector.sourceConfig[canonicalId]
      if (rawValue === undefined) continue
      if (field.multi) {
        if (Array.isArray(rawValue)) {
          config[field.id] = rawValue.filter((v): v is string => typeof v === 'string')
        } else if (typeof rawValue === 'string') {
          config[field.id] = rawValue.split(',').flatMap((s) => {
            const t = s.trim()
            return t ? [t] : []
          })
        } else {
          config[field.id] = []
        }
      } else {
        config[field.id] = String(rawValue ?? '')
      }
    }
    return config
  })

  const [initialCanonicalModes] = useState<Record<string, 'basic' | 'advanced'>>(() =>
    readPersistedCanonicalModes(connector.sourceConfig)
  )
  const [initialSelectionLabels] = useState(() =>
    connectorConfig ? readSourceSelectionLabels(connectorConfig, connector.sourceConfig) : {}
  )

  const {
    sourceConfig,
    selectionLabels,
    canonicalModes,
    canonicalGroups,
    isFieldVisible,
    isFieldPopulated,
    handleFieldChange,
    toggleCanonicalMode,
    resolveSourceConfig,
  } = useConnectorConfigFields({
    connectorConfig,
    accessMode: access.accessMode,
    initialSourceConfig,
    initialCanonicalModes,
    initialSelectionLabels,
  })

  /**
   * A key connector that syncs with its saved credential, or did until the credential was
   * removed: its credential stays replaceable here while saved-credential setup is enabled,
   * and its key-only settings do not apply.
   */
  const usesSavedCredential =
    connectorConfig?.auth.mode === 'apiKey' &&
    Boolean(connectorConfig.auth.savedCredential) &&
    (Boolean(connector.credentialId) || connector.lastSyncError === CREDENTIAL_REMOVED_SYNC_ERROR)
  const isAuthFieldVisible = (field: ConnectorConfigField) =>
    isFieldVisible(field) && isConnectorFieldForAuth(field, !usesSavedCredential)

  const { scope, canAdmin, memberAccessAvailable, mirroredAccessAvailable, hasMaxAccess } =
    useConnectorScope(explicitScope)
  const { mutate: updateConnector, isPending: isSavingSettings } = useUpdateConnector()
  const { mutate: updateAccess, isPending: isSwitchingAccess } = useUpdateConnectorAccess()
  const isSaving = isSavingSettings || isSwitchingAccess
  const {
    integrationAvailability,
    oauthServiceAvailability,
    isIntegrationAvailabilityReady,
    isIntegrationAvailabilityFetching,
    integrationAvailabilityError,
    refetchIntegrationAvailability,
  } = useSearchAvailability()
  const { admin: allowAdmin, members: allowMembers } = connectorConfig
    ? getConnectorAccessAvailability(connectorConfig, integrationAvailability, {
        memberAccessAvailable,
        mirroredAccessAvailable,
        oauthServiceAvailability,
        isIntegrationAvailabilityReady,
      })
    : { admin: false, members: false }
  const persistedAccess = currentAccess(connector)
  const docsUrl = isSearchIndex ? connectorConfig?.searchDocsUrl : undefined
  const searchSourceSupported = !isSearchIndex || connectorConfig?.search === true
  const searchAccessAllowed = !isSearchIndex || access.accessMode !== 'workspace'
  const searchSettingsAllowed =
    searchSourceSupported && (!isSearchIndex || persistedAccess.accessMode !== 'workspace')
  const searchSetupError = !searchSourceSupported
    ? 'This source is not supported in Search. Use a separate knowledge base.'
    : !searchAccessAllowed
      ? 'Choose Member accounts or Admin or service account for Search.'
      : null
  /** Keep existing permission-scoped settings visible after their feature is disabled. */
  const showAccessField =
    memberAccessAvailable || mirroredAccessAvailable || persistedAccess.accessMode !== 'workspace'

  const accessModeChanged = persistedAccess.accessMode !== access.accessMode
  const accessDirty =
    accessModeChanged ||
    (isContentEngineAccessMode(access.accessMode) &&
      workspaceCredentialId !== null &&
      workspaceCredentialId !== connector.credentialId) ||
    (access.accessMode === 'members' &&
      contentCredentialId !== (connector.accessMode === 'members' ? connector.credentialId : null))
  const accountChanged =
    accessDirty && !accessModeChanged && isContentEngineAccessMode(access.accessMode)
  /** Exposes credential selection for mode changes and administrator credential recovery. */
  const needsWorkspaceCredential =
    usesSavedCredential ||
    (connectorConfig?.auth.mode === 'oauth' &&
      isContentEngineAccessMode(access.accessMode) &&
      (persistedAccess.accessMode === 'members' ||
        !isConnectorCredentialTypeAllowed(connectorConfig.auth, access.accessMode, 'oauth')))
  const missingAdminField =
    accessDirty && access.accessMode === 'admin'
      ? connectorConfig?.configFields.find((field) => {
          const config = accessModeChanged ? connector.sourceConfig : resolveSourceConfig()
          const value = config[field.canonicalParamId ?? field.id]
          return (
            !field.required &&
            isConnectorFieldRequired(field, connectorConfig, 'admin') &&
            (typeof value !== 'string' || !value.trim())
          )
        })
      : undefined
  const accessSetupHint = missingAdminField
    ? `Set ${missingAdminField.title} and save before changing the connection method.`
    : undefined
  const accessComplete =
    searchSourceSupported &&
    searchAccessAllowed &&
    !missingAdminField &&
    (access.accessMode === 'workspace' ||
      (access.accessMode === 'members' ? allowMembers : allowAdmin)) &&
    (!accessDirty || !needsWorkspaceCredential || Boolean(workspaceCredentialId))
  /** A disabled member sync is re-enabled by applying the current binding again. */
  const canReenableMemberSync =
    !liveSearch &&
    !accessDirty &&
    connector.accessMode === 'members' &&
    connector.memberSyncStatus === 'disabled'
  const hiddenCapFieldIds = derivedAclCapFieldIds(connectorConfig, access.accessMode)
  const settingsComplete = connectorConfig?.configFields.every(
    (field) =>
      !isConnectorFieldRequired(field, connectorConfig, persistedAccess.accessMode) ||
      !isAuthFieldVisible(field) ||
      hiddenCapFieldIds.has(field.id) ||
      isFieldPopulated(field)
  )

  const persistedCanonicalModes = useMemo(
    () => readPersistedCanonicalModes(connector.sourceConfig),
    [connector.sourceConfig]
  )

  const hasChanges =
    (showGitLabPermissions && gitlabPermissions.dirty) ||
    syncInterval !== connector.syncIntervalMinutes ||
    didCanonicalModesChange(canonicalModes, persistedCanonicalModes) ||
    Object.entries(resolveSourceConfig()).some(
      ([key, value]) =>
        !hiddenCapFieldIds.has(key) && !valuesEqual(connector.sourceConfig[key], value)
    )

  const {
    apiKey: permissionApiKey,
    complete: permissionsComplete,
    dirty: permissionsDirty,
    input: permissionInput,
    setDiscovery,
    reset: resetPermissions,
  } = gitlabPermissions

  const organizationId = scope.kind === 'organization' ? scope.organizationId : undefined
  const handleSave = useCallback(() => {
    if (
      !searchSettingsAllowed ||
      !settingsComplete ||
      (accessDirty && !accountChanged) ||
      (accountChanged && !accessComplete) ||
      syncing ||
      isSaving ||
      (showGitLabPermissions && !permissionsComplete)
    )
      return
    setError(null)

    const updates: UpdateConnectorBody = {}
    if (showGitLabPermissions && permissionsDirty) {
      updates.permissionConfig = permissionInput
      if (permissionApiKey.trim()) updates.apiKey = permissionApiKey
    }

    if (syncInterval !== connector.syncIntervalMinutes) {
      updates.syncIntervalMinutes = syncInterval
    }

    const resolved = resolveSourceConfig()
    const changedEntries: Record<string, unknown> = {}
    const saveHiddenFieldIds = derivedAclCapFieldIds(connectorConfig, access.accessMode)
    for (const [key, value] of Object.entries(resolved)) {
      if (saveHiddenFieldIds.has(key)) continue
      if (!valuesEqual(connector.sourceConfig[key], value)) changedEntries[key] = value
    }

    const modesChanged = didCanonicalModesChange(canonicalModes, persistedCanonicalModes)

    if (Object.keys(changedEntries).length > 0 || modesChanged) {
      const next: Record<string, unknown> = { ...connector.sourceConfig, ...changedEntries }
      for (const field of connectorConfig?.configFields ?? []) {
        const key = field.canonicalParamId ?? field.id
        if (field.condition && !Object.hasOwn(resolved, key)) delete next[key]
      }
      if (Object.keys(canonicalModes).length > 0) {
        next[CANONICAL_MODES_KEY] = canonicalModes
      } else {
        delete next[CANONICAL_MODES_KEY]
      }
      if (next[SOURCE_LABELS_KEY] === null) delete next[SOURCE_LABELS_KEY]
      updates.sourceConfig = next
    }

    if (accountChanged) {
      updateAccess(
        {
          knowledgeBaseId,
          connectorId: connector.id,
          access: {
            accessMode: access.accessMode,
            credentialId: workspaceCredentialId ?? connector.credentialId,
            sourceConfig: updates.sourceConfig,
            syncIntervalMinutes: updates.syncIntervalMinutes,
          },
        },
        {
          onSuccess: onSaved,
          onError: (err) => setError(err.message),
        }
      )
      return
    }

    if (Object.keys(updates).length === 0) {
      onSaved(connector)
      return
    }

    const groupConfig = updates.sourceConfig ?? connector.sourceConfig
    const discover =
      showGitLabPermissions &&
      organizationId &&
      groupConfig.scope === 'group' &&
      (updates.sourceConfig || updates.permissionConfig)
    if (discover) updates.permissionConfig = permissionInput
    updateConnector(
      {
        knowledgeBaseId,
        connectorId: connector.id,
        updates,
        ...(discover
          ? { organizationId, discoveryConfig: groupConfig, onDiscovery: setDiscovery }
          : {}),
      },
      {
        onSuccess: (updated) => {
          resetPermissions(updated.permissionConfig)
          onSaved(updated)
        },
        onError: (err) => {
          if (err.name === 'AbortError') return
          logger.error('Failed to update connector', { error: err.message })
          setError(err.message)
        },
      }
    )
  }, [
    access.accessMode,
    accessDirty,
    accountChanged,
    accessComplete,
    syncing,
    isSaving,
    updateAccess,
    workspaceCredentialId,
    canonicalModes,
    connector,
    connectorConfig,
    knowledgeBaseId,
    onSaved,
    permissionApiKey,
    permissionInput,
    setDiscovery,
    organizationId,
    permissionsComplete,
    permissionsDirty,
    persistedCanonicalModes,
    resetPermissions,
    resolveSourceConfig,
    searchSettingsAllowed,
    settingsComplete,
    showGitLabPermissions,
    syncInterval,
    updateConnector,
  ])

  /**
   * The mode switch is its own admin operation: it rewrites document access
   * and queues a run of the other engine, so it is applied on its own rather
   * than folded into a settings save that would race the run it starts.
   */
  const handleApplyAccess = useCallback(() => {
    if (!accessComplete) return
    setError(null)
    updateAccess(
      {
        knowledgeBaseId,
        connectorId: connector.id,
        access:
          access.accessMode === 'members'
            ? {
                accessMode: 'members',
                credentialId: contentCredentialId,
              }
            : {
                accessMode: access.accessMode,
                credentialId: workspaceCredentialId ?? connector.credentialId ?? undefined,
              },
      },
      {
        onSuccess: onSaved,
        onError: (err) => {
          logger.error('Failed to switch connector access', { error: err.message })
          setError(err.message)
        },
      }
    )
  }, [
    accessComplete,
    updateAccess,
    knowledgeBaseId,
    connector,
    access.accessMode,
    contentCredentialId,
    workspaceCredentialId,
    onSaved,
  ])

  const handleResetAccess = useCallback(() => {
    setAccess(currentAccess(connector))
    setWorkspaceCredentialId(null)
    setContentCredentialId(connector.accessMode === 'members' ? connector.credentialId : null)
  }, [connector])

  const saveBlockedReason =
    syncing && (hasChanges || accountChanged)
      ? 'Wait for the current sync to finish before saving.'
      : undefined

  const fieldsProps: ConnectorSettingsFieldsProps = {
    gitlabPermissions: showGitLabPermissions ? gitlabPermissions : undefined,
    availability: {
      error: integrationAvailabilityError,
      isFetching: isIntegrationAvailabilityFetching,
      isReady: isIntegrationAvailabilityReady,
      refetch: refetchIntegrationAvailability,
    },
    isSearchIndex,
    usesGitHubInstallation:
      connector.connectorType === 'github' &&
      typeof connector.sourceConfig.githubRepositoryId === 'string',
    connectorConfig,
    sourceConfig,
    selectionLabels,
    credentialId: connector.credentialId,
    canonicalGroups,
    canonicalModes,
    onToggleCanonicalMode: toggleCanonicalMode,
    onFieldChange: handleFieldChange,
    isFieldVisible: (field) => isAuthFieldVisible(field) && !hiddenCapFieldIds.has(field.id),
    syncInterval,
    setSyncInterval,
    hasMaxAccess,
    isSaving,
    error: error ?? searchSetupError,
    saveBlockedReason,
    access,
    onAccessChange: setAccess,
    canAdmin,
    showAccessField,
    allowMembers,
    allowAdmin,
    allowWorkspace: !isSearchIndex,
    canReenableMemberSync,
    accessDirty,
    accessModeChanged,
    accessComplete,
    accessSetupHint,
    isSwitchingAccess,
    onApplyAccess: handleApplyAccess,
    onResetAccess: handleResetAccess,
    contentCredentialId,
    onContentCredentialChange: setContentCredentialId,
    scope,
    needsWorkspaceCredential,
    workspaceCredentialId,
    onWorkspaceCredentialChange: setWorkspaceCredentialId,
  }

  return {
    displayName: connectorConfig?.name ?? connector.connectorType,
    icon: connectorConfig?.icon,
    docsUrl,
    dirty: hasChanges || accessDirty,
    saving: isSaving,
    saveBlockedReason,
    canSave:
      (hasChanges || accountChanged) &&
      (!accessDirty || (accountChanged && accessComplete)) &&
      !syncing &&
      !isSaving &&
      searchSettingsAllowed &&
      Boolean(settingsComplete) &&
      (!showGitLabPermissions || gitlabPermissions.complete),
    save: handleSave,
    fieldsProps,
  }
}
