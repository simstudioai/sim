'use client'

import { useState } from 'react'
import { ActivityRow, Chip, ChipConfirmModal, toast } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { formatDate } from '@sim/utils/formatting'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import { summarizeOAuthAccess } from '@/lib/auth/oauth-provider'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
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

  const list = apps.data?.pages.flatMap((page) => page.apps) ?? []
  const pendingRevoke = list.find((app) => app.clientId === pendingRevokeClientId) ?? null

  const confirmRevoke = () => {
    if (!pendingRevokeClientId) return
    const appName = pendingRevoke?.name ?? 'app'
    revoke.mutate(pendingRevokeClientId, {
      onSuccess: () => toast.success(`Revoked ${appName}`),
      onError: (error) => toast.error(getErrorMessage(error, 'Failed to revoke access')),
      /** Keep the modal open so its pending state remains visible through the mutation. */
      onSettled: () => setPendingRevokeClientId(null),
    })
  }

  return (
    <>
      <SettingsPanel
        back={{
          text: 'General',
          icon: ArrowLeft,
          onSelect: () => {
            setSearchTerm('')
            onBack()
          },
        }}
        title='Authorized apps'
        description='Review and revoke apps that can act on your account.'
        search={{
          value: searchTerm,
          onChange: setSearchTerm,
          placeholder: 'Search authorized apps...',
        }}
      >
        {apps.isError && apps.data === undefined ? (
          <SettingsQueryErrorState
            error={apps.error}
            fallback='Failed to load authorized apps'
            isRetrying={apps.isFetching}
            onRetry={() => apps.refetch()}
          />
        ) : apps.isPending ? null : list.length === 0 && searchTerm.trim() ? (
          <SettingsEmptyState>{`No apps found matching "${searchTerm}"`}</SettingsEmptyState>
        ) : (
          <>
            <SettingsList title='Authorized apps' empty='No apps have access to your account'>
              {list.map((app) => (
                <ActivityRow
                  key={app.clientId}
                  readOnly
                  density='comfortable'
                  title={app.name}
                  detail={summarizeOAuthAccess(app.scopes)}
                  textMetadata={`authorized ${formatDate(new Date(app.authorizedAt))}`}
                  actions={
                    <Chip
                      className={DESTRUCTIVE_HOVER_CLASS}
                      onClick={() => setPendingRevokeClientId(app.clientId)}
                    >
                      Revoke
                    </Chip>
                  }
                />
              ))}
            </SettingsList>
            {apps.isError && !apps.isFetchNextPageError && (
              <SettingsQueryErrorState
                error={apps.error}
                fallback='Failed to load authorized apps'
                isRetrying={apps.isFetching}
                onRetry={() => apps.refetch()}
                variant='inline'
              />
            )}
            <SettingsListPagination
              hasNextPage={apps.hasNextPage}
              isFetchingNextPage={apps.isFetchingNextPage}
              isFetchNextPageError={apps.isFetchNextPageError}
              error={apps.error}
              fetchNextPage={apps.fetchNextPage}
              fallback='Failed to load more authorized apps'
            />
          </>
        )}
      </SettingsPanel>

      <ChipConfirmModal
        open={pendingRevokeClientId !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRevokeClientId(null)
        }}
        srTitle='Revoke access'
        title='Revoke access'
        text={[
          'Revoking ',
          { text: pendingRevoke?.name ?? 'this app', bold: true },
          ' ',
          { text: 'immediately signs it out everywhere.', error: true },
          ' You will have to authorize it again to reconnect.',
        ]}
        confirm={{
          label: 'Revoke',
          onClick: confirmRevoke,
          pending: revoke.isPending,
          pendingLabel: 'Revoking...',
        }}
      />
    </>
  )
}
