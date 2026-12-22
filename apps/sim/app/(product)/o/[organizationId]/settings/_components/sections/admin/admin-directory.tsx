'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { Dialog } from '@sim/emcn/dialog'
import { TextField } from '@sim/emcn/field'
import { Menu } from '@sim/emcn/menu'
import { Pagination } from '@sim/emcn/pagination'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice, StatusTag } from '@sim/emcn/status'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsHeaderActions } from '@/app/(product)/_components/settings-parts/settings-page'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import type { AdminConsole, DirectoryUser } from '@/app/(product)/_lib/data/admin-model'
import { AddUserDialog } from '@/app/(product)/o/[organizationId]/settings/_components/sections/admin/add-user-dialog'
import {
  ADMIN_PAGE_SIZE,
  useDirectorySearch,
} from '@/app/(product)/o/[organizationId]/settings/_components/sections/admin/directory-search'

type UserAction = 'Ban' | 'Promote' | 'Demote' | 'Reset two-factor'

interface AdminDirectoryProps {
  directory: AdminConsole['directory']
  onImpersonate: (user: DirectoryUser) => void
}

export function AdminDirectory({ directory, onImpersonate }: AdminDirectoryProps) {
  const [{ q, offset }, setSearch] = useDirectorySearch()
  const [adding, setAdding] = useState(false)
  const [pending, setPending] = useState<{ id: string; action: UserAction }>()
  const [reason, setReason] = useState('')
  const results = q ? directory.results : undefined
  const rows = q ? (results?.users ?? []) : directory.recent
  const pendingUser = rows.find((user) => user.id === pending?.id)
  const pages = Math.ceil((results?.total ?? 0) / ADMIN_PAGE_SIZE)
  const page = Math.floor(offset / ADMIN_PAGE_SIZE) + 1

  function confirmAction() {
    if (!pendingUser || !pending) return
    if (pending.action === 'Ban') return directory.ban(pendingUser, reason.trim())
    if (pending.action === 'Reset two-factor') return directory.resetTwoFactor(pendingUser)
    return directory.setRole(pendingUser, pending.action === 'Promote' ? 'admin' : 'user')
  }
  const action = pending?.action
  const userRows = rows.map((user) => {
    const busy = directory.busy(user.id)
    return (
      <ActivityRow
        key={user.id}
        density='comfortable'
        readOnly
        title={user.name || '—'}
        detail={user.email}
        textMetadata={user.role === 'admin' ? 'Admin' : 'User'}
        actions={
          (user.banned || user.id !== directory.operatorId) && (
            <>
              {user.banned && <StatusTag label='Banned' intent='danger' />}
              {user.id !== directory.operatorId && (
                <>
                  <Button
                    iconLeft='eye'
                    disabled={directory.impersonating || busy}
                    onClick={() => onImpersonate(user)}
                  >
                    Impersonate
                  </Button>
                  <Menu
                    label='User actions'
                    icon='I108'
                    align='end'
                    actions={[
                      {
                        id: 'reset',
                        label: 'Reset password',
                        icon: 'I137',
                        disabled: busy,
                        onSelect: () => directory.resetPassword(user),
                      },
                      {
                        id: 'reset-two-factor',
                        label: 'Reset two-factor',
                        icon: 'I136',
                        disabled: busy,
                        onSelect: () => setPending({ id: user.id, action: 'Reset two-factor' }),
                      },
                      {
                        id: 'role',
                        label: user.role === 'admin' ? 'Demote' : 'Promote',
                        icon: user.role === 'admin' ? ('I102' as const) : ('I023' as const),
                        destructive: user.role === 'admin',
                        disabled: busy,
                        onSelect: () =>
                          setPending({
                            id: user.id,
                            action: user.role === 'admin' ? 'Demote' : 'Promote',
                          }),
                      },
                      user.banned
                        ? {
                            id: 'unban',
                            label: 'Unban',
                            icon: 'I072',
                            disabled: busy,
                            onSelect: () => directory.unban(user),
                          }
                        : {
                            id: 'ban',
                            label: 'Ban',
                            icon: 'I105',
                            separatorBefore: true,
                            destructive: true,
                            disabled: busy,
                            onSelect: () => {
                              setReason('')
                              setPending({ id: user.id, action: 'Ban' })
                            },
                          },
                    ]}
                  />
                </>
              )}
            </>
          )
        }
      />
    )
  })
  return (
    <SectionStack>
      <SettingsHeaderActions>
        <Button iconLeft='I074' onClick={() => setAdding(true)}>
          Add user
        </Button>
      </SettingsHeaderActions>
      <DirectorySearch
        key={q}
        initial={q}
        searching={directory.searching}
        onSearch={(term) => void setSearch({ q: term || null, offset: null })}
      />
      {q ? (
        directory.error ? (
          <FailureNotice
            message={directory.error}
            retrying={directory.searching}
            onRetry={directory.retry}
          />
        ) : (
          results && (
            <SettingsList title='Users' empty='No matching users'>
              {userRows}
            </SettingsList>
          )
        )
      ) : (
        rows.length > 0 && (
          <SettingsList title='Recently impersonated' empty='No users yet'>
            {userRows}
          </SettingsList>
        )
      )}
      {q && pages > 1 && (
        <Pagination
          label='User search pages'
          page={page}
          pageCount={pages}
          disabled={directory.searching}
          onPageChange={(next) => void setSearch({ offset: (next - 1) * ADMIN_PAGE_SIZE })}
        />
      )}
      {adding && (
        <AddUserDialog
          onClose={() => setAdding(false)}
          onAdd={async (input) => {
            const email = await directory.addUser(input)
            void setSearch({ q: email, offset: null })
          }}
        />
      )}
      {pending && pendingUser && (
        <Dialog
          variant={action === 'Ban' ? 'form' : 'confirm'}
          open
          onOpenChange={(open) => {
            if (!open) setPending(undefined)
          }}
          title={`${action} ${pendingUser.name || pendingUser.email}`}
          description={
            action === 'Ban'
              ? `Banning ${pendingUser.email} signs them out everywhere and blocks them from signing back in. You can unban them later`
              : action === 'Reset two-factor'
                ? `Resetting removes ${pendingUser.email}'s two-factor authentication and signs them out everywhere. If their organization requires it, they set it up again on their next sign-in`
                : action === 'Demote'
                  ? `Demoting ${pendingUser.email} removes their platform admin access.`
                  : `Promoting ${pendingUser.email} grants full platform admin access, including impersonating any user`
          }
          confirmLabel={action === 'Reset two-factor' ? 'Reset' : pending.action}
          destructive={action !== 'Promote'}
          onConfirm={confirmAction}
        >
          {action === 'Ban' && (
            <TextField
              placeholder='Add a reason'
              label='Reason'
              optional
              value={reason}
              onChange={setReason}
            />
          )}
        </Dialog>
      )}
    </SectionStack>
  )
}

interface DirectorySearchProps {
  initial: string
  searching: boolean
  onSearch: (term: string) => void
}

function DirectorySearch({ initial, searching, onSearch }: DirectorySearchProps) {
  const [input, setInput] = useState(initial)
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        onSearch(input.trim())
      }}
    >
      <ControlBar
        search={
          <SearchField
            variant='quiet'
            label='Search users'
            placeholder='Search by email or paste a user ID…'
            value={input}
            onValueChange={setInput}
          />
        }
      >
        <Button iconLeft='I089' submit disabled={searching}>
          Search
        </Button>
      </ControlBar>
    </form>
  )
}
