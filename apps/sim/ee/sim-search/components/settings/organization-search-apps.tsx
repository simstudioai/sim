'use client'

import { useState } from 'react'
import { ChipConfirmModal, OverflowText, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { formatRelativeTime } from '@sim/utils/formatting'
import {
  ORGANIZATION_SEARCH_APP_ACTIVITY_DAYS,
  ORGANIZATION_SEARCH_APP_CLIENTS_MAX,
  type OrganizationSearchApp,
} from '@/lib/api/contracts/organization-search-apps'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  useOrganizationSearchApps,
  useRevokeOrganizationSearchApp,
} from '@/ee/sim-search/hooks/organization-search-apps'

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

interface AppDescriptionProps {
  app: OrganizationSearchApp
}

/** The registered names truncate first, so the member counts always show. */
function AppDescription({ app }: AppDescriptionProps) {
  const label = app.label.toLowerCase()
  const otherNames = app.names.filter((name) => name.toLowerCase() !== label)
  const counts = [
    app.activeMembers > 0
      ? `Used by ${plural(app.activeMembers, 'member')} in ${ORGANIZATION_SEARCH_APP_ACTIVITY_DAYS} days`
      : null,
    app.connectedMembers > 0
      ? `${plural(app.connectedMembers, 'member')} connected`
      : 'No members connected',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <span className='flex min-w-0'>
      {otherNames.length > 0 && (
        <OverflowText
          label={`Registered as ${otherNames.join(', ')}`}
          className='min-w-0'
          focusTarget='nearest-interactive'
        />
      )}
      <span className='shrink-0 whitespace-pre'>
        {otherNames.length > 0 ? ` · ${counts}` : counts}
      </span>
    </span>
  )
}

interface OrganizationSearchAppsProps {
  organizationId: string
}

/**
 * The apps members used with Sim Search or granted it, one row per app however
 * many installs it has, for an organization admin to review and revoke. The
 * names shown are the ones the apps registered, which they chose themselves.
 */
export function OrganizationSearchApps({ organizationId }: OrganizationSearchAppsProps) {
  const apps = useOrganizationSearchApps(organizationId)
  const revoke = useRevokeOrganizationSearchApp(organizationId)
  // A snapshot, so a refetch can't change what the open dialog promises.
  const [pending, setPending] = useState<OrganizationSearchApp | null>(null)

  const list = apps.data?.apps ?? []

  const confirmRevoke = () => {
    if (!pending) return
    const { key, label } = pending
    revoke.mutate(key, {
      onSuccess: ({ revokedMembers }) =>
        toast.success(`Revoked ${label} for ${plural(revokedMembers, 'member')}`),
      onError: (error) => toast.error(getErrorMessage(error, 'Failed to revoke access')),
      onSettled: () => setPending(null),
    })
  }

  return (
    <SettingsSection label='Connected apps'>
      {apps.isError && apps.data === undefined ? (
        <SettingsQueryErrorState
          variant='inline'
          error={apps.error}
          fallback='Failed to load connected apps'
          isRetrying={apps.isFetching}
          onRetry={() => void apps.refetch()}
        />
      ) : apps.isPending ? (
        <SettingsEmptyState variant='inline'>Loading connected apps…</SettingsEmptyState>
      ) : (
        <div className={RESOURCE_LIST_STACK}>
          {apps.isError && (
            <SettingsQueryErrorState
              variant='inline'
              error={apps.error}
              fallback='Failed to refresh connected apps'
              isRetrying={apps.isFetching}
              onRetry={() => void apps.refetch()}
            />
          )}
          {apps.data?.truncated && (
            <p className='text-caption text-[var(--text-muted)]'>
              {`Showing apps from the ${ORGANIZATION_SEARCH_APP_CLIENTS_MAX.toLocaleString('en-US')} most recently used connections. Some apps or members may be missing.`}
            </p>
          )}
          {list.length === 0 ? (
            <SettingsEmptyState variant='inline'>No member has connected an app</SettingsEmptyState>
          ) : (
            list.map((app) => (
              <SettingsResourceRow
                key={app.key}
                title={app.label}
                description={<AppDescription app={app} />}
                badge={
                  app.lastUsedAt && (
                    <span className='text-caption whitespace-nowrap text-[var(--text-muted)]'>
                      {`used ${formatRelativeTime(app.lastUsedAt)}`}
                    </span>
                  )
                }
                trailing={
                  <span className={app.connectedMembers > 0 ? undefined : 'invisible'}>
                    <RowActionsMenu
                      label={`${app.label} actions`}
                      actions={[
                        { label: 'Revoke', destructive: true, onSelect: () => setPending(app) },
                      ]}
                    />
                  </span>
                }
              />
            ))
          )}
        </div>
      )}

      <ChipConfirmModal
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null)
        }}
        defaultAction='none'
        srTitle='Revoke access'
        title='Revoke access'
        text={[
          'Revoking ',
          { text: pending?.label ?? 'this app', bold: true },
          ' ',
          {
            text: 'immediately signs it out for every member who connected it, everywhere in Sim, not only Sim Search.',
            error: true,
          },
          ' Members can reconnect it unless OAuth App Access in the default permission group blocks it and none of their grants allows it.',
        ]}
        confirm={{
          label: 'Revoke',
          onClick: confirmRevoke,
          pending: revoke.isPending,
          pendingLabel: 'Revoking...',
        }}
      />
    </SettingsSection>
  )
}
