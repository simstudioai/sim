'use client'

import { useState } from 'react'
import { ActivityRow, EmptyLine, toast } from '@sim/emcn'
import { Plus, Workspaces } from '@sim/emcn/icons'
import { useQueryState } from 'nuqs'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { OrganizationAccountWorkspaceAccess as WorkspaceAccess } from '@/lib/api/contracts/organization-accounts'
import { ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT } from '@/lib/credential-groups/limits'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { OrganizationConnectionRequests } from '@/ee/credential-groups/components/organization-connection-requests'
import { OrganizationWorkspaceGrantModal } from '@/ee/credential-groups/components/organization-workspace-grant-modal'
import { credentialGroupWorkspaceSearchParam } from '@/ee/credential-groups/search-params'
import {
  useOrganizationAccountWorkspaceAccess,
  useUpdateOrganizationAccountWorkspaceAccess,
} from '@/hooks/queries/organization-accounts'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'

type Grant = WorkspaceAccess['grants'][number]
type GrantEditor =
  { mode: 'create'; revision: number } | { mode: 'edit'; grant: Grant; revision: number }

interface OrganizationAccountWorkspaceAccessProps {
  organizationId: string
}

export function OrganizationAccountWorkspaceAccess({
  organizationId,
}: OrganizationAccountWorkspaceAccessProps) {
  const access = useOrganizationAccountWorkspaceAccess(organizationId)
  const [searchTerm, setSearchParam] = useQueryState(credentialGroupWorkspaceSearchParam.key, {
    ...credentialGroupWorkspaceSearchParam.parser,
    history: 'replace',
    clearOnDefault: true,
  })
  const setSearchTerm = useDebouncedSearchSetter(setSearchParam)
  const search = { value: searchTerm, onChange: setSearchTerm, placeholder: 'Search workspaces…' }
  const data = isBlockingQueryError(access) ? undefined : access.data
  const errorState = access.error && (
    <SettingsQueryErrorState
      error={access.error}
      fallback="Couldn't load workspace access"
      isRetrying={access.isFetching}
      onRetry={() => void access.refetch()}
    />
  )
  if (data)
    return (
      <>
        {errorState}
        <WorkspaceAccessForm
          key={organizationId}
          organizationId={organizationId}
          access={data}
          search={search}
        />
      </>
    )
  return <SettingsPanel search={search}>{errorState}</SettingsPanel>
}

interface WorkspaceAccessFormProps extends OrganizationAccountWorkspaceAccessProps {
  access: WorkspaceAccess
  search: { value: string; onChange: (value: string) => void; placeholder: string }
}

function WorkspaceAccessForm({ organizationId, access, search }: WorkspaceAccessFormProps) {
  const searchTerm = search.value
  const update = useUpdateOrganizationAccountWorkspaceAccess()
  const [editor, setEditor] = useState<GrantEditor | null>(null)
  const byId = new Map(access.workspaces.map((workspace) => [workspace.id, workspace]))
  const grantsById = new Map(access.grants.map((grant) => [grant.workspaceId, grant]))
  const typesById = new Map(access.credentialTypes.map((type) => [type.id, type.label]))
  if (grantsById.size !== access.grants.length)
    throw new Error('Workspace access contains duplicate workspaces')
  for (const grant of access.grants) {
    if (!byId.has(grant.workspaceId))
      throw new Error(`Workspace access references unavailable workspace ${grant.workspaceId}`)
    if (grant.access.mode === 'selected') {
      for (const type of grant.access.credentialTypes) {
        if (!typesById.has(type)) throw new Error(`Unknown credential type ${type}`)
      }
    }
  }
  const atGrantLimit = access.grants.length >= ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT
  const normalizedSearch = searchTerm.trim().toLowerCase()
  const visibleGrants = access.workspaces.flatMap((workspace) => {
    const grant = grantsById.get(workspace.id)
    return grant && workspace.name.toLowerCase().includes(normalizedSearch)
      ? [{ workspace, grant }]
      : []
  })

  const save = async (grants: WorkspaceAccess['grants'], revision: number) => {
    try {
      await update.mutateAsync({ organizationId, revision, grants })
      setEditor(null)
      toast.success('Workspace access updated')
    } catch (error) {
      toast.error("Couldn't update workspace access", {
        description: getUserFacingErrorMessage(error, ''),
      })
    }
  }
  const saveGrant = (grant: Grant) => {
    if (!editor) throw new Error('Workspace access editor is not open')
    if (editor.mode === 'create') {
      if (grantsById.has(grant.workspaceId)) throw new Error('Workspace already has access')
      void save([...access.grants, grant], editor.revision)
    } else {
      if (grant.workspaceId !== editor.grant.workspaceId)
        throw new Error('Cannot change the workspace of an existing grant')
      void save(
        access.grants.map((existing) =>
          existing.workspaceId === grant.workspaceId ? grant : existing
        ),
        editor.revision
      )
    }
  }

  return (
    <SettingsPanel
      search={search}
      actions={[
        {
          label: 'Add workspace',
          icon: Plus,
          variant: 'primary',
          disabled: update.isPending || atGrantLimit,
          disabledReason: atGrantLimit
            ? `Access is limited to ${ORGANIZATION_ACCOUNT_WORKSPACE_LIMIT.toLocaleString('en-US')} workspaces. Remove one to add another.`
            : undefined,
          onSelect: () => {
            update.reset()
            setEditor({ mode: 'create', revision: access.revision })
          },
        },
      ]}
    >
      {normalizedSearch && visibleGrants.length === 0 ? (
        <EmptyLine>No matching workspaces</EmptyLine>
      ) : (
        <SettingsList title='Workspaces' empty='No workspaces have access yet'>
          {visibleGrants.map(({ workspace, grant }) => {
            return (
              <ActivityRow
                key={workspace.id}
                leading={<Workspaces aria-hidden />}
                title={workspace.name}
                detail={
                  grant.access.mode === 'all'
                    ? 'All integrations'
                    : grant.access.credentialTypes
                        .map((type) => typesById.get(type) ?? type)
                        .sort((a, b) => a.localeCompare(b))
                        .join(', ')
                }
                disabled={update.isPending}
                onOpen={() => {
                  update.reset()
                  setEditor({ mode: 'edit', grant, revision: access.revision })
                }}
              />
            )
          })}
        </SettingsList>
      )}
      <OrganizationConnectionRequests organizationId={organizationId} />
      {editor && (
        <OrganizationWorkspaceGrantModal
          {...(editor.mode === 'create'
            ? ({ mode: 'create', organizationId, hasGrants: access.grants.length > 0 } as const)
            : ({
                mode: 'edit',
                grant: editor.grant,
                workspaceName: byId.get(editor.grant.workspaceId)?.name ?? '',
                onRemove: () =>
                  void save(
                    access.grants.filter((grant) => grant.workspaceId !== editor.grant.workspaceId),
                    editor.revision
                  ),
              } as const))}
          credentialTypes={access.credentialTypes}
          disabled={update.isPending}
          error={update.error?.message}
          onClose={() => setEditor(null)}
          onSave={saveGrant}
        />
      )}
    </SettingsPanel>
  )
}
