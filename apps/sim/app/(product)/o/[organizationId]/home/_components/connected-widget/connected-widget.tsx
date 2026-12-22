'use client'

import { type ReactNode, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import type { MenuAction } from '@sim/emcn/menu'
import { Menu } from '@sim/emcn/menu'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import { Widget } from '@sim/emcn/widget'
import type {
  HomeAccountView,
  HomeCalendarChoice,
  HomeConnectOption,
  HomeWidgetActions,
  HomeWidgetState,
} from '@/app/(product)/_lib/shared/home'

const DISCONNECT_NOTICE =
  'Sim will stop reading this account everywhere it is used, including Connect. You can reconnect anytime.'

const COPY = {
  Email: { icon: 'I005', noun: 'email' },
  Calendar: { icon: 'I088', noun: 'calendar' },
} as const

interface ConnectedWidgetProps<T> {
  title: keyof typeof COPY
  state: HomeWidgetState<T>
  actions: HomeWidgetActions
  onHide: () => void
  children: (data: T) => ReactNode
}

interface AccountNoticesProps {
  accounts: readonly HomeAccountView[]
  onReconnect?: (accountId: string) => void
  onRetry: () => void
}

/** The accounts that did not contribute, listed above the ones that did. */
function AccountNotices({ accounts, onReconnect, onRetry }: AccountNoticesProps) {
  return accounts.map((account) => {
    if (account.problem === 'needs_reauth')
      return (
        <InlineNotice
          key={account.id}
          intent='warning'
          message={
            account.canReconnect
              ? `Reconnect ${account.label} to keep it up to date here.`
              : `${account.label} is paused. Ask an organization admin to turn it back on.`
          }
          action={
            account.canReconnect && onReconnect ? (
              <Button iconLeft='I065' size='sm' onClick={() => onReconnect(account.id)}>
                Reconnect
              </Button>
            ) : undefined
          }
        />
      )
    if (account.problem === 'unavailable')
      return (
        <FailureNotice
          key={account.id}
          intent='warning'
          message={`${account.label} could not be reached.`}
          onRetry={onRetry}
        />
      )
    if (account.problem === 'not_offered')
      return (
        <InlineNotice
          key={account.id}
          message={`Your organization does not allow ${account.label} here.`}
        />
      )
    if (account.problem === 'not_read')
      return (
        <InlineNotice
          key={account.id}
          message={`${account.label} is not shown. Home reads a limited number of accounts.`}
        />
      )
    return null
  })
}

/**
 * A connect button, or, when the viewer already signed in with this provider for another source, a
 * menu of those emails and Use another account: picking an email only asks the provider for consent.
 */
function connectOption(
  { id, label, icon, signIns }: HomeConnectOption,
  connect: HomeWidgetActions['connect']
) {
  if (!connect) return { label, icon }
  const onConnect = () => connect(id)
  const [first, ...rest] = signIns.map(
    (signIn): MenuAction => ({
      id: signIn.id,
      label: signIn.email,
      onSelect: () => connect(id, signIn.id),
    })
  )
  if (!first) return { label, icon, onConnect }
  const actions: [MenuAction, ...MenuAction[]] = [
    first,
    ...rest,
    { id: 'another', label: 'Use another account', separatorBefore: true, onSelect: onConnect },
  ]
  return { label, icon, onConnect, actions }
}

/**
 * Change calendar: one muted line while the list loads, then each account's calendars with the one
 * Home reads checked, under the account's name when there are several.
 */
function changeCalendarAction({ state, choose, retry }: HomeCalendarChoice): MenuAction {
  const group = { id: 'change-calendar', label: 'Change calendar' }
  if (state.status === 'loading' || (state.status === 'error' && state.retrying))
    return { ...group, loading: true, children: [] }
  if (state.status === 'error')
    return {
      ...group,
      children: [
        {
          id: 'retry',
          label: 'Try again',
          headingBefore: 'Your calendars could not load',
          onSelect: retry,
        },
      ],
    }
  const several = new Set(state.items.map((calendar) => calendar.accountId)).size > 1
  const [first, ...rest] = state.items.map(
    (calendar, index): MenuAction => ({
      id: `${calendar.accountId}:${calendar.id}`,
      label: calendar.name,
      checked: calendar.shown,
      headingBefore:
        several && calendar.accountId !== state.items[index - 1]?.accountId
          ? calendar.accountLabel
          : undefined,
      onSelect: () => choose(calendar),
    })
  )
  return first
    ? { ...group, children: [first, ...rest] }
    : { ...group, children: [{ id: 'none', label: 'No calendars', disabled: true }] }
}

export function ConnectedWidget<T>({
  title,
  state,
  actions,
  onHide,
  children,
}: ConnectedWidgetProps<T>) {
  const [disconnecting, setDisconnecting] = useState<HomeAccountView | null>(null)
  const { icon, noun } = COPY[title]
  const connected = 'accounts' in state ? state.accounts : []
  const several = connected.length > 1
  // Menu copy is sentence case: "Hide email", capitalized only for a product name such as
  // "Hide Google Calendar" (docs/platform-brief.md L327).
  // The host offers Change calendar for as long as the calendar is connected, so it stays while a
  // day loads or fails to.
  const choice = actions.calendars
  const menu: MenuAction[] = [{ id: 'hide', label: `Hide ${noun}`, onSelect: onHide }]
  if (choice) menu.push(changeCalendarAction(choice))
  for (const account of connected) {
    menu.push({
      id: `disconnect-${account.id}`,
      destructive: true,
      label: `Disconnect ${several ? account.label : noun}`,
      separatorBefore: account === connected[0],
      onSelect: () => setDisconnecting(account),
    })
  }
  const reconnectable =
    state.status === 'needs_reauth' ? state.accounts.filter((a) => a.canReconnect) : []
  return (
    <Widget
      label={title}
      icon={icon}
      action={
        <Menu
          label={`${title} actions`}
          icon='I108'
          align='end'
          actions={menu}
          onOpenChange={(open) => {
            if (open) choice?.open()
          }}
        />
      }
      connect={
        state.status === 'not_connected'
          ? {
              title: `Connect your ${noun}`,
              options: state.options.map((option) => connectOption(option, actions.connect)),
            }
          : undefined
      }
    >
      {state.status === 'not_offered' && (
        <EmptyState
          title={`Your organization has not turned on ${noun}`}
          description='Ask an organization admin to set it up under Settings › Sources.'
        />
      )}
      {state.status === 'needs_reauth' && (
        <EmptyState
          title={`Reconnect your ${noun}`}
          description={
            reconnectable.length
              ? `Sim can no longer read ${state.accounts.map((a) => a.label).join(', ')}.`
              : 'This connection is paused. Ask an organization admin to turn it back on.'
          }
          action={
            reconnectable.length && actions.reconnect
              ? reconnectable.map((account) => (
                  <Button
                    iconLeft='I065'
                    key={account.id}
                    size='sm'
                    onClick={() => actions.reconnect?.(account.id)}
                  >
                    {reconnectable.length > 1 ? `Reconnect ${account.label}` : 'Reconnect'}
                  </Button>
                ))
              : undefined
          }
        />
      )}
      {state.status === 'error' && (
        <FailureNotice
          message={`Your ${noun} could not load.`}
          retrying={state.retrying}
          onRetry={actions.retry}
        />
      )}
      {state.status === 'ready' && (
        <>
          <AccountNotices
            accounts={state.accounts}
            onReconnect={actions.reconnect}
            onRetry={actions.retry}
          />
          {children(state.data)}
        </>
      )}
      <AlertDialog
        target={disconnecting}
        onClose={() => setDisconnecting(null)}
        title={(account) => `Disconnect ${several ? account.label : noun}`}
        description={DISCONNECT_NOTICE}
        confirmLabel='Disconnect'
        pendingLabel='Disconnecting…'
        onConfirm={(account) => actions.disconnect(account.id)}
      />
    </Widget>
  )
}
