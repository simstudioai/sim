'use client'

import { useCallback, useState } from 'react'
import {
  Checkbox,
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipTag,
  Label,
} from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { useParams } from 'next/navigation'
import { useQueryState } from 'nuqs'
import {
  groupIdParam,
  groupIdUrlKeys,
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
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { GroupDetail } from '@/ee/access-control/components/group-detail'
import { WorkspaceSelect } from '@/ee/access-control/components/workspace-select'
import {
  type PermissionGroupWorkspaceRef,
  useCreatePermissionGroup,
  usePermissionGroups,
} from '@/ee/access-control/hooks/permission-groups'

const logger = createLogger('AccessControl')

interface AccessControlProps {
  isOrganizationAdmin: boolean
  organizationId: string
  requestsHref: string
}

export function AccessControl({
  isOrganizationAdmin,
  organizationId,
  requestsHref,
}: AccessControlProps) {
  const params = useParams()
  const workspaceId = typeof params?.workspaceId === 'string' ? params.workspaceId : undefined

  const {
    data: permissionGroupsData,
    isPending: groupsLoading,
    error: groupsError,
    isFetching: groupsFetching,
    refetch: refetchGroups,
  } = usePermissionGroups(organizationId, !!organizationId && isOrganizationAdmin)
  const permissionGroups = permissionGroupsData?.groups ?? []

  const canManage = isOrganizationAdmin && !!organizationId
  const isLoading = canManage && groupsLoading

  const createPermissionGroup = useCreatePermissionGroup()

  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const [selectedGroupId, setSelectedGroupId] = useQueryState(groupIdParam.key, {
    ...groupIdParam.parser,
    ...groupIdUrlKeys,
  })

  const [, setGroupTab] = useQueryState(groupTabParam.key, {
    ...groupTabParam.parser,
    ...groupTabUrlKeys,
  })
  const [, setGroupSearch] = useQueryState(groupSearchParam.key, {
    ...groupSearchParam.parser,
    ...groupSearchUrlKeys,
  })
  const [, setGroupStatus] = useQueryState(groupStatusParam.key, {
    ...groupStatusParam.parser,
    ...groupStatusUrlKeys,
  })

  /**
   * The detail view's tab/search/status params are scoped to one group, so both
   * transitions reset them — otherwise a stale `group-id` that never resolves
   * leaves them in the URL and the next group opens on the previous group's tab
   * and filters. nuqs batches these same-tick writes into one URL update.
   */
  const openGroupDetail = (groupId: string) => {
    void setSelectedGroupId(groupId)
    void setGroupTab(null)
    void setGroupSearch(null)
    void setGroupStatus(null)
  }

  const closeGroupDetail = useCallback(() => {
    void setSelectedGroupId(null, { history: 'replace' })
    void setGroupTab(null)
    void setGroupSearch(null)
    void setGroupStatus(null)
  }, [setSelectedGroupId, setGroupTab, setGroupSearch, setGroupStatus])
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [newGroupName, setNewGroupName] = useState('')
  const [newGroupDescription, setNewGroupDescription] = useState('')
  const [newGroupIsDefault, setNewGroupIsDefault] = useState(false)
  const [newGroupWorkspaces, setNewGroupWorkspaces] = useState<PermissionGroupWorkspaceRef[]>([])
  const [createError, setCreateError] = useState<string | null>(null)

  const searchLower = searchTerm.trim().toLowerCase()
  const filteredGroups = searchLower
    ? permissionGroups.filter((group) => group.name.toLowerCase().includes(searchLower))
    : permissionGroups
  const selectedGroup = selectedGroupId
    ? permissionGroups.find((group) => group.id === selectedGroupId)
    : undefined
  /** Workspace id → the non-default group listing it, other than the one being edited. */
  const claimedBy = new Map(
    permissionGroups
      .filter((group) => !group.isDefault && group.id !== selectedGroupId)
      .flatMap((group) => group.workspaces.map((ws) => [ws.id, group.name] as const))
  )

  const handleCreatePermissionGroup = async () => {
    if (!newGroupName.trim() || !organizationId) return
    setCreateError(null)
    try {
      await createPermissionGroup.mutateAsync({
        organizationId,
        name: newGroupName.trim(),
        description: newGroupDescription.trim() || undefined,
        isDefault: newGroupIsDefault,
        workspaceIds: newGroupIsDefault ? undefined : newGroupWorkspaces.map((ws) => ws.id),
      })
      setShowCreateModal(false)
      setNewGroupName('')
      setNewGroupDescription('')
      setNewGroupIsDefault(false)
      setNewGroupWorkspaces([])
    } catch (error) {
      logger.error('Failed to create permission group', error)
      setCreateError(getErrorMessage(error, 'Failed to create permission group'))
    }
  }

  const handleCloseCreateModal = () => {
    setShowCreateModal(false)
    setNewGroupName('')
    setNewGroupDescription('')
    setNewGroupIsDefault(false)
    setNewGroupWorkspaces([])
    setCreateError(null)
  }

  const listSearch = {
    value: searchTerm,
    onChange: setSearchTerm,
    placeholder: 'Search permission groups...',
    disabled: isLoading,
  }
  const listActions = [
    {
      id: 'create-group',
      text: 'Create group',
      icon: Plus,
      variant: 'primary' as const,
      onSelect: () => setShowCreateModal(true),
      disabled: isLoading,
    },
  ]

  const groupsErrorState = groupsError ? (
    <SettingsQueryErrorState
      error={groupsError}
      fallback={
        permissionGroupsData === undefined
          ? 'Failed to load permission groups'
          : 'Failed to refresh permission groups'
      }
      isRetrying={groupsFetching}
      onRetry={() => void refetchGroups()}
      variant={permissionGroupsData === undefined ? 'fill' : 'inline'}
    />
  ) : null

  if (isLoading) {
    return <SettingsPanel search={listSearch} actions={listActions} />
  }

  if (!canManage) {
    return (
      <SettingsEmptyState>
        {!organizationId
          ? "Permission groups apply to organization workspaces. This workspace isn't part of an organization."
          : 'Only organization admins on Enterprise plans can manage permission groups.'}
      </SettingsEmptyState>
    )
  }

  if (groupsError && permissionGroupsData === undefined) {
    return <SettingsPanel search={listSearch}>{groupsErrorState}</SettingsPanel>
  }

  if (selectedGroup && organizationId) {
    return (
      <>
        {groupsErrorState}
        <GroupDetail
          key={selectedGroup.id}
          group={selectedGroup}
          unavailableFeatures={permissionGroupsData?.unavailableFeatures ?? []}
          hasDefaultGroup={permissionGroups.some((group) => group.isDefault)}
          claimedBy={claimedBy}
          organizationId={organizationId}
          workspaceId={workspaceId}
          onBack={closeGroupDetail}
          onDeleted={closeGroupDetail}
        />
      </>
    )
  }

  return (
    <>
      <SettingsPanel search={listSearch} actions={listActions}>
        {groupsErrorState}
        <SettingsSection
          label={`Permission groups (${permissionGroups.length})`}
          action={<ChipLink href={requestsHref}>Review requests</ChipLink>}
        >
          {permissionGroups.length === 0 ? (
            <SettingsEmptyState variant='inline'>No permission groups yet</SettingsEmptyState>
          ) : filteredGroups.length === 0 ? (
            <SettingsEmptyState variant='inline'>
              No groups found matching "{searchTerm}"
            </SettingsEmptyState>
          ) : (
            <div className={RESOURCE_LIST_STACK}>
              {filteredGroups.map((group) => (
                <SettingsResourceRow
                  key={group.id}
                  title={group.name}
                  description={
                    group.isDefault
                      ? 'Workspaces no other group lists, and account settings'
                      : `${group.workspaces.length} workspace${
                          group.workspaces.length === 1 ? '' : 's'
                        }`
                  }
                  badge={group.isDefault ? <ChipTag variant='gray'>Default</ChipTag> : undefined}
                  onClick={() => openGroupDetail(group.id)}
                  clickLabel={`Open ${group.name}`}
                  navigable
                />
              ))}
            </div>
          )}
        </SettingsSection>
      </SettingsPanel>

      <ChipModal
        open={showCreateModal}
        onOpenChange={handleCloseCreateModal}
        size='sm'
        srTitle='Create permission group'
      >
        <ChipModalHeader onClose={handleCloseCreateModal}>Create permission group</ChipModalHeader>
        <ChipModalBody>
          <ChipModalField
            type='input'
            title='Name'
            value={newGroupName}
            onChange={(value) => {
              setNewGroupName(value)
              if (createError) setCreateError(null)
            }}
            placeholder='e.g., Marketing Team'
          />
          <ChipModalField
            type='input'
            title='Description (optional)'
            value={newGroupDescription}
            onChange={(value) => setNewGroupDescription(value)}
            placeholder='e.g., Limited access for marketing users'
          />
          <ChipModalField type='custom' title='Scope'>
            <div className='flex items-center gap-2'>
              <Checkbox
                id='default-group'
                checked={newGroupIsDefault}
                onCheckedChange={(checked) => {
                  const isDefault = checked === true
                  setNewGroupIsDefault(isDefault)
                  if (isDefault) setNewGroupWorkspaces([])
                }}
              />
              <Label htmlFor='default-group' className='cursor-pointer font-normal'>
                Make this the organization default group
              </Label>
            </div>
          </ChipModalField>
          <ChipModalField
            type='custom'
            title='Workspaces'
            hint={
              newGroupIsDefault
                ? undefined
                : newGroupWorkspaces.length > 0
                  ? 'Applies to everyone in the selected workspaces except organization owners and admins acting for themselves.'
                  : 'Without workspaces, the group restricts no one.'
            }
          >
            {(aria) => (
              <WorkspaceSelect
                {...aria}
                aria-label='Workspaces'
                organizationId={organizationId}
                selected={newGroupWorkspaces}
                onChange={setNewGroupWorkspaces}
                disabled={newGroupIsDefault}
                allowAllWorkspaces={newGroupIsDefault}
                claimedBy={claimedBy}
              />
            )}
          </ChipModalField>
          <ChipModalError>{createError}</ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={handleCloseCreateModal}
          primaryAction={{
            label: createPermissionGroup.isPending ? 'Creating...' : 'Create',
            onClick: handleCreatePermissionGroup,
            disabled: !newGroupName.trim() || createPermissionGroup.isPending,
          }}
        />
      </ChipModal>
    </>
  )
}
