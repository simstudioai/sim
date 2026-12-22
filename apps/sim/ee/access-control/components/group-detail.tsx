'use client'

import { useCallback, useMemo, useRef, useState } from 'react'
import {
  ChipConfirmModal,
  ChipDropdown,
  ChipInput,
  ChipModalTabs,
  Info,
  Label,
  Switch,
  toast,
} from '@sim/emcn'
import { ArrowLeft, Search } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryState } from 'nuqs'
import { getOrganizationSettingsHref } from '@/components/settings/navigation'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsGuardedLink } from '@/components/settings/settings-guarded-link'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import {
  type AccessRequestTarget,
  describeAccessRequestTarget,
  getAccessRequestTargetParents,
  getPermissionGroupAccessState,
  type PermissionGroupAccessState,
  validateAccessRequestTarget,
} from '@/lib/access-requests/targets'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { LIVE_SEARCH_SOURCE_TYPES } from '@/lib/knowledge/live/source-catalog'
import {
  isFeatureInertForGroup,
  PLATFORM_CATEGORY_ORDER,
  PLATFORM_FEATURES,
} from '@/lib/permission-groups/features'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import { resolveAgentDefaultModel } from '@/lib/permission-groups/model-access'
import {
  groupSearchParam,
  groupSearchUrlKeys,
  groupStatusParam,
  groupStatusUrlKeys,
  groupTabParam,
  groupTabUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { AgentDefault } from '@/ee/access-control/components/agent-default'
import { OAuthAppAllowlist } from '@/ee/access-control/components/oauth-app-allowlist'
import {
  BlockToolRow,
  ModelVendorRow,
  PermissionBulkSelect,
  PermissionGrid,
  PlatformPermissionRow,
  ProviderRow,
} from '@/ee/access-control/components/permission-rows'
import { ProjectIssueRestrictions } from '@/ee/access-control/components/project-issue-restrictions'
import { SearchSourceAllowlist } from '@/ee/access-control/components/search-source-allowlist'
import { WorkspaceSelect } from '@/ee/access-control/components/workspace-select'
import {
  CHAT_DEPLOY_AUTH_TYPE_OPTIONS,
  FILE_SHARE_AUTH_TYPE_OPTIONS,
  KNOWLEDGE_CONNECTOR_OPTIONS,
  useAccessItemCatalog,
} from '@/ee/access-control/hooks/access-catalog'
import {
  type PermissionGroup,
  type PermissionGroupWorkspaceRef,
  useDeletePermissionGroup,
  useUpdatePermissionGroup,
} from '@/ee/access-control/hooks/permission-groups'
import { withPermissionGroupAccessState } from '@/ee/access-control/utils/access-state'
import { SettingRow } from '@/ee/components/setting-row'
import { useAccessRequestSettings } from '@/hooks/queries/access-requests'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'

const logger = createLogger('AccessControlGroupDetail')

type ConfigTab = 'general' | 'providers' | 'blocks' | 'platform'

type StatusFilter = 'all' | 'enabled' | 'disabled' | 'requestable' | 'unavailable'

const STATUS_FILTER_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'Show all' },
  { value: 'enabled', label: 'Allowed' },
  { value: 'requestable', label: 'Can request' },
  { value: 'unavailable', label: 'Unavailable' },
]

function matchesStatusFilter(filter: StatusFilter, state: PermissionGroupAccessState) {
  return (
    filter === 'all' ||
    (filter === 'enabled'
      ? state === 'allowed'
      : filter === 'disabled'
        ? state !== 'allowed'
        : state === filter)
  )
}

interface StatusFilterChipProps {
  value: StatusFilter
  onChange: (value: StatusFilter) => void
}

function StatusFilterChip({ value, onChange }: StatusFilterChipProps) {
  return (
    <ChipDropdown
      value={value}
      onChange={(next) => onChange(next as StatusFilter)}
      options={
        value === 'disabled'
          ? [...STATUS_FILTER_OPTIONS, { value: 'disabled', label: 'Restricted' }]
          : STATUS_FILTER_OPTIONS
      }
      matchTriggerWidth={false}
      className='w-[140px] shrink-0 max-sm:min-w-0 max-sm:flex-1'
    />
  )
}

function sameSetting(before: unknown, after: unknown) {
  if (!Array.isArray(before) || !Array.isArray(after)) return before === after
  const members = new Set(before)
  const others = new Set(after)
  return members.size === others.size && [...members].every((member) => others.has(member))
}

/** The settings of `after` that differ from `before`. A list's order does not count. */
function changedSettings(
  before: PermissionGroupConfig,
  after: PermissionGroupConfig
): Partial<PermissionGroupConfig> {
  return Object.fromEntries(
    Object.entries(after).filter(
      ([key, value]) => !sameSetting(before[key as keyof PermissionGroupConfig], value)
    )
  )
}

interface GroupDetailProps {
  group: PermissionGroup
  /** Config keys of features this organization is not offered. */
  unavailableFeatures: readonly string[]
  /** Whether the organization has a default group for unlisted workspaces to fall back to. */
  hasDefaultGroup: boolean
  /** Workspace id → the name of another group already listing it. */
  claimedBy: ReadonlyMap<string, string>
  organizationId: string
  workspaceId?: string
  onBack: () => void
  onDeleted: () => void
}

/**
 * Full-surface, tabbed configuration view for a single permission group. Owns
 * its own editing buffer (`editingConfig`) and scope/default writes.
 */
export function GroupDetail({
  group,
  unavailableFeatures,
  hasDefaultGroup,
  claimedBy,
  organizationId,
  workspaceId,
  onBack,
  onDeleted,
}: GroupDetailProps) {
  const { hosted } = useDeploymentShape()
  const updatePermissionGroup = useUpdatePermissionGroup()
  const deletePermissionGroup = useDeletePermissionGroup()

  /**
   * Local, authoritative copy of the group while the detail view is open. Seeded
   * from the prop for this keyed group instance, so
   * optimistic scope/default/config writes are not clobbered by list refetches.
   */
  const [viewingGroup, setViewingGroup] = useState<PermissionGroup>(group)
  const [editingConfig, setEditingConfig] = useState<PermissionGroupConfig>({ ...group.config })
  const [editingName, setEditingName] = useState(group.name.trim())
  const [editingDescription, setEditingDescription] = useState((group.description ?? '').trim())

  /**
   * Monotonic token for scope-affecting writes (workspace select + default
   * toggle). Only the most recent write may reconcile or revert the local
   * group, so rapid multi-select toggles can't settle on a stale response.
   */
  const scopeWriteSeqRef = useRef(0)

  // Tab, search, and status filter are shareable detail-view state, so they live
  // in the URL (see .claude/rules/sim-url-state.md). The three tabs never render
  // together, so search and status share one param each rather than carrying
  // three mutually-exclusive keys; switching tabs resets both.
  const [configTab, setConfigTab] = useQueryState(groupTabParam.key, {
    ...groupTabParam.parser,
    ...groupTabUrlKeys,
  })
  const [searchTerm, setSearchTermParam] = useQueryState(groupSearchParam.key, {
    ...groupSearchParam.parser,
    ...groupSearchUrlKeys,
  })
  const setSearchTerm = useDebouncedSearchSetter(setSearchTermParam)
  const [statusFilter, setStatusFilter] = useQueryState(groupStatusParam.key, {
    ...groupStatusParam.parser,
    ...groupStatusUrlKeys,
  })

  const handleTabChange = useCallback(
    (value: string) => {
      void setConfigTab(value as ConfigTab)
      // Don't carry a provider query or an enabled-only filter into another tab.
      setSearchTerm('')
      void setStatusFilter(null)
    },
    [setConfigTab, setSearchTerm, setStatusFilter]
  )

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)

  const { data: accessRequestSettings } = useAccessRequestSettings(organizationId)
  const {
    blacklistedProviders,
    visibleBlocks,
    allProviderIds,
    modelVendors,
    catalog: editorCatalog,
  } = useAccessItemCatalog()
  const isAgentDefaultValid =
    !editingConfig.defaultAgentModel ||
    !!resolveAgentDefaultModel(editingConfig, {
      allowAuto: hosted,
      availableProviderIds: allProviderIds,
    })

  const canRequest = useCallback(
    (target: AccessRequestTarget) => {
      if (target.kind === 'integration' && target.id.startsWith('custom_block_')) return false
      return validateAccessRequestTarget(target, editorCatalog) !== null
    },
    [editorCatalog]
  )

  const getState = useCallback(
    (target: AccessRequestTarget) => {
      const state = getPermissionGroupAccessState(target, editingConfig, editorCatalog)
      return state === 'requestable' && !canRequest(target) ? 'unavailable' : state
    },
    [editingConfig, editorCatalog, canRequest]
  )

  const getInheritedFrom = (target: AccessRequestTarget): string | null => {
    const parent = getAccessRequestTargetParents(target, editorCatalog).find(
      (parent) => getState(parent) !== 'allowed'
    )
    if (!parent) return null
    return (
      getInheritedFrom(parent) ??
      describeAccessRequestTarget(parent, editorCatalog)?.label ??
      'a restricted parent'
    )
  }

  const isInherited = (target: AccessRequestTarget) => getInheritedFrom(target) !== null

  const setAccess = (targets: AccessRequestTarget[], state: PermissionGroupAccessState) => {
    setEditingConfig((previous) => {
      const editable = targets.filter(
        (target) =>
          (state !== 'requestable' || canRequest(target)) &&
          !getAccessRequestTargetParents(target, editorCatalog).some(
            (parent) => getPermissionGroupAccessState(parent, previous, editorCatalog) !== 'allowed'
          )
      )
      return editable.reduce(
        (config, target) => withPermissionGroupAccessState(config, target, state, editorCatalog),
        previous
      )
    })
  }

  const controls = { getState, isInherited, getInheritedFrom, canRequest, onSet: setAccess }

  const searchedPlatformFeatures = useMemo(() => {
    const search = searchTerm.trim().toLowerCase()
    const offered = PLATFORM_FEATURES.filter(
      (f) =>
        !unavailableFeatures.includes(f.configKey) &&
        !isFeatureInertForGroup(f, viewingGroup.isDefault)
    )
    if (!search) return offered
    return offered.filter(
      (f) => f.label.toLowerCase().includes(search) || f.category.toLowerCase().includes(search)
    )
  }, [searchTerm, unavailableFeatures, viewingGroup.isDefault])

  /** Split from the search pass for the same reason as the provider and block lists. */
  const filteredPlatformFeatures = useMemo(() => {
    if (statusFilter === 'all') return searchedPlatformFeatures
    return searchedPlatformFeatures.filter((f) =>
      matchesStatusFilter(statusFilter, getState({ kind: 'feature', configKey: f.configKey }))
    )
  }, [searchedPlatformFeatures, statusFilter, getState])

  /** A grant has no request state to filter by, so only a search narrows it. */
  const matchesSearchApi =
    viewingGroup.isDefault &&
    statusFilter === 'all' &&
    'search api'.includes(searchTerm.trim().toLowerCase())

  /** Like the Search API, only a grant can give a source, and only the default group limits them. */
  const matchesSearchSources =
    viewingGroup.isDefault &&
    statusFilter === 'all' &&
    [
      'sim search sources',
      ...LIVE_SEARCH_SOURCE_TYPES.map(([, { name }]) => name.toLowerCase()),
    ].some((label) => label.includes(searchTerm.trim().toLowerCase()))

  const platformCategories = useMemo(() => {
    const categories: Record<string, (typeof PLATFORM_FEATURES)[number][]> = {}
    for (const feature of filteredPlatformFeatures) {
      if (!categories[feature.category]) {
        categories[feature.category] = []
      }
      categories[feature.category].push(feature)
    }
    return categories
  }, [filteredPlatformFeatures])

  const platformCategorySections = useMemo(() => {
    const known = PLATFORM_CATEGORY_ORDER.filter((c) => platformCategories[c]?.length)
    const extras = Object.keys(platformCategories).filter(
      (c) => !PLATFORM_CATEGORY_ORDER.includes(c) && platformCategories[c]?.length
    )
    return [...known, ...extras].map((category) => ({
      category,
      features: platformCategories[category] ?? [],
    }))
  }, [platformCategories])

  const changedConfig = changedSettings(viewingGroup.config, editingConfig)
  const hasConfigChanges = Object.keys(changedConfig).length > 0

  // Both buffers are seeded trimmed and compared against a trimmed baseline. The
  // contract trims name and description on write, but a row stored before those
  // schemas gained `.trim()` (or written straight to the API) can still carry
  // padding — compared raw it would open dirty with no way to clear it, since
  // Discard restores the same padded value.
  const trimmedName = editingName.trim()
  const trimmedDescription = editingDescription.trim()
  const nameChanged = trimmedName !== viewingGroup.name.trim()
  const descriptionChanged = trimmedDescription !== (viewingGroup.description ?? '').trim()
  const hasChanges = hasConfigChanges || nameChanged || descriptionChanged

  const guard = useSettingsUnsavedGuard({
    isDirty: hasChanges,
    navigationBlocked: updatePermissionGroup.isPending || deletePermissionGroup.isPending,
    onDiscard: () => handleDiscardConfig(),
  })

  const searchedProviders = useMemo(() => {
    const query = searchTerm.trim().toLowerCase()
    if (!query) return allProviderIds
    return allProviderIds.filter((id) => id.toLowerCase().includes(query))
  }, [allProviderIds, searchTerm])

  const filteredProviders = useMemo(() => {
    if (statusFilter === 'all') return searchedProviders
    return searchedProviders.filter((id) =>
      matchesStatusFilter(statusFilter, getState({ kind: 'provider', id }))
    )
  }, [searchedProviders, statusFilter, getState])

  const filteredVendors = modelVendors.filter(
    ({ id, name }) =>
      `${name} ${id}`.toLowerCase().includes(searchTerm.trim().toLowerCase()) &&
      (statusFilter === 'all' ||
        matchesStatusFilter(statusFilter, getState({ kind: 'provider', id })))
  )

  const searchedBlocks = useMemo(() => {
    const query = searchTerm.trim().toLowerCase()
    if (!query) return visibleBlocks
    return visibleBlocks.filter((b) => b.name.toLowerCase().includes(query))
  }, [visibleBlocks, searchTerm])

  const filteredBlocks = useMemo(() => {
    if (statusFilter === 'all') return searchedBlocks
    return searchedBlocks.filter((b) =>
      matchesStatusFilter(statusFilter, getState({ kind: 'integration', id: b.type }))
    )
  }, [searchedBlocks, statusFilter, getState])

  const filteredCoreBlocks = useMemo(
    () => filteredBlocks.filter((block) => block.category === 'blocks'),
    [filteredBlocks]
  )

  const filteredToolBlocks = useMemo(
    () =>
      filteredBlocks
        .filter((block) => block.category === 'tools' || block.category === 'triggers')
        .sort((a, b) => a.name.localeCompare(b.name)),
    [filteredBlocks]
  )

  const featureExtras = {
    'hide-deploy-chatbot': (
      <PermissionGrid
        items={CHAT_DEPLOY_AUTH_TYPE_OPTIONS.map(({ value, label }) => ({ id: value, label }))}
        kind='chat_deploy_auth'
        searchPlaceholder='Search authentication modes...'
        emptyLabel='No modes available.'
        {...controls}
      />
    ),
    'disable-public-file-sharing': (
      <PermissionGrid
        items={FILE_SHARE_AUTH_TYPE_OPTIONS.map(({ value, label }) => ({ id: value, label }))}
        kind='file_share_auth'
        searchPlaceholder='Search authentication modes...'
        emptyLabel='No modes available.'
        {...controls}
      />
    ),
    'disable-oauth-app-access': (
      <OAuthAppAllowlist
        value={editingConfig.allowedOAuthApps}
        savedValue={viewingGroup.config.allowedOAuthApps}
        personalApiKeysAllowed={!editingConfig.disablePersonalApiKeys}
        onChange={(allowedOAuthApps) =>
          setEditingConfig((previous) => ({ ...previous, allowedOAuthApps }))
        }
        disabled={editingConfig.disableOAuthAppAccess}
      />
    ),
    'disable-invitations': (
      <div className='flex flex-col gap-1'>
        <div className='flex items-center justify-between gap-3'>
          <Label htmlFor='invitation-approval'>Invites need approval</Label>
          <Switch
            id='invitation-approval'
            checked={editingConfig.invitationApproval === 'required'}
            onCheckedChange={(checked) =>
              setEditingConfig((previous) => ({
                ...previous,
                invitationApproval: checked ? 'required' : 'none',
              }))
            }
          />
        </div>
        {editingConfig.invitationApproval === 'required' &&
          accessRequestSettings?.allowRequests === false && (
            <p className='text-caption text-[var(--text-muted)]'>
              Access requests are paused, so only organization admins can add people.
            </p>
          )}
      </div>
    ),
    'hide-knowledge-base': (
      <PermissionGrid
        items={KNOWLEDGE_CONNECTOR_OPTIONS.map(({ value, label }) => ({ id: value, label }))}
        kind='knowledge_connector'
        searchPlaceholder='Search connectors...'
        emptyLabel='No connectors available.'
        {...controls}
      />
    ),
  }

  /**
   * Persists only what changed. Another admin, or the Sources page, may have saved other settings
   * since this page opened, and sending the whole buffer would undo them.
   */
  const handleSaveConfig = async () => {
    if (!trimmedName || !isAgentDefaultValid) return
    try {
      const result = await updatePermissionGroup.mutateAsync({
        id: viewingGroup.id,
        organizationId,
        ...(hasConfigChanges && { config: changedConfig }),
        ...(nameChanged && { name: trimmedName }),
        ...(descriptionChanged && { description: trimmedDescription || null }),
      })
      // Reconcile from the server's copy, like the scope/default writes do, so a
      // server-side normalization can't leave the dirty check comparing against a
      // baseline that was never persisted. Edits made while saving stay in the
      // buffers and correctly re-mark the form dirty; every other setting takes
      // the saved value, so a later save can't send back an older one.
      const saved = result.permissionGroup
      setEditingConfig((current) => ({
        ...saved.config,
        ...changedSettings(editingConfig, current),
      }))
      setViewingGroup((prev) => ({
        ...prev,
        config: saved.config,
        name: saved.name,
        description: saved.description,
      }))
    } catch (error) {
      logger.error('Failed to save permission group', error)
      toast.error("Couldn't save changes", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }

  const handleDiscardConfig = () => {
    setEditingConfig({ ...viewingGroup.config })
    setEditingName(viewingGroup.name.trim())
    setEditingDescription((viewingGroup.description ?? '').trim())
  }

  const handleBack = useCallback(() => {
    guard.guardBack(onBack)
  }, [guard.guardBack, onBack])

  const handleScopeChange = useCallback(
    async (workspaces: PermissionGroupWorkspaceRef[]) => {
      const previous = viewingGroup
      const seq = ++scopeWriteSeqRef.current

      setViewingGroup((prev) => ({ ...prev, workspaces }))
      try {
        const result = await updatePermissionGroup.mutateAsync({
          id: viewingGroup.id,
          organizationId,
          workspaceIds: workspaces.map((ws) => ws.id),
        })
        if (seq !== scopeWriteSeqRef.current) return
        setViewingGroup((prev) => ({
          ...prev,
          workspaces: workspaces.filter((ws) =>
            result.permissionGroup.workspaceIds.includes(ws.id)
          ),
        }))
      } catch (error) {
        logger.error('Failed to update workspace scope', error)
        if (seq !== scopeWriteSeqRef.current) return
        setViewingGroup(previous)
        toast.error("Couldn't update workspaces", {
          description: getErrorMessage(error, 'Please try again in a moment.'),
        })
      }
    },
    [viewingGroup, organizationId, updatePermissionGroup]
  )

  const handleToggleDefault = useCallback(
    async (enabled: boolean) => {
      const seq = ++scopeWriteSeqRef.current
      try {
        const result = await updatePermissionGroup.mutateAsync({
          id: viewingGroup.id,
          organizationId,
          isDefault: enabled,
        })
        if (seq !== scopeWriteSeqRef.current) return
        setViewingGroup((prev) => ({
          ...prev,
          isDefault: result.permissionGroup.isDefault,
          workspaces: result.permissionGroup.isDefault
            ? []
            : prev.workspaces.filter((ws) => result.permissionGroup.workspaceIds.includes(ws.id)),
        }))
      } catch (error) {
        logger.error('Failed to toggle default group', error)
        toast.error("Couldn't update the default group", {
          description: getErrorMessage(error, 'Please try again in a moment.'),
        })
      }
    },
    [viewingGroup.id, organizationId, updatePermissionGroup]
  )

  const confirmDelete = useCallback(async () => {
    try {
      await deletePermissionGroup.mutateAsync({
        permissionGroupId: viewingGroup.id,
        organizationId,
      })
      setShowDeleteConfirm(false)
      onDeleted()
    } catch (error) {
      logger.error('Failed to delete permission group', error)
      toast.error("Couldn't delete group", {
        description: getErrorMessage(error, 'Please try again in a moment.'),
      })
    }
  }, [viewingGroup.id, organizationId, deletePermissionGroup, onDeleted])

  const tabs = useMemo(
    () => [
      { value: 'general' as const, label: 'General' },
      { value: 'providers' as const, label: 'Model Providers' },
      { value: 'blocks' as const, label: 'Blocks' },
      { value: 'platform' as const, label: 'Platform' },
    ],
    []
  )

  const editablePlatformFeatures = filteredPlatformFeatures.filter(
    (feature) => !isInherited({ kind: 'feature', configKey: feature.configKey })
  )

  return (
    <>
      <SettingsPanel
        back={{ text: 'Access control', icon: ArrowLeft, onSelect: handleBack }}
        title={viewingGroup.name}
        description={viewingGroup.description ?? undefined}
        actions={[
          ...saveDiscardActions({
            dirty: hasChanges,
            saving: updatePermissionGroup.isPending,
            onSave: handleSaveConfig,
            onDiscard: handleDiscardConfig,
            saveDisabled: !trimmedName || !isAgentDefaultValid,
          }),
          {
            id: 'delete',
            text: deletePermissionGroup.isPending ? 'Deleting...' : 'Delete',
            onSelect: () => setShowDeleteConfirm(true),
            disabled: deletePermissionGroup.isPending,
          },
        ]}
      >
        <div className='sticky top-0 z-10 bg-[var(--bg)]'>
          <ChipModalTabs tabs={tabs} value={configTab} onChange={handleTabChange} />
        </div>

        {configTab === 'general' && (
          <>
            <SettingsSection label='Details'>
              <div className='flex flex-col gap-4'>
                <SettingRow label='Name' error={!trimmedName ? 'Name is required.' : undefined}>
                  <ChipInput
                    value={editingName}
                    onChange={(e) => setEditingName(e.target.value)}
                    placeholder='e.g., Marketing Team'
                    maxLength={100}
                    error={!trimmedName}
                  />
                </SettingRow>
                <SettingRow label='Description'>
                  <ChipInput
                    value={editingDescription}
                    onChange={(e) => setEditingDescription(e.target.value)}
                    placeholder='e.g., Limited access for marketing users'
                    maxLength={500}
                  />
                </SettingRow>
              </div>
            </SettingsSection>

            <SettingsSection label='Default group'>
              <div className='flex items-center justify-between gap-3'>
                <span className='text-small text-[var(--text-muted)]'>
                  Governs every workspace no other group lists
                </span>
                <Switch
                  checked={viewingGroup.isDefault}
                  onCheckedChange={(checked) => handleToggleDefault(checked)}
                  disabled={updatePermissionGroup.isPending}
                />
              </div>
            </SettingsSection>

            {!viewingGroup.isDefault && (
              <SettingsSection label='Applies to'>
                <div className='flex flex-col gap-3'>
                  <span className='text-small text-[var(--text-muted)]'>
                    {viewingGroup.workspaces.length > 0
                      ? `Everyone in ${viewingGroup.workspaces.length} workspace${
                          viewingGroup.workspaces.length === 1 ? '' : 's'
                        }`
                      : 'No one until you select workspaces'}
                  </span>
                  <WorkspaceSelect
                    aria-label='Workspaces'
                    organizationId={organizationId}
                    selected={viewingGroup.workspaces}
                    onChange={handleScopeChange}
                    allowAllWorkspaces={false}
                    claimedBy={claimedBy}
                  />
                  {viewingGroup.workspaces.length > 0 && (
                    <div className={RESOURCE_LIST_STACK}>
                      {viewingGroup.workspaces.map((ws) => (
                        <SettingsResourceRow key={ws.id} title={ws.name} density='compact' />
                      ))}
                    </div>
                  )}
                  <span className='text-small text-[var(--text-muted)]'>
                    To give specific people more access, use{' '}
                    <SettingsGuardedLink
                      href={getOrganizationSettingsHref(organizationId, 'grants')}
                      className='text-[var(--text-body)] hover:underline'
                    >
                      Grants
                    </SettingsGuardedLink>
                    .
                  </span>
                </div>
              </SettingsSection>
            )}
          </>
        )}

        {configTab === 'providers' &&
          (blacklistedProviders.isError ? (
            <SettingsQueryErrorState
              error={blacklistedProviders.error}
              fallback='Could not load provider availability'
              isRetrying={blacklistedProviders.isFetching}
              onRetry={() => void blacklistedProviders.refetch()}
              variant='inline'
            />
          ) : !blacklistedProviders.isSuccess ? (
            <SettingsEmptyState variant='inline'>Loading providers</SettingsEmptyState>
          ) : (
            <div className='flex flex-col gap-7'>
              <AgentDefault
                config={editingConfig}
                providerIds={allProviderIds}
                workspaceId={workspaceId}
                onChange={(defaultAgentModel) =>
                  setEditingConfig((prev) => ({ ...prev, defaultAgentModel }))
                }
              />
              <div className='flex flex-wrap items-center gap-2'>
                <ChipInput
                  icon={Search}
                  placeholder='Search providers...'
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className='min-w-0 basis-full sm:flex-1 sm:basis-0'
                />
                <StatusFilterChip
                  value={statusFilter}
                  onChange={(next) => void setStatusFilter(next)}
                />
                <PermissionBulkSelect
                  targets={[...filteredProviders, ...filteredVendors.map(({ id }) => id)].map(
                    (id) => ({ kind: 'provider', id })
                  )}
                  {...controls}
                />
              </div>
              {filteredProviders.length === 0 && filteredVendors.length === 0 ? (
                <SettingsEmptyState variant='inline'>
                  No providers match your filters.
                </SettingsEmptyState>
              ) : (
                <div className='flex flex-col gap-0.5'>
                  {filteredProviders.map((providerId) => (
                    <ProviderRow
                      key={providerId}
                      providerId={providerId}
                      workspaceId={workspaceId}
                      {...controls}
                    />
                  ))}
                  {filteredVendors.map((vendor) => (
                    <ModelVendorRow key={vendor.id} vendor={vendor} {...controls} />
                  ))}
                </div>
              )}
            </div>
          ))}

        {configTab === 'blocks' && (
          <div className='flex flex-col gap-7'>
            <div className='flex flex-wrap items-center gap-2'>
              <ChipInput
                icon={Search}
                placeholder='Search blocks...'
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className='min-w-0 basis-full sm:flex-1 sm:basis-0'
              />
              <StatusFilterChip
                value={statusFilter}
                onChange={(next) => void setStatusFilter(next)}
              />
            </div>
            {filteredCoreBlocks.length === 0 && filteredToolBlocks.length === 0 && (
              <SettingsEmptyState variant='inline'>
                No blocks match your filters.
              </SettingsEmptyState>
            )}
            {filteredCoreBlocks.length > 0 && (
              <SettingsSection
                label='Core Blocks'
                action={
                  <PermissionBulkSelect
                    targets={filteredCoreBlocks.map((block) => ({
                      kind: 'integration',
                      id: block.type,
                    }))}
                    {...controls}
                  />
                }
              >
                <div className='flex flex-col gap-0.5'>
                  {filteredCoreBlocks.map((block) => (
                    <BlockToolRow key={block.type} block={block} {...controls} />
                  ))}
                </div>
              </SettingsSection>
            )}
            {filteredToolBlocks.length > 0 && (
              <SettingsSection
                label='Integrations and Triggers'
                action={
                  <PermissionBulkSelect
                    targets={filteredToolBlocks.map((block) => ({
                      kind: 'integration',
                      id: block.type,
                    }))}
                    {...controls}
                  />
                }
              >
                <div className='flex flex-col gap-0.5'>
                  {filteredToolBlocks.map((block) => (
                    <BlockToolRow key={block.type} block={block} {...controls} />
                  ))}
                </div>
              </SettingsSection>
            )}
          </div>
        )}

        {configTab === 'platform' && (
          <div className='flex flex-col gap-7'>
            <div className='flex flex-wrap items-center gap-2'>
              <ChipInput
                icon={Search}
                placeholder='Search features...'
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className='min-w-0 basis-full sm:flex-1 sm:basis-0'
              />
              <StatusFilterChip
                value={statusFilter}
                onChange={(next) => void setStatusFilter(next)}
              />
              <PermissionBulkSelect
                targets={editablePlatformFeatures.map((feature) => ({
                  kind: 'feature',
                  configKey: feature.configKey,
                }))}
                {...controls}
              />
            </div>
            {!viewingGroup.isDefault && (
              <p className='text-small text-[var(--text-muted)]'>
                Organization-wide settings are in the default group.
              </p>
            )}
            {platformCategorySections.length === 0 &&
              !matchesSearchApi &&
              !matchesSearchSources && (
                <SettingsEmptyState variant='inline'>
                  No features match your filters.
                </SettingsEmptyState>
              )}
            {platformCategorySections.map(({ category, features }) => (
              <SettingsSection
                key={category}
                label={<span className='flex h-[30px] items-center'>{category}</span>}
              >
                <div className='flex flex-col gap-0.5'>
                  {features.map((feature) => (
                    <PlatformPermissionRow key={feature.id} feature={feature} {...controls}>
                      {feature.id in featureExtras
                        ? featureExtras[feature.id as keyof typeof featureExtras]
                        : undefined}
                    </PlatformPermissionRow>
                  ))}
                </div>
              </SettingsSection>
            ))}
            {matchesSearchApi && (
              <SettingsSection label='API'>
                <div className='flex items-center justify-between gap-3'>
                  <div className='flex items-center gap-2'>
                    <Label htmlFor='allow-search-api'>Search API</Label>
                    <Info label='About Search API'>
                      Lets everyone in the organization use Search and the Assistant with their own
                      API keys, even where API keys are restricted. Search still needs Knowledge
                      Base, and the Assistant needs Chat. When off, a General API key can still
                      reach Search through Chat or a workflow.
                    </Info>
                  </div>
                  <Switch
                    id='allow-search-api'
                    checked={editingConfig.allowSearchApi}
                    onCheckedChange={(allowSearchApi) =>
                      setEditingConfig((previous) => ({ ...previous, allowSearchApi }))
                    }
                  />
                </div>
              </SettingsSection>
            )}
            {matchesSearchSources && (
              <SettingsSection
                label={
                  <span className='flex items-center gap-2'>
                    Sim Search sources
                    <Info label='About Sim Search sources'>
                      Everyone can use a checked source once it is added in Sources. Any other
                      source needs a grant.
                    </Info>
                  </span>
                }
              >
                <SearchSourceAllowlist
                  value={editingConfig.allowedSearchSources}
                  onChange={(allowedSearchSources) =>
                    setEditingConfig((previous) => ({ ...previous, allowedSearchSources }))
                  }
                />
              </SettingsSection>
            )}
            <ProjectIssueRestrictions
              organizationId={organizationId}
              value={editingConfig.deniedPartialAccessProjectIssues}
              onChange={(value) =>
                setEditingConfig((previous) => ({
                  ...previous,
                  deniedPartialAccessProjectIssues: value,
                }))
              }
            />
          </div>
        )}
      </SettingsPanel>

      <ChipConfirmModal
        open={showDeleteConfirm}
        onOpenChange={() => setShowDeleteConfirm(false)}
        srTitle='Delete permission group'
        title='Delete permission group'
        text={[
          'Delete ',
          { text: viewingGroup.name, bold: true },
          '? ',
          {
            text: viewingGroup.isDefault
              ? 'Every workspace no other group lists will have no restrictions.'
              : hasDefaultGroup
                ? 'Its workspaces will fall back to the organization default group.'
                : 'Its workspaces will have no restrictions.',
            error: true,
          },
          ' This cannot be undone.',
        ]}
        confirm={{
          label: 'Delete',
          onClick: confirmDelete,
          pending: deletePermissionGroup.isPending,
          pendingLabel: 'Deleting...',
        }}
      />
    </>
  )
}
