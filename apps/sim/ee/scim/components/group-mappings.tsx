'use client'

import { useState } from 'react'
import { Chip, ChipConfirmModal, ChipSelect, ChipTag, toast } from '@sim/emcn'
import { X } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import type {
  ScimGroupMappingBody,
  ScimGroupMappingView,
} from '@/lib/api/contracts/organization-scim'
import type {
  PermissionGroup,
  PermissionGroupWorkspaceRef,
} from '@/lib/api/contracts/permission-groups'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsResourceRow } from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { WorkspacePicker } from '@/ee/access-control/components/workspace-select'
import { usePermissionGroups } from '@/ee/access-control/hooks/permission-groups'
import {
  type MappingTargetKind,
  PERMISSION_OPTIONS,
  TARGET_KIND_OPTIONS,
  type WorkspacePermission,
} from '@/ee/scim/components/options'
import {
  useDeleteScimGroupMapping,
  useScimGroupMappings,
  useUpsertScimGroupMapping,
} from '@/ee/scim/hooks/scim'

function describeMapping(
  mapping: ScimGroupMappingView,
  permissionGroupNames: Map<string, string>
): string {
  switch (mapping.targetKind) {
    case 'permission_group':
      return permissionGroupNames.get(mapping.permissionGroupId ?? '') ?? 'Permission group'
    case 'workspace': {
      const name = mapping.workspaceName ?? 'Workspace'
      const level = PERMISSION_OPTIONS.find((o) => o.value === mapping.permissionType)?.label
      return level ? `${name} · ${level}` : name
    }
    case 'org_role':
      return 'Organization admin'
  }
}

interface AddMappingProps {
  organizationId: string
  groupId: string
  permissionGroups: PermissionGroup[]
}

function AddMapping({ organizationId, groupId, permissionGroups }: AddMappingProps) {
  const upsertMapping = useUpsertScimGroupMapping()
  const [targetKind, setTargetKind] = useState<MappingTargetKind>('permission_group')
  const [targetId, setTargetId] = useState('')
  const [workspace, setWorkspace] = useState<PermissionGroupWorkspaceRef | null>(null)
  const [permission, setPermission] = useState<WorkspacePermission>('read')
  const discardMapping = () => {
    setTargetKind('permission_group')
    setTargetId('')
    setWorkspace(null)
    setPermission('read')
  }
  useSettingsUnsavedGuard({
    isDirty: targetKind !== 'permission_group' || Boolean(targetId) || permission !== 'read',
    navigationBlocked: upsertMapping.isPending,
    onDiscard: discardMapping,
  })

  function buildBody(): ScimGroupMappingBody | null {
    switch (targetKind) {
      case 'permission_group':
        return targetId ? { groupId, targetKind, permissionGroupId: targetId } : null
      case 'workspace':
        return workspace
          ? { groupId, targetKind, workspaceId: workspace.id, permissionType: permission }
          : null
      case 'org_role':
        return { groupId, targetKind, role: 'admin' }
    }
  }

  const body = buildBody()
  const selectedPermissionGroup =
    targetKind === 'permission_group'
      ? permissionGroups.find((group) => group.id === targetId)
      : undefined
  const changesAllMembersPolicy =
    selectedPermissionGroup?.membershipMode === 'inherit' &&
    selectedPermissionGroup.memberCount === 0 &&
    selectedPermissionGroup.workspaces.length > 0

  async function handleAdd() {
    if (!body || upsertMapping.isPending) return
    try {
      const result = await upsertMapping.mutateAsync({ organizationId, body })
      discardMapping()
      if ((result.mapping.unassignedMemberCount ?? 0) > 0) {
        toast.info('Mapping saved. Some permission-group memberships need attention below.')
      } else {
        toast.success(
          `Mapping saved. Checked ${result.reconciledUsers} member${result.reconciledUsers === 1 ? '' : 's'}.`
        )
      }
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to add mapping'))
    }
  }

  return (
    <div className='flex flex-col gap-2'>
      <div className='flex flex-wrap items-center gap-2'>
        <ChipSelect
          disabled={upsertMapping.isPending}
          aria-label='Mapping target type'
          align='start'
          value={targetKind}
          onChange={(next) => {
            discardMapping()
            setTargetKind(next as MappingTargetKind)
          }}
          options={[...TARGET_KIND_OPTIONS]}
        />
        {targetKind === 'permission_group' && (
          <ChipSelect
            disabled={upsertMapping.isPending}
            aria-label='Permission group'
            align='start'
            searchable
            placeholder='Choose a group'
            value={targetId}
            onChange={setTargetId}
            options={permissionGroups.map((group) => ({ value: group.id, label: group.name }))}
          />
        )}
        {targetKind === 'workspace' && (
          <>
            <WorkspacePicker
              disabled={upsertMapping.isPending}
              aria-label='Workspace'
              organizationId={organizationId}
              placeholder='Choose a workspace'
              selected={workspace}
              onChange={setWorkspace}
            />
            <ChipSelect
              disabled={upsertMapping.isPending}
              aria-label='Workspace permission'
              align='start'
              value={permission}
              onChange={(next) => setPermission(next as WorkspacePermission)}
              options={[...PERMISSION_OPTIONS]}
            />
          </>
        )}
        <Chip variant='primary' onClick={handleAdd} disabled={!body || upsertMapping.isPending}>
          {upsertMapping.isPending ? 'Adding...' : 'Add mapping'}
        </Chip>
      </div>
      {changesAllMembersPolicy && (
        <p className='text-caption text-[var(--text-muted)]'>
          This group will apply only to mapped members. This cannot be undone.
        </p>
      )}
    </div>
  )
}

interface GroupMappingsProps {
  organizationId: string
  active: boolean
  autoMapByName: boolean
  onReconcile: () => Promise<void>
  reconciling: boolean
}

export function GroupMappings({
  organizationId,
  active,
  autoMapByName,
  onReconcile,
  reconciling,
}: GroupMappingsProps) {
  const {
    data: groups,
    isLoading,
    isError,
    error,
    isFetching,
    refetch,
  } = useScimGroupMappings(organizationId, active)
  const { data: permissionGroupList } = usePermissionGroups(organizationId, active)
  /** The default group governs by having no members, so it cannot be a membership target. */
  const permissionGroups = (permissionGroupList?.groups ?? []).filter((group) => !group.isDefault)
  const deleteMapping = useDeleteScimGroupMapping()
  const [pendingRemoveId, setPendingRemoveId] = useState<string | null>(null)
  const pendingRemove = groups
    ?.flatMap((group) => group.mappings)
    .find((mapping) => mapping.id === pendingRemoveId)

  const permissionGroupNames = new Map(permissionGroups.map((group) => [group.id, group.name]))
  const automaticMatchRemains =
    pendingRemove?.targetKind === 'permission_group' &&
    autoMapByName &&
    (pendingRemove.source === 'automatic' ||
      permissionGroupNames.get(pendingRemove.permissionGroupId ?? '') ===
        pendingRemove.groupDisplayName)

  async function handleRemove() {
    if (!pendingRemove || deleteMapping.isPending) return
    try {
      await deleteMapping.mutateAsync({ organizationId, mappingId: pendingRemove.id })
      setPendingRemoveId(null)
      toast.success('Mapping removed')
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to remove mapping'))
    }
  }

  if (isLoading) {
    return <SettingsEmptyState variant='inline'>Loading groups...</SettingsEmptyState>
  }
  if (groups === undefined && isError) {
    return (
      <SettingsQueryErrorState
        error={error}
        fallback='Failed to load directory groups'
        isRetrying={isFetching}
        onRetry={() => void refetch()}
        variant='inline'
      />
    )
  }
  if (!groups || groups.length === 0) {
    return (
      <SettingsEmptyState variant='inline'>
        No groups yet. Push a group from your identity provider and it appears here.
      </SettingsEmptyState>
    )
  }

  return (
    <>
      <div className='flex flex-col gap-5'>
        {groups.map((group) => {
          const unassignedMappings = group.mappings.filter(
            (mapping) => (mapping.unassignedMemberCount ?? 0) > 0
          )
          return (
            <div key={group.id} className='flex flex-col gap-3'>
              <SettingsResourceRow
                title={group.displayName}
                description={`${group.memberCount} member${group.memberCount === 1 ? '' : 's'}`}
              />
              <div className='flex flex-col gap-3'>
                {group.mappings.length > 0 && (
                  <div className='flex flex-wrap gap-1.5'>
                    {group.mappings.map((mapping) => (
                      <ChipTag
                        key={mapping.id}
                        variant='gray'
                        rightIcon={X}
                        rightIconLabel={`Remove ${describeMapping(mapping, permissionGroupNames)} mapping`}
                        rightIconDisabled={deleteMapping.isPending}
                        onRightIconClick={() => setPendingRemoveId(mapping.id)}
                      >
                        {describeMapping(mapping, permissionGroupNames)}
                        {mapping.source === 'automatic' ? ' · Automatic' : ''}
                      </ChipTag>
                    ))}
                  </div>
                )}
                {unassignedMappings.length > 0 && (
                  <div className='flex flex-col gap-2'>
                    {unassignedMappings.map((mapping) => (
                      <p key={mapping.id} className='text-caption text-[var(--text-error)]'>
                        {describeMapping(mapping, permissionGroupNames)}:{' '}
                        {mapping.unassignedMemberCount} directory
                        {mapping.unassignedMemberCount === 1 ? ' member is' : ' members are'} not
                        assigned.
                      </p>
                    ))}
                    <p className='text-caption text-[var(--text-muted)]'>
                      A member can belong to only one permission group per workspace. Review
                      overlapping memberships in Permission groups, then reconcile.
                    </p>
                    <div>
                      <Chip onClick={onReconcile} disabled={reconciling}>
                        {reconciling ? 'Reconciling...' : 'Reconcile now'}
                      </Chip>
                    </div>
                  </div>
                )}
                <AddMapping
                  organizationId={organizationId}
                  groupId={group.id}
                  permissionGroups={permissionGroups}
                />
              </div>
            </div>
          )
        })}
      </div>
      <ChipConfirmModal
        open={active && pendingRemove !== undefined}
        onOpenChange={(open) => !open && setPendingRemoveId(null)}
        title='Remove mapping'
        text={[
          'Remove the mapping to ',
          {
            text: pendingRemove ? describeMapping(pendingRemove, permissionGroupNames) : '',
            bold: true,
          },
          '? ',
          pendingRemove?.targetKind === 'permission_group'
            ? 'Members may keep access through another permission group.'
            : 'Members lose this access unless they also have it another way.',
          ...(automaticMatchRemains
            ? [' Turn off Match permission groups by name first, or it will come back.']
            : []),
        ]}
        confirm={{
          label: 'Remove',
          onClick: handleRemove,
          pending: deleteMapping.isPending,
          pendingLabel: 'Removing...',
        }}
      />
    </>
  )
}
