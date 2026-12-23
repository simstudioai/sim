'use client'

import { useState } from 'react'
import { ActivityRow, ChipConfirmModal, OverflowText, toast } from '@sim/emcn'
import { formatRelativeTime } from '@sim/utils/formatting'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import {
  ORGANIZATION_SEARCH_APP_ACTIVITY_DAYS,
  ORGANIZATION_SEARCH_APP_CLIENTS_MAX,
  type OrganizationSearchApp,
} from '@/lib/api/contracts/organization-search-apps'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { SettingsRowActions } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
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
        <OverflowText label={`Registered as ${otherNames.join(', ')}`} className='min-w-0' />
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

  const data = isBlockingQueryError(apps) ? undefined : apps.data

  const confirmRevoke = () => {
    if (!pending) return
    const { key, label } = pending
    revoke.mutate(key, {
      onSuccess: ({ revokedMembers }) =>
        toast.success(`Revoked ${label} for ${plural(revokedMembers, 'member')}`),
      onError: (error) =>
        toast.error("Couldn't revoke access", {
          description: getUserFacingErrorMessage(error, ''),
        }),
      onSettled: () => setPending(null),
    })
  }

  return (
    <>
      {apps.error && (
        <SettingsQueryErrorState
          error={apps.error}
          fallback="Couldn't load connected apps"
          isRetrying={apps.isFetching}
          onRetry={() => void apps.refetch()}
        />
      )}
      {!data ? null : (
        <>
          <SettingsList title='Connected apps' empty='No connected apps yet'>
            {data.apps.map((app) => (
              <ActivityRow
                key={app.key}
                readOnly
                title={app.label}
                detail={<AppDescription app={app} />}
                textMetadata={
                  app.lastUsedAt ? (
                    <span className='whitespace-nowrap'>
                      {`Used ${formatRelativeTime(app.lastUsedAt)}`}
                    </span>
                  ) : undefined
                }
                actions={
                  app.connectedMembers > 0 ? (
                    <SettingsRowActions
                      subject={app.label}
                      actions={[deleteAction(() => setPending(app), { label: 'Revoke' })]}
                    />
                  ) : undefined
                }
              />
            ))}
          </SettingsList>
          {data.truncated && (
            <p className='text-caption text-[var(--text-muted)]'>
              {`Showing apps from the ${ORGANIZATION_SEARCH_APP_CLIENTS_MAX.toLocaleString('en-US')} most recently used connections. Some apps or members may be missing.`}
            </p>
          )}
        </>
      )}

      <ChipConfirmModal
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open && !revoke.isPending) setPending(null)
        }}
        defaultAction='none'
        title='Revoke access'
        text={[
          'Revoking ',
          { text: pending?.label ?? 'this app', bold: true },
          ' ',
          {
            text: 'immediately signs it out for every member who connected it, everywhere in Sim, not only Sim Search.',
          },
          ' Members can reconnect it unless OAuth App Access in the default permission group blocks it and none of their grants allows it',
        ]}
        confirm={{
          label: 'Revoke',
          onClick: confirmRevoke,
          pending: revoke.isPending,
          pendingLabel: 'Revoking…',
        }}
      />
    </>
  )
}
