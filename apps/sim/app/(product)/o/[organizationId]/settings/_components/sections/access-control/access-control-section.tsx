'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { Checkbox } from '@sim/emcn/checkbox'
import { Dialog } from '@sim/emcn/dialog'
import { TextField } from '@sim/emcn/field'
import { SearchField } from '@sim/emcn/search-field'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsRead } from '@/app/(product)/_components/settings-parts/settings-read'
import {
  type PermissionGroup,
  type PermissionGroupWorkspaceRef,
  useAccessControlParams,
  useCreatePermissionGroup,
  usePermissionGroups,
} from '@/app/(product)/_lib/data/access-control'
import type { SettingsSectionProps } from '@/app/(product)/o/[organizationId]/settings/_components/section-registry'
import {
  GroupDetail,
  groupSummary,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/access-control/group-detail'
import { WorkspacePicker } from '@/app/(product)/o/[organizationId]/settings/_components/sections/access-control/workspace-picker'

interface CreateGroupModalProps {
  organizationId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

function CreateGroupModal({ organizationId, open, onOpenChange }: CreateGroupModalProps) {
  const createGroup = useCreatePermissionGroup()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [isDefault, setIsDefault] = useState(false)
  const [workspaces, setWorkspaces] = useState<PermissionGroupWorkspaceRef[]>([])

  function change(next: boolean) {
    if (!next) {
      setName('')
      setDescription('')
      setIsDefault(false)
      setWorkspaces([])
    }
    onOpenChange(next)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={change}
      title='Create permission group'
      description='Give the group a name and choose the workspaces it governs'
      confirmLabel={createGroup.isPending ? 'Creating…' : 'Create group'}
      confirmDisabled={!name.trim() || (!isDefault && workspaces.length === 0)}
      onConfirm={async () => {
        await createGroup.mutateAsync({
          organizationId,
          name: name.trim(),
          description: description.trim() || undefined,
          isDefault,
          workspaceIds: isDefault ? undefined : workspaces.map((workspace) => workspace.id),
        })
      }}
    >
      <TextField label='Name' placeholder='e.g., Marketing Team' value={name} onChange={setName} />
      <TextField
        label='Description'
        optional
        placeholder='e.g., Limited access for marketing users'
        value={description}
        onChange={setDescription}
      />
      <Checkbox
        label='Make this the organization default group'
        checked={isDefault}
        onCheckedChange={(checked) => {
          setIsDefault(checked)
          if (checked) setWorkspaces([])
        }}
      />
      <WorkspacePicker
        organizationId={organizationId}
        value={workspaces}
        onValueChange={setWorkspaces}
        isDefault={isDefault}
      />
    </Dialog>
  )
}

export default function AccessControlSection({ organization }: SettingsSectionProps) {
  const organizationId = organization.organization.id
  const groups = usePermissionGroups(organizationId)
  const params = useAccessControlParams()
  const [creating, setCreating] = useState(false)
  const permissionGroups = groups.data?.groups ?? []
  const query = params.search.trim().toLowerCase()
  const filtered = query
    ? permissionGroups.filter((group) => group.name.toLowerCase().includes(query))
    : permissionGroups
  // The default applies to everyone, so it lists apart from the groups that govern chosen workspaces.
  const defaultGroups = filtered.filter((group) => group.isDefault)
  const workspaceGroups = filtered.filter((group) => !group.isDefault)
  const groupRow = (group: PermissionGroup) => (
    <ActivityRow
      key={group.id}
      density='comfortable'
      title={group.name}
      detail={groupSummary(group)}
      onOpen={() => params.openGroup(group.id)}
    />
  )
  const selectedGroup = params.groupId
    ? permissionGroups.find((group) => group.id === params.groupId)
    : undefined

  /** A valid deep link never flashes the list before jumping to it; a dead id falls back to it. */
  if (params.groupId && groups.isPending) return null

  if (selectedGroup) {
    return (
      <GroupDetail
        key={selectedGroup.id}
        group={selectedGroup}
        organizationId={organizationId}
        hosted={organization.deployment.hosted}
        projectsEnabled={organization.featureFlags.projects}
        unavailableFeatures={groups.data?.unavailableFeatures ?? []}
        onBack={params.closeGroup}
      />
    )
  }

  return (
    <SectionStack>
      <SettingsPageHeader
        actions={
          <Button iconLeft='I074' onClick={() => setCreating(true)}>
            Create group
          </Button>
        }
      />
      {permissionGroups.length > 0 && (
        <ControlBar
          search={
            <SearchField
              variant='quiet'
              label='Search permission groups'
              placeholder='Search permission groups…'
              value={params.search}
              onValueChange={params.setSearch}
            />
          }
        />
      )}
      <SettingsRead query={groups} failureMessage='Failed to load permission groups'>
        {(list) => (
          <>
            {defaultGroups.length > 0 && (
              <SettingsList title='Organization default' empty='No default group yet'>
                {defaultGroups.map(groupRow)}
              </SettingsList>
            )}
            <SettingsList
              title='Workspace groups'
              empty={
                list.groups.length === 0
                  ? 'No permission groups yet'
                  : query
                    ? 'No matching workspace groups'
                    : 'No workspace groups yet'
              }
            >
              {workspaceGroups.map(groupRow)}
            </SettingsList>
          </>
        )}
      </SettingsRead>
      <CreateGroupModal
        organizationId={organizationId}
        open={creating}
        onOpenChange={setCreating}
      />
    </SectionStack>
  )
}
