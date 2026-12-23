'use client'

import { useState } from 'react'
import { ActivityRow, ChipConfirmModal, EmptyLine, toast } from '@sim/emcn'
import { formatDate } from '@sim/utils/formatting'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { summarizeOAuthAccess } from '@/lib/auth/oauth-provider'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { useAuthorizedApps, useRevokeAuthorizedApp } from '@/hooks/queries/oauth-provider'

interface AuthorizedAppsProps {
  onBack: () => void
}

/**
 * The apps this account has authorized through Sim's OAuth provider. Revoking
 * one withdraws its consent and kills every token it holds, so the next
 * request it makes fails and the next sign-in asks again.
 */
export function AuthorizedApps({ onBack }: AuthorizedAppsProps) {
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const apps = useAuthorizedApps(searchTerm.trim())
  const revoke = useRevokeAuthorizedApp()
  const [pendingRevokeClientId, setPendingRevokeClientId] = useState<string | null>(null)

  const loadBlocked = isBlockingQueryError(apps)
  const list = (loadBlocked ? undefined : apps.data)?.pages.flatMap((page) => page.apps) ?? []
  const pendingRevoke = list.find((app) => app.clientId === pendingRevokeClientId) ?? null

  const confirmRevoke = async () => {
    if (!pendingRevokeClientId) return
    const appName = pendingRevoke?.name ?? 'app'
    await revoke.mutateAsync(pendingRevokeClientId)
    toast.success(`Revoked ${appName}`)
  }

  return (
    <>
      <SettingsPanel
        back={{
          onSelect: () => {
            setSearchTerm('')
            onBack()
          },
        }}
        title='Authorized apps'
        search={{
          value: searchTerm,
          onChange: setSearchTerm,
          placeholder: 'Search authorized apps…',
        }}
      >
        {apps.error && (loadBlocked || !apps.isFetchNextPageError) && (
          <SettingsQueryErrorState
            error={apps.error}
            fallback="Couldn't load authorized apps"
            isRetrying={apps.isFetching}
            onRetry={() => void apps.refetch()}
          />
        )}
        {loadBlocked || apps.isPending ? null : list.length === 0 && searchTerm.trim() ? (
          <EmptyLine>No matching apps</EmptyLine>
        ) : (
          <>
            <SettingsList empty='No authorized apps yet'>
              {list.map((app) => (
                <ActivityRow
                  key={app.clientId}
                  readOnly
                  title={app.name}
                  detail={summarizeOAuthAccess(app.scopes)}
                  textMetadata={`Authorized ${formatDate(new Date(app.authorizedAt))}`}
                  actions={
                    <SettingsRowActions
                      subject={app.name}
                      actions={[
                        deleteAction(() => setPendingRevokeClientId(app.clientId), {
                          label: 'Revoke',
                        }),
                      ]}
                    />
                  }
                />
              ))}
            </SettingsList>
            <SettingsListPagination
              hasNextPage={apps.hasNextPage}
              isFetchingNextPage={apps.isFetchingNextPage}
              isFetchNextPageError={apps.isFetchNextPageError}
              error={apps.error}
              fetchNextPage={apps.fetchNextPage}
              fallback="Couldn't load more authorized apps"
            />
          </>
        )}
      </SettingsPanel>

      <ChipConfirmModal
        open={pendingRevokeClientId !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRevokeClientId(null)
        }}
        title='Revoke access'
        text={[
          'Revoking ',
          { text: pendingRevoke?.name ?? 'this app', bold: true },
          ' ',
          'immediately signs it out everywhere.',
          ' You have to authorize it again to reconnect',
        ]}
        confirm={{
          label: 'Revoke',
          onClick: confirmRevoke,
          pendingLabel: 'Revoking…',
        }}
      />
    </>
  )
}
