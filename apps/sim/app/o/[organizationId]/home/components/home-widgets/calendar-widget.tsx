'use client'

import { useState } from 'react'
import {
  Button,
  Chip,
  cn,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuStatus,
  MENU_STYLES,
  OverflowText,
} from '@sim/emcn'
import { ChevronLeft, ChevronRight } from '@sim/emcn/icons'
import { getBrowserTimezone, zonedWallClock } from '@sim/utils/timezone'
import { isRefusedReadError, readableData } from '@/lib/api/client/errors'
import type { HomeWidgetAccount } from '@/lib/api/contracts/organization-home'
import {
  type AccountWidgetConnection,
  AccountWidgetFrame,
} from '@/app/o/[organizationId]/home/components/home-widgets/account-widget'
import { CalendarTimeline } from '@/app/o/[organizationId]/home/components/home-widgets/calendar-timeline'
import {
  useOrganizationHomeCalendar,
  useOrganizationHomeCalendars,
} from '@/hooks/queries/organization-home'
import { useOrganizationHomeStore } from '@/stores/organization-home/store'

const NO_PICKS: Readonly<Record<string, string>> = {}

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

interface ChangeCalendarItemsProps {
  calendars: ReturnType<typeof useOrganizationHomeCalendars>
  picks: Readonly<Record<string, string>>
  onPick: (credentialId: string, calendarId: string | null) => void
}

/**
 * Change calendar, as items of the widget's `⋯`: each calendar account's calendars, under the
 * account's name when there are several, with the one Home shows checked.
 */
function ChangeCalendarItems({ calendars, picks, onPick }: ChangeCalendarItemsProps) {
  const data = readableData(calendars)
  const options = data?.calendars ?? []
  const accounts = (data?.accounts ?? []).filter((account) =>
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
    <>
      <DropdownMenuLabel>Change calendar</DropdownMenuLabel>
      <DropdownMenuStatus
        loading={calendars.isPending}
        error={calendars.isError ? "Couldn't load calendars" : null}
        onRetry={() => void calendars.refetch()}
      >
        {accounts.length === 0 && <div className={MENU_STYLES.empty}>No calendars</div>}
      </DropdownMenuStatus>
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
            <DropdownMenuLabel>
              <OverflowText label={account.displayName} />
            </DropdownMenuLabel>
          )}
          {options
            .filter((option) => option.credentialId === account.credentialId)
            .map((option) => (
              <DropdownMenuRadioItem key={option.id} value={option.id}>
                <OverflowText label={option.name} />
              </DropdownMenuRadioItem>
            ))}
        </DropdownMenuRadioGroup>
      ))}
    </>
  )
}

interface CalendarWidgetProps {
  organizationId: string
  userId: string
  connection: AccountWidgetConnection
  onHide: () => void
}

/**
 * Calendar: one day of the viewer's meetings across the calendar accounts they connected, read as
 * them, paged a day at a time in a 200px schedule. The calendar shown for each account is a choice
 * kept in this browser; the list to choose from is read only once the widget's `⋯` opens.
 */
export function CalendarWidget({
  organizationId,
  userId,
  connection,
  onHide,
}: CalendarWidgetProps) {
  const [timeZone] = useState(getBrowserTimezone)
  const [menuOpen, setMenuOpen] = useState(false)
  const today = zonedWallClock(new Date(), timeZone).slice(0, 10)
  const [offset, setOffset] = useState(0)
  const date = addDays(today, offset)
  const viewerKey = `${userId}:${organizationId}`
  const stored = useOrganizationHomeStore((state) => state.calendarPicks[viewerKey]) ?? NO_PICKS
  // Only the accounts still connected, so a pick left by a disconnected account is never sent.
  const picks = Object.fromEntries(
    Object.entries(stored).filter(([credentialId]) =>
      connection.credentialIds.includes(credentialId)
    )
  )
  const setCalendarPick = useOrganizationHomeStore((state) => state.setCalendarPick)
  const viewer = { organizationId, userId }
  const calendar = useOrganizationHomeCalendar(
    viewer,
    date,
    timeZone,
    Object.keys(picks).length ? picks : undefined,
    { enabled: connection.connected }
  )
  const calendars = useOrganizationHomeCalendars(viewer, { enabled: menuOpen })
  if (isRefusedReadError(calendar.error, { includeSignedOut: false })) return null
  const schedule = readableData(calendar)
  const toolbar = (
    <div className='flex items-center gap-0.5'>
      <span className='px-1 text-caption text-[var(--text-muted)]' aria-live='polite'>
        {dayLabel(date, today)}
      </span>
      {offset !== 0 && (
        <Chip size='sm' onClick={() => setOffset(0)}>
          Today
        </Chip>
      )}
      <Button
        variant='quiet'
        size='icon-sm'
        aria-label='Previous day'
        onClick={() => setOffset(offset - 1)}
      >
        <ChevronLeft className='size-3.5' />
      </Button>
      <Button
        variant='quiet'
        size='icon-sm'
        aria-label='Next day'
        onClick={() => setOffset(offset + 1)}
      >
        <ChevronRight className='size-3.5' />
      </Button>
    </div>
  )
  return (
    <AccountWidgetFrame
      label='Calendar'
      noun='calendar'
      connection={connection}
      onHide={onHide}
      read={{
        isPending: calendar.isPending,
        isError: calendar.isError,
        accounts: schedule?.accounts,
        isRetrying: calendar.isFetching,
        refetch: () => void calendar.refetch(),
      }}
      toolbar={toolbar}
      menuItems={
        <ChangeCalendarItems
          calendars={calendars}
          picks={picks}
          onPick={(credentialId, calendarId) =>
            setCalendarPick(viewerKey, credentialId, calendarId)
          }
        />
      }
      onMenuOpenChange={setMenuOpen}
      emptyLabel={offset === 0 ? 'No meetings today' : 'No meetings this day'}
    >
      {schedule && schedule.events.length > 0 && (
        <div
          aria-busy={calendar.isPlaceholderData}
          className={cn('transition-opacity', calendar.isPlaceholderData && 'opacity-60')}
        >
          <CalendarTimeline calendar={schedule} timeZone={timeZone} />
        </div>
      )}
    </AccountWidgetFrame>
  )
}
