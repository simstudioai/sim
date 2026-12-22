'use client'

import { useState } from 'react'
import {
  Chip,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  OverflowText,
} from '@sim/emcn'
import { ChevronLeft, ChevronRight, MoreHorizontal } from '@sim/emcn/icons'
import { getBrowserTimezone } from '@sim/utils/timezone'
import type {
  HomeWidgetAccount,
  OrganizationHomeCalendar,
} from '@/lib/api/contracts/organization-home'
import {
  AccountNotes,
  AccountsMessage,
  accountsState,
  type AccountWidgetConnection,
  ConnectAccounts,
  isRefused,
  WidgetMessage,
  WidgetRowsLoading,
} from '@/app/o/[organizationId]/home/components/home-widgets/account-widget'
import { Widget } from '@/app/o/[organizationId]/home/components/home-widgets/widget'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  useOrganizationHomeCalendar,
  useOrganizationHomeCalendars,
} from '@/hooks/queries/organization-home'
import { useOrganizationHomeStore } from '@/stores/organization-home/store'

const NO_PICKS: Readonly<Record<string, string>> = {}

/** `YYYY-MM-DD` for an instant in a zone. */
function calendarDate(instant: number, timeZone: string) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant)
}

/** Whole days added to a `YYYY-MM-DD` date; noon UTC keeps the arithmetic off DST edges. */
function addDays(date: string, days: number) {
  const next = new Date(`${date}T12:00:00Z`)
  next.setUTCDate(next.getUTCDate() + days)
  return next.toISOString().slice(0, 10)
}

function dayLabel(date: string, today: string) {
  if (date === today) return 'Today'
  if (date === addDays(today, 1)) return 'Tomorrow'
  if (date === addDays(today, -1)) return 'Yesterday'
  return new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  })
}

function timeRange(startAt: string, endAt: string, timeZone: string) {
  const format = new Intl.DateTimeFormat(undefined, {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  })
  return format.formatRange(new Date(startAt), new Date(endAt))
}

function safeUrl(url: string | undefined) {
  return url?.startsWith('https://') ? url : undefined
}

function EventRow({
  event,
  timeZone,
}: {
  event: OrganizationHomeCalendar['events'][number]
  timeZone: string
}) {
  const href = safeUrl(event.url)
  const people = event.people.length
  const content = (
    <>
      <span className='w-[88px] shrink-0 text-caption text-[var(--text-muted)] tabular-nums'>
        {event.allDay ? 'All day' : timeRange(event.startAt, event.endAt, timeZone)}
      </span>
      <OverflowText
        label={event.title}
        className='min-w-0 flex-1 text-sm text-[var(--text-primary)]'
      />
      {people > 0 && (
        <span className='shrink-0 text-caption text-[var(--text-muted)] tabular-nums'>
          {people === 1 ? '1 person' : `${people} people`}
        </span>
      )}
    </>
  )
  const rowClass = 'flex min-h-[30px] min-w-0 items-center gap-2 rounded-lg px-2 py-1'
  return (
    <li>
      {href ? (
        <a
          href={href}
          target='_blank'
          rel='noopener noreferrer'
          className={`${rowClass} focus-visible:bg-[var(--surface-hover)] focus-visible:outline-none hover-hover:bg-[var(--surface-hover)]`}
        >
          {content}
        </a>
      ) : (
        <div className={rowClass}>{content}</div>
      )}
    </li>
  )
}

interface ChangeCalendarMenuProps {
  organizationId: string
  picks: Readonly<Record<string, string>>
  onPick: (credentialId: string, calendarId: string | null) => void
}

/**
 * Change calendar: each calendar account's calendars, under the account's name when there are
 * several, with the one Home shows checked. The list is read only once the menu opens.
 */
function ChangeCalendarMenu({ organizationId, picks, onPick }: ChangeCalendarMenuProps) {
  const [open, setOpen] = useState(false)
  const calendars = useOrganizationHomeCalendars(organizationId, { enabled: open })
  const options = calendars.data?.calendars ?? []
  const accounts = (calendars.data?.accounts ?? []).filter((account) =>
    options.some((option) => option.credentialId === account.credentialId)
  )
  const shownFor = (account: HomeWidgetAccount) => {
    const own = options.filter((option) => option.credentialId === account.credentialId)
    const picked = picks[account.credentialId]
    return (
      own.find((option) => option.id === picked)?.id ??
      own.find((option) => option.primary)?.id ??
      ''
    )
  }
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Chip leftIcon={MoreHorizontal} aria-label='Calendar actions' />
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' className='max-h-80 overflow-y-auto'>
        <DropdownMenuLabel>Change calendar</DropdownMenuLabel>
        {calendars.isPending && <DropdownMenuItem disabled>Loading calendars…</DropdownMenuItem>}
        {calendars.isError && (
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault()
              void calendars.refetch()
            }}
          >
            Your calendars could not load. Try again
          </DropdownMenuItem>
        )}
        {calendars.isSuccess && accounts.length === 0 && (
          <DropdownMenuItem disabled>No calendars</DropdownMenuItem>
        )}
        {accounts.map((account) => (
          <DropdownMenuRadioGroup
            key={account.credentialId}
            value={shownFor(account)}
            onValueChange={(calendarId) => {
              const option = options.find(
                (candidate) =>
                  candidate.credentialId === account.credentialId && candidate.id === calendarId
              )
              if (option) onPick(account.credentialId, option.primary ? null : option.id)
            }}
          >
            {accounts.length > 1 && (
              <DropdownMenuLabel className='truncate'>{account.displayName}</DropdownMenuLabel>
            )}
            {options
              .filter((option) => option.credentialId === account.credentialId)
              .map((option) => (
                <DropdownMenuRadioItem key={option.id} value={option.id}>
                  <span className='truncate'>{option.name}</span>
                </DropdownMenuRadioItem>
              ))}
          </DropdownMenuRadioGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface CalendarWidgetProps {
  organizationId: string
  connection: AccountWidgetConnection
}

/**
 * Calendar: one day of the viewer's meetings across the calendar accounts they connected, read as
 * them, paged a day at a time. The calendar shown for each account is a choice kept in this browser.
 */
export function CalendarWidget({ organizationId, connection }: CalendarWidgetProps) {
  const { viewer } = useOrganizationContext()
  const [timeZone] = useState(getBrowserTimezone)
  const today = calendarDate(Date.now(), timeZone)
  const [offset, setOffset] = useState(0)
  const date = addDays(today, offset)
  const viewerKey = `${viewer.userId}:${organizationId}`
  const stored = useOrganizationHomeStore((state) => state.calendarPicks[viewerKey]) ?? NO_PICKS
  // Only the accounts still connected, so a pick left by a disconnected account is never sent.
  const picks = Object.fromEntries(
    Object.entries(stored).filter(([credentialId]) =>
      connection.credentialIds.includes(credentialId)
    )
  )
  const setCalendarPick = useOrganizationHomeStore((state) => state.setCalendarPick)
  const calendar = useOrganizationHomeCalendar(
    organizationId,
    date,
    timeZone,
    Object.keys(picks).length ? picks : undefined,
    { enabled: connection.connected }
  )
  if (isRefused(calendar.error)) return null
  const retry = () => void calendar.refetch()
  const ready = calendar.data !== undefined && accountsState(calendar.data.accounts) === 'ready'
  const action = connection.connected ? (
    <div className='flex items-center gap-0.5'>
      <span className='px-1 text-sm text-[var(--text-muted)]' aria-live='polite'>
        {dayLabel(date, today)}
      </span>
      {offset !== 0 && <Chip onClick={() => setOffset(0)}>Today</Chip>}
      <Chip
        leftIcon={ChevronLeft}
        aria-label='Previous day'
        onClick={() => setOffset(offset - 1)}
      />
      <Chip leftIcon={ChevronRight} aria-label='Next day' onClick={() => setOffset(offset + 1)} />
      {ready && (
        <ChangeCalendarMenu
          organizationId={organizationId}
          picks={picks}
          onPick={(credentialId, calendarId) =>
            setCalendarPick(viewerKey, credentialId, calendarId)
          }
        />
      )}
    </div>
  ) : undefined
  const body = () => {
    if (!connection.connected)
      return <ConnectAccounts noun='calendar' targets={connection.targets} />
    if (calendar.isPending) return <WidgetRowsLoading />
    if (calendar.isError)
      return <AccountsMessage noun='calendar' accounts={[]} state='unavailable' onRetry={retry} />
    const { accounts, events } = calendar.data
    const state = accountsState(accounts)
    if (state === 'empty') return <ConnectAccounts noun='calendar' targets={connection.targets} />
    if (state !== 'ready')
      return <AccountsMessage noun='calendar' accounts={accounts} state={state} onRetry={retry} />
    return (
      <div className='h-full overflow-y-auto'>
        <AccountNotes accounts={accounts} />
        {events.length === 0 ? (
          <WidgetMessage>No meetings</WidgetMessage>
        ) : (
          <ul className='flex flex-col'>
            {events.map((event) => (
              <EventRow
                key={`${event.credentialId}:${event.id}`}
                event={event}
                timeZone={timeZone}
              />
            ))}
          </ul>
        )}
      </div>
    )
  }
  return (
    <Widget label='Calendar' action={action}>
      {body()}
    </Widget>
  )
}
