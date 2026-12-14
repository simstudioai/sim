'use client'

import { type ReactNode, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Combobox } from '@sim/emcn/combobox'
import { Dialog } from '@sim/emcn/dialog'
import { EmptyState } from '@sim/emcn/empty-state'
import { Menu } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { parseAsString, useQueryState } from 'nuqs'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import {
  ActionRow,
  FieldStack,
  SectionStack,
} from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  SettingsRow,
  SettingsSurface,
} from '@/app/(product)/_components/settings-parts/settings-section'
import type {
  CredentialGroupActions,
  WorkspaceGrant,
} from '@/app/(product)/_lib/data/credential-group-actions'
import {
  type CredentialGroupsData,
  MAX_WORKSPACE_GRANTS,
} from '@/app/(product)/_lib/data/models/connected-accounts'
import { LOCALE } from '@/app/(product)/_lib/shared/time'

interface GroupAccessProps {
  data: CredentialGroupsData
  actions: CredentialGroupActions
  /** Workflow connection requests, which only live data has. */
  connectionRequests?: ReactNode
}

export function GroupAccess({ data, actions, connectionRequests }: GroupAccessProps) {
  const [search, setSearch] = useQueryState(
    'credential-group-workspace',
    parseAsString.withDefault('')
  )
  const [editing, setEditing] = useState<WorkspaceGrant>()
  const [removing, setRemoving] = useState<{ workspaceId: string; name: string }>()
  const available = data.workspaces.filter(
    (workspace) => !data.grants.some((grant) => grant.workspaceId === workspace.id)
  )
  const visible = data.workspaces.filter(
    (workspace) =>
      workspace.name.toLowerCase().includes(search.trim().toLowerCase()) &&
      data.grants.some((grant) => grant.workspaceId === workspace.id)
  )
  const searching = search.trim().length > 0
  const existing = editing && data.grants.some((grant) => grant.workspaceId === editing.workspaceId)
  const atLimit = data.grants.length >= MAX_WORKSPACE_GRANTS
  const addWorkspace = (
    <Button
      size='sm'
      disabled={!available.length || atLimit}
      disabledReason={
        atLimit
          ? `Access is limited to ${MAX_WORKSPACE_GRANTS.toLocaleString(LOCALE)} workspaces`
          : 'Every workspace already has access'
      }
      onClick={() => setEditing({ workspaceId: '', types: [] })}
    >
      Add workspace
    </Button>
  )
  return (
    <SectionStack>
      {data.grants.length > 0 && (
        <ControlBar
          search={
            <SearchField
              variant='quiet'
              label='Search workspaces'
              placeholder='Search workspaces…'
              value={search}
              onValueChange={(value) => void setSearch(value)}
            />
          }
        />
      )}
      {visible.length === 0 ? (
        searching && data.grants.length > 0 ? (
          <EmptyState title='No matching workspaces' />
        ) : (
          <EmptyState
            title='No workspaces have access'
            description='Let a workspace use accounts from this pool'
            action={addWorkspace}
          />
        )
      ) : (
        <SettingsSurface>
          {visible.map((workspace) => {
            const grant = data.grants.find((item) => item.workspaceId === workspace.id)
            if (!grant) return null
            const description =
              grant.types === 'all'
                ? 'All integrations'
                : grant.types
                    .map(
                      (type) =>
                        data.credentialTypes.find((item) => item.value === type)?.label ?? type
                    )
                    .sort()
                    .join(', ')
            return (
              <SettingsRow key={workspace.id} label={workspace.name} description={description}>
                <ActionRow>
                  <Button size='sm' onClick={() => setEditing(grant)}>
                    Edit access
                  </Button>
                  <Menu
                    icon='I108'
                    label={`${workspace.name} actions`}
                    actions={[
                      {
                        id: 'remove',
                        label: 'Remove',
                        destructive: true,
                        onSelect: () =>
                          setRemoving({ workspaceId: workspace.id, name: workspace.name }),
                      },
                    ]}
                  />
                </ActionRow>
              </SettingsRow>
            )
          })}
          <SettingsRow
            label='Grant workspace access'
            description='Let a workspace use accounts from this pool'
          >
            {addWorkspace}
          </SettingsRow>
        </SettingsSurface>
      )}
      {connectionRequests}
      {editing && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setEditing(undefined)
          }}
          title={
            existing
              ? `Edit ${data.workspaces.find((item) => item.id === editing.workspaceId)?.name} access`
              : 'Add workspace'
          }
          confirmLabel={existing ? 'Save access' : 'Add workspace'}
          confirmDisabled={!editing.workspaceId || !editing.types.length}
          onConfirm={() =>
            actions.saveGrants(
              existing
                ? data.grants.map((item) =>
                    item.workspaceId === editing.workspaceId ? editing : item
                  )
                : [...data.grants, editing]
            )
          }
        >
          <FieldStack>
            {!existing && (
              <Combobox
                label='Workspace'
                searchLabel='Search workspaces'
                placeholder='Select workspace'
                options={available.map((item) => ({ value: item.id, label: item.name }))}
                value={editing.workspaceId || null}
                onValueChange={(value) => setEditing({ ...editing, workspaceId: value ?? '' })}
              />
            )}
            <Combobox
              multiple
              label='Integrations'
              searchLabel='Search integrations'
              placeholder='Select integrations'
              options={[
                { value: 'all', label: 'All integrations, including future ones' },
                ...data.credentialTypes,
              ]}
              value={editing.types === 'all' ? ['all'] : editing.types}
              onValueChange={(values) =>
                setEditing({
                  ...editing,
                  types:
                    editing.types !== 'all' && values.includes('all')
                      ? 'all'
                      : values.filter((value) => value !== 'all'),
                })
              }
            />
          </FieldStack>
        </Dialog>
      )}
      <AlertDialog
        target={removing}
        onClose={() => setRemoving(undefined)}
        title={({ name }) => `Remove ${name}`}
        description='The workspace can no longer use accounts from this pool.'
        confirmLabel='Remove'
        pendingLabel='Removing…'
        onConfirm={({ workspaceId }) =>
          actions.saveGrants(data.grants.filter((grant) => grant.workspaceId !== workspaceId))
        }
      />
    </SectionStack>
  )
}
