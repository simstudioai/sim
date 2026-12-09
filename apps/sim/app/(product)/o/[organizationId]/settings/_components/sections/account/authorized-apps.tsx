'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { DataTable } from '@sim/emcn/data-display'
import { EmptyState } from '@sim/emcn/empty-state'
import { Menu } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import { useAuthorizedAppsList } from '@/app/(product)/_lib/shared/account'

const TITLE = 'Authorized apps'
const COLUMNS = [
  { key: 'name', label: 'App', kind: 'text' },
  { key: 'access', label: 'Access', kind: 'text', showFrom: 'compact' },
  { key: 'authorized', label: 'Authorized', kind: 'text', showFrom: 'wide' },
] as const

/**
 * Apps this account authorized through Sim. Revoking one withdraws its consent and kills every token
 * it holds, so its next request fails and its next sign-in asks again.
 */
export function AuthorizedApps() {
  const list = useAuthorizedAppsList()
  const [revoking, setRevoking] = useState<{ id: string; name: string } | null>(null)
  if (list.status === 'error')
    return (
      <FailureNotice
        message={list.error ?? 'Failed to load authorized apps'}
        onRetry={list.retry}
      />
    )
  return (
    <>
      <ControlBar
        search={
          <SearchField
            variant='quiet'
            label='Search authorized apps'
            placeholder='Search authorized apps…'
            value={list.search}
            onValueChange={list.setSearch}
          />
        }
      />
      {list.status === 'pending' ? null : list.apps.length === 0 ? (
        <EmptyState
          title={list.term ? 'No matching apps' : 'No apps have access to your account'}
        />
      ) : (
        <DataTable
          title={TITLE}
          titleHidden
          columns={COLUMNS}
          loadMore={list.loadMore}
          rows={list.apps.map((app) => ({
            id: app.id,
            values: { name: app.name, access: app.access, authorized: app.authorized },
            action: (
              <Menu
                label={`${app.name} actions`}
                icon='I108'
                align='end'
                actions={[
                  {
                    id: 'revoke',
                    label: 'Revoke',
                    destructive: true,
                    onSelect: () => setRevoking({ id: app.id, name: app.name }),
                  },
                ]}
              />
            ),
          }))}
        />
      )}
      <AlertDialog
        target={revoking}
        onClose={() => setRevoking(null)}
        title='Revoke access'
        confirmLabel='Revoke'
        pendingLabel='Revoking…'
        description={`Revoking ${revoking?.name ?? 'this app'} immediately signs it out everywhere. You will have to authorize it again to reconnect.`}
        onConfirm={(app) => list.revoke(app.id, app.name)}
      />
    </>
  )
}
