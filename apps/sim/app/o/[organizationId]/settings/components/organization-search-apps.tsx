'use client'

import { useState } from 'react'
import { ChipConfirmModal, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { formatRelativeTime } from '@sim/utils/formatting'
import type { OrganizationSearchApp } from '@/lib/api/contracts/organization-search-apps'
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
} from '@/hooks/queries/organization-search-apps'

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

function describeApp(app: OrganizationSearchApp) {
  const where = [...(app.onDevice ? ['On device'] : []), ...app.destinations].join(', ')
  const used = app.activeMembers > 0 ? `Used by ${plural(app.activeMembers, 'member')}` : null
  const connected =
    app.connectedMembers > 0
      ? `${plural(app.connectedMembers, 'member')} connected`
      : 'None connected'
  return [where, used, connected].filter(Boolean).join(' · ')
}

interface OrganizationSearchAppsProps {
  organizationId: string
}

/**
 * The OAuth apps members used with Sim Search or granted it, for an
 * organization admin to review and revoke. An app's name is the one it
 * registered, which it chose itself.
 */
export function OrganizationSearchApps({ organizationId }: OrganizationSearchAppsProps) {
  const apps = useOrganizationSearchApps(organizationId)
  const revoke = useRevokeOrganizationSearchApp(organizationId)
  const [pendingClientId, setPendingClientId] = useState<string | null>(null)

  const list = apps.data?.apps ?? []
  const pending = list.find((app) => app.clientId === pendingClientId) ?? null
  const pendingName = pending?.name ?? 'this app'

  const confirmRevoke = () => {
    if (!pendingClientId) return
    revoke.mutate(pendingClientId, {
      onSuccess: ({ revokedMembers }) =>
        toast.success(`Revoked ${pendingName} for ${plural(revokedMembers, 'member')}`),
      onError: (error) => toast.error(getErrorMessage(error, 'Failed to revoke access')),
      onSettled: () => setPendingClientId(null),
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
      ) : list.length === 0 ? (
        <SettingsEmptyState variant='inline'>No member has connected an app</SettingsEmptyState>
      ) : (
        <div className={RESOURCE_LIST_STACK}>
          {apps.data?.truncated && (
            <p className='text-[var(--text-muted)] text-caption'>
              {`Showing the ${list.length} most recently used apps.`}
            </p>
          )}
          {list.map((app) => (
            <SettingsResourceRow
              key={app.clientId}
              title={app.name ?? app.clientId}
              description={describeApp(app)}
              badge={
                app.lastUsedAt && (
                  <span className='whitespace-nowrap text-[var(--text-muted)] text-caption'>
                    {`used ${formatRelativeTime(app.lastUsedAt)}`}
                  </span>
                )
              }
              trailing={
                app.connectedMembers > 0 && (
                  <RowActionsMenu
                    label='Connected app actions'
                    actions={[
                      {
                        label: 'Revoke',
                        destructive: true,
                        onSelect: () => setPendingClientId(app.clientId),
                      },
                    ]}
                  />
                )
              }
            />
          ))}
        </div>
      )}

      <ChipConfirmModal
        open={pendingClientId !== null}
        onOpenChange={(open) => {
          if (!open) setPendingClientId(null)
        }}
        defaultAction='none'
        srTitle='Revoke access'
        title='Revoke access'
        text={[
          'Revoking ',
          { text: pendingName, bold: true },
          ' ',
          {
            text: `immediately signs it out for the ${plural(pending?.connectedMembers ?? 0, 'member')} who connected it, everywhere in Sim, not only Sim Search.`,
            error: true,
          },
          " Members can reconnect it unless your organization's allowed apps block it.",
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
