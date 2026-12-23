'use client'

import { EmptyLine } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { useQueryStates } from 'nuqs'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { ItemHolders, MemberAccess } from '@/ee/access-grants/components/access-views'
import { GrantEditor } from '@/ee/access-grants/components/grant-editor'
import { grantRow } from '@/ee/access-grants/components/grant-rows'
import { MemberPicker } from '@/ee/access-grants/components/member-picker'
import {
  accessGrantsSearchParams,
  accessGrantsUrlOptions,
  CREATE_GRANT_PARAM,
  GRANT_ID_PARAM,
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
  const grantView = useSettingsSubview({
    idParam: GRANT_ID_PARAM,
    createParam: CREATE_GRANT_PARAM,
  })
  const creatingGrant = grantView.creating || grantView.id === NEW_GRANT
  const openGrantId = creatingGrant ? null : grantView.id
  const grants = useAccessGrants(organizationId)
  const [searchTerm, setSearchTerm] = useSettingsSearch()

  /** Opens one view; the page search belongs to the view it was typed in, so it is cleared. */
  const show = (view: Partial<typeof params>, options?: { history: 'replace' }) => {
    setSearchTerm('')
    grantView.close({ history: 'replace' })
    void setParams(
      {
        'access-user': null,
        'access-item': null,
        'access-workspace': null,
        ...view,
      },
      options
    )
  }
  /** Closing a view replaces it, so Back does not reopen what was just closed; a grant goes back. */
  const backToList = () =>
    grantView.id !== null || grantView.creating
      ? grantView.close()
      : show({}, { history: 'replace' })
  const openGrant = (grantId: string) => {
    show({})
    grantView.open(grantId)
  }
  const viewMember = (userId: string) => show({ 'access-user': userId })
  /** From "Who has this", a person opens at the place the admin was looking at. */
  const viewMemberHere = (userId: string) =>
    show({ 'access-user': userId, 'access-workspace': params['access-workspace'] })
  const viewItem = (item: string) => show({ 'access-item': item })
  const setWorkspace = (workspaceId: string | null) =>
    void setParams({ 'access-workspace': workspaceId }, { history: 'replace' })

  if (creatingGrant || openGrantId) {
    return (
      <GrantEditor
        key={openGrantId ?? NEW_GRANT}
        organizationId={organizationId}
        grantId={openGrantId}
        onBack={backToList}
        onCreated={grantView.showCreated}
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
  const loadedGrants = isBlockingQueryError(grants) ? undefined : grants.data
  const matching = (loadedGrants ?? []).filter(
    (grant) =>
      grant.name.toLowerCase().includes(query) || grant.reason.toLowerCase().includes(query)
  )
  return (
    <SettingsPanel
      search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Search grants…' }}
      actions={
        loadedGrants
          ? [
              {
                id: 'create-grant',
                label: 'New grant',
                icon: Plus,
                variant: 'primary',
                onSelect: () => {
                  show({})
                  grantView.create()
                },
              },
            ]
          : []
      }
    >
      {grants.isError && (
        <SettingsQueryErrorState
          error={grants.error}
          fallback="Couldn't load grants"
          isRetrying={grants.isFetching}
          onRetry={() => void grants.refetch()}
        />
      )}
      {loadedGrants && (
        <>
          {query && matching.length === 0 ? (
            <EmptyLine>No matching grants</EmptyLine>
          ) : (
            <SettingsList empty='No grants yet'>
              {matching.map((grant) => grantRow(grant, openGrant))}
            </SettingsList>
          )}
          <SettingsSection label='Check access'>
            <SettingsRow label='Member'>
              <MemberPicker organizationId={organizationId} selected={null} onChange={viewMember} />
            </SettingsRow>
          </SettingsSection>
        </>
      )}
    </SettingsPanel>
  )
}
