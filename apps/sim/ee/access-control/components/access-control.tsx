'use client'

import { useState } from 'react'
import {
  ActivityRow,
  Badge,
  Checkbox,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  EmptyLine,
  Label,
} from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { useParams } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import {
  groupIdParam,
  groupSearchParam,
  groupSearchUrlKeys,
  groupStatusParam,
  groupStatusUrlKeys,
  groupTabParam,
  groupTabUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { GroupDetail } from '@/ee/access-control/components/group-detail'
import { WorkspaceSelect } from '@/ee/access-control/components/workspace-select'
import {
  type PermissionGroupWorkspaceRef,
  useCreatePermissionGroup,
  usePermissionGroups,
} from '@/ee/access-control/hooks/permission-groups'

interface AccessControlProps {
  isOrganizationAdmin: boolean
  organizationId: string
}

export function AccessControl({ isOrganizationAdmin, organizationId }: AccessControlProps) {
  const params = useParams()
  const workspaceId = typeof params?.workspaceId === 'string' ? params.workspaceId : undefined

  const groupsQuery = usePermissionGroups(organizationId, !!organizationId && isOrganizationAdmin)
  const {
    isPending: groupsLoading,
    error: groupsError,
    isFetching: groupsFetching,
    refetch: refetchGroups,
  } = groupsQuery
  const permissionGroupsData = isBlockingQueryError(groupsQuery) ? undefined : groupsQuery.data
  const permissionGroups = permissionGroupsData?.groups ?? []

  const canManage = isOrganizationAdmin && !!organizationId
  const isLoading = canManage && groupsLoading

  const createPermissionGroup = useCreatePermissionGroup()

  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const groupView = useSettingsSubview({ idParam: groupIdParam.key })
  const selectedGroupId = groupView.id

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
   * The detail view's tab/search/status params are scoped to one group, so opening and
   * closing reset them — otherwise a stale `group-id` that never resolves
   * leaves them in the URL and the next group opens on the previous group's tab
   * and filters. nuqs batches these same-tick writes into one URL update.
   */
  const resetGroupViewParams = () => {
    void setGroupTab(null)
    void setGroupSearch(null)
    void setGroupStatus(null)
  }

  const openGroupDetail = (groupId: string) => {
    groupView.open(groupId)
    resetGroupViewParams()
  }

  const closeGroupDetail = () => {
    groupView.close()
    resetGroupViewParams()
  }
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [newGroupName, setNewGroupName] = useState('')
  const [newGroupDescription, setNewGroupDescription] = useState('')
  const [newGroupIsDefault, setNewGroupIsDefault] = useState(false)
  const [newGroupWorkspaces, setNewGroupWorkspaces] = useState<PermissionGroupWorkspaceRef[]>([])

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

  const createGroup = () =>
    organizationId
      ? createPermissionGroup.mutateAsync({
          organizationId,
          name: newGroupName.trim(),
          description: newGroupDescription.trim() || undefined,
          isDefault: newGroupIsDefault,
          workspaceIds: newGroupIsDefault ? undefined : newGroupWorkspaces.map((ws) => ws.id),
        })
      : undefined

  const handleCloseCreateModal = () => {
    setShowCreateModal(false)
    setNewGroupName('')
    setNewGroupDescription('')
    setNewGroupIsDefault(false)
    setNewGroupWorkspaces([])
  }

  const listSearch = {
    value: searchTerm,
    onChange: setSearchTerm,
    placeholder: 'Search permission groups…',
  }
  const listActions = [
    {
      id: 'create-group',
      label: 'New group',
      icon: Plus,
      variant: 'primary' as const,
      onSelect: () => setShowCreateModal(true),
    },
  ]

  const groupsErrorState = groupsError ? (
    <SettingsQueryErrorState
      error={groupsError}
      fallback={
        permissionGroupsData === undefined
          ? "Couldn't load permission groups"
          : "Couldn't refresh permission groups"
      }
      isRetrying={groupsFetching}
      onRetry={() => void refetchGroups()}
    />
  ) : null

  if (isLoading) {
    return <SettingsPanel search={listSearch} />
  }

  if (!canManage) {
    return (
      <SettingsPanel>
        <EmptyLine>
          {!organizationId
            ? 'Permission groups apply only to organization workspaces'
            : 'Only organization admins on Enterprise plans can manage permission groups'}
        </EmptyLine>
      </SettingsPanel>
    )
  }

  if (!permissionGroupsData) {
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
        {searchTerm && filteredGroups.length === 0 ? (
          <EmptyLine>No matching groups</EmptyLine>
        ) : (
          <SettingsList empty='No permission groups yet'>
            {filteredGroups.map((group) => (
              <ActivityRow
                key={group.id}
                title={group.name}
                detail={
                  group.isDefault
                    ? 'Workspaces no other group lists, and account settings'
                    : `${group.workspaces.length} workspace${
                        group.workspaces.length === 1 ? '' : 's'
                      }`
                }
                textMetadata={group.isDefault ? <Badge>Default</Badge> : undefined}
                onOpen={() => openGroupDetail(group.id)}
              />
            ))}
          </SettingsList>
        )}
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
            onChange={setNewGroupName}
          />
          <ChipModalField
            type='input'
            title='Description (optional)'
            value={newGroupDescription}
            onChange={(value) => setNewGroupDescription(value)}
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
              newGroupIsDefault || newGroupWorkspaces.length > 0
                ? undefined
<<<<<<< HEAD
                : newGroupWorkspaces.length > 0
                  ? 'Applies to everyone in the selected workspaces except organization owners and admins acting for themselves.'
                  : 'Without workspaces, the group restricts no one.'
=======
                : 'Without workspaces, the group restricts no one'
>>>>>>> 7debf3ba047 (feat(ui): reskin onto Paper and consolidate the product surface (SIM-1933))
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
        </ChipModalBody>
        <ChipModalFooter
          onCancel={handleCloseCreateModal}
          primaryAction={{
            label: 'Create',
            pendingLabel: 'Creating…',
            onClick: createGroup,
            errorFallback: "Couldn't create permission group. Try again.",
            disabled: !newGroupName.trim(),
          }}
        />
      </ChipModal>
    </>
  )
}
