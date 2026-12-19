'use client'

import { Plus } from '@sim/emcn/icons'
import { useQueryStates } from 'nuqs'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { ItemHolders, MemberAccess } from '@/ee/access-grants/components/access-views'
import { GrantEditor } from '@/ee/access-grants/components/grant-editor'
import { GrantRows } from '@/ee/access-grants/components/grant-rows'
import { MemberPicker } from '@/ee/access-grants/components/member-picker'
import {
  accessGrantsSearchParams,
  accessGrantsUrlOptions,
  NEW_GRANT,
} from '@/ee/access-grants/components/search-params'
import { useAccessGrants } from '@/hooks/queries/access-grants'

interface AccessGrantsProps {
  organizationId: string
}

/**
 * The organization's grants, and the views that explain access: one grant, one member's access
 * at a place, and who has one item. Each view is a URL destination.
 */
export function AccessGrants({ organizationId }: AccessGrantsProps) {
  const [params, setParams] = useQueryStates(accessGrantsSearchParams, accessGrantsUrlOptions)
  const grants = useAccessGrants(organizationId)
  const [searchTerm, setSearchTerm] = useSettingsSearch()

  /** Opens one view; the page search belongs to the view it was typed in, so it is cleared. */
  const show = (view: Partial<typeof params>, options?: { history: 'replace' }) => {
    setSearchTerm('')
    void setParams(
      {
        grant: null,
        'access-user': null,
        'access-item': null,
        'access-workspace': null,
        ...view,
      },
      options
    )
  }
  /** Closing a view replaces it, so Back does not reopen what was just closed. */
  const backToList = () => show({}, { history: 'replace' })
  const openGrant = (grantId: string) => show({ grant: grantId })
  const viewMember = (userId: string) => show({ 'access-user': userId })
  /** From "Who has this", a person opens at the place the admin was looking at. */
  const viewMemberHere = (userId: string) =>
    show({ 'access-user': userId, 'access-workspace': params['access-workspace'] })
  const viewItem = (item: string) => show({ 'access-item': item })
  const setWorkspace = (workspaceId: string | null) =>
    void setParams({ 'access-workspace': workspaceId }, { history: 'replace' })

  if (params.grant) {
    return (
      <GrantEditor
        key={params.grant}
        organizationId={organizationId}
        grantId={params.grant === NEW_GRANT ? null : params.grant}
        onBack={backToList}
        onCreated={(grantId) => void setParams({ grant: grantId }, { history: 'replace' })}
        onViewMember={viewMember}
        onViewItem={viewItem}
      />
    )
  }
  if (params['access-user']) {
    return (
      <MemberAccess
        organizationId={organizationId}
        userId={params['access-user']}
        workspaceId={params['access-workspace']}
        onWorkspaceChange={setWorkspace}
        onBack={backToList}
        onMemberChange={(userId) =>
          void setParams({ 'access-user': userId }, { history: 'replace' })
        }
        onOpenGrant={openGrant}
      />
    )
  }
  if (params['access-item']) {
    return (
      <ItemHolders
        organizationId={organizationId}
        item={params['access-item']}
        workspaceId={params['access-workspace']}
        onWorkspaceChange={setWorkspace}
        onBack={backToList}
        onOpenGrant={openGrant}
        onViewMember={viewMemberHere}
      />
    )
  }

  const query = searchTerm.trim().toLowerCase()
  const matching = (grants.data ?? []).filter(
    (grant) =>
      grant.name.toLowerCase().includes(query) || grant.reason.toLowerCase().includes(query)
  )
  return (
    <SettingsPanel
      search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Search grants...' }}
      actions={[
        {
          id: 'create-grant',
          text: 'Create grant',
          icon: Plus,
          variant: 'primary',
          onSelect: () => show({ grant: NEW_GRANT }),
        },
      ]}
    >
      <SettingsSection label='Check access'>
        <MemberPicker
          organizationId={organizationId}
          selected={null}
          onChange={viewMember}
          placeholder='Choose a member'
        />
      </SettingsSection>
      {grants.isError ? (
        <SettingsQueryErrorState
          error={grants.error}
          fallback='Failed to load grants'
          isRetrying={grants.isFetching}
          onRetry={() => void grants.refetch()}
          variant='inline'
        />
      ) : grants.isPending ? (
        <SettingsEmptyState variant='inline'>Loading grants...</SettingsEmptyState>
      ) : (
        <SettingsSection label={`Grants (${matching.length})`}>
          {matching.length === 0 ? (
            <SettingsEmptyState variant='inline'>
              {query ? `No grants matching "${searchTerm.trim()}"` : 'No grants yet'}
            </SettingsEmptyState>
          ) : (
            <GrantRows grants={matching} onOpen={openGrant} />
          )}
        </SettingsSection>
      )}
    </SettingsPanel>
  )
}
