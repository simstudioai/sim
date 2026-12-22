'use client'

import { useState } from 'react'
import { ActivityRow, Chip, ChipConfirmModal, ChipDropdown, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { PERMISSION_OPTIONS } from '@/components/permissions'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import type {
  ScimGroupMappingBody,
  ScimGroupMappingView,
} from '@/lib/api/contracts/organization-scim'
import type { PermissionGroupWorkspaceRef } from '@/lib/api/contracts/permission-groups'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { WorkspacePicker } from '@/ee/access-control/components/workspace-select'
import {
  type MappingTargetKind,
  TARGET_KIND_OPTIONS,
  type WorkspacePermission,
} from '@/ee/scim/components/options'
import {
  useDeleteScimGroupMapping,
  useScimGroupMappings,
  useUpsertScimGroupMapping,
} from '@/ee/scim/hooks/scim'

function describeMapping(mapping: ScimGroupMappingView): string {
  switch (mapping.targetKind) {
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
}

function AddMapping({ organizationId, groupId }: AddMappingProps) {
  const upsertMapping = useUpsertScimGroupMapping()
  const [targetKind, setTargetKind] = useState<MappingTargetKind>('workspace')
  const [workspace, setWorkspace] = useState<PermissionGroupWorkspaceRef | null>(null)
  const [permission, setPermission] = useState<WorkspacePermission>('read')
  const discardMapping = () => {
    setTargetKind('workspace')
    setWorkspace(null)
    setPermission('read')
  }
  useSettingsUnsavedGuard({
    isDirty: targetKind !== 'workspace' || workspace !== null || permission !== 'read',
    navigationBlocked: upsertMapping.isPending,
    onDiscard: discardMapping,
  })

  function buildBody(): ScimGroupMappingBody | null {
    switch (targetKind) {
      case 'workspace':
        return workspace
          ? { groupId, targetKind, workspaceId: workspace.id, permissionType: permission }
          : null
      case 'org_role':
        return { groupId, targetKind, role: 'admin' }
    }
  }

  const body = buildBody()

  async function handleAdd() {
    if (!body || upsertMapping.isPending) return
    try {
      const result = await upsertMapping.mutateAsync({ organizationId, body })
      discardMapping()
      toast.success(
        `Mapping saved. Checked ${result.reconciledUsers} member${result.reconciledUsers === 1 ? '' : 's'}.`
      )
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to add mapping'))
    }
  }

  return (
    <div className='flex flex-wrap items-center gap-2'>
      <ChipDropdown
        disabled={upsertMapping.isPending}
        aria-label='Mapping target type'
        align='start'
        value={targetKind}
        onChange={(next) => {
          discardMapping()
          setTargetKind(next as MappingTargetKind)
        }}
        options={[...TARGET_KIND_OPTIONS]}
        matchTriggerWidth={false}
      />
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
          <ChipDropdown
            disabled={upsertMapping.isPending}
            aria-label='Workspace permission'
            align='start'
            value={permission}
            onChange={(next) => setPermission(next as WorkspacePermission)}
            options={[...PERMISSION_OPTIONS]}
            matchTriggerWidth={false}
          />
        </>
      )}
      <Chip onClick={handleAdd} disabled={!body || upsertMapping.isPending}>
        {upsertMapping.isPending ? 'Adding…' : 'Add mapping'}
      </Chip>
    </div>
  )
}

interface GroupMappingsProps {
  organizationId: string
  active: boolean
}

export function GroupMappings({ organizationId, active }: GroupMappingsProps) {
  const {
    data: groups,
    isLoading,
    isError,
    error,
    isFetching,
    refetch,
  } = useScimGroupMappings(organizationId, active)
  const deleteMapping = useDeleteScimGroupMapping()
  const [pendingRemoveId, setPendingRemoveId] = useState<string | null>(null)
  const pendingRemove = groups
    ?.flatMap((group) => group.mappings)
    .find((mapping) => mapping.id === pendingRemoveId)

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

  const body = isLoading ? null : groups === undefined && isError ? (
    <SettingsQueryErrorState
      error={error}
      fallback='Failed to load directory groups'
      isRetrying={isFetching}
      onRetry={() => void refetch()}
      variant='inline'
    />
  ) : !groups || groups.length === 0 ? (
    <SettingsEmptyState variant='inline'>
      No groups yet. Groups appear here once your identity provider pushes them.
    </SettingsEmptyState>
  ) : (
    groups.map((group) => (
      <div key={group.id} className='flex flex-col gap-2'>
        <p className='text-sm text-[var(--text-primary)]'>
          {`${group.displayName} · ${group.memberCount} member${group.memberCount === 1 ? '' : 's'}`}
        </p>
        {group.mappings.length === 0 ? (
          <p className='text-caption text-[var(--text-muted)]'>No mappings yet</p>
        ) : (
          <ul className='m-0 -mx-2 flex flex-col gap-0.5 p-0'>
            {group.mappings.map((mapping) => (
              <ActivityRow
                key={mapping.id}
                readOnly
                title={describeMapping(mapping)}
                actions={
                  <Chip
                    className={DESTRUCTIVE_HOVER_CLASS}
                    aria-label={`Remove ${describeMapping(mapping)} mapping`}
                    disabled={deleteMapping.isPending}
                    onClick={() => setPendingRemoveId(mapping.id)}
                  >
                    Remove
                  </Chip>
                }
              />
            ))}
          </ul>
        )}
        <AddMapping organizationId={organizationId} groupId={group.id} />
      </div>
    ))
  )

  return (
    <SettingsSection label='Group mappings'>
      <p className='text-caption text-[var(--text-muted)]'>
        Map directory groups to workspaces or the organization admin role. Use Grants to give a
        directory group extra capabilities.
      </p>
      {body}
      <ChipConfirmModal
        open={active && pendingRemove !== undefined}
        onOpenChange={(open) => !open && setPendingRemoveId(null)}
        title='Remove mapping'
        text={[
          'Remove the mapping to ',
          {
            text: pendingRemove ? describeMapping(pendingRemove) : '',
            bold: true,
          },
          '? Members lose this access unless they also have it another way.',
        ]}
        confirm={{
          label: 'Remove',
          onClick: handleRemove,
          pending: deleteMapping.isPending,
          pendingLabel: 'Removing…',
        }}
      />
    </SettingsSection>
  )
}
