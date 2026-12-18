import type { IconName } from '@sim/emcn/catalog/icon-geometry'

export interface CalendarMeeting {
  id: string
  title: string
  startMinute: number
  duration: number
  /** The meeting's own wall clock, when it runs past the edges of this day. */
  clock?: { startMinute: number; endMinute: number }
  providerUrl?: string
  people: { name: string }[]
}

export interface HomeAccountView {
  id: string
  label: string
  /** Why this account is not contributing to the widget; absent when it is. */
  problem?: 'needs_reauth' | 'unavailable' | 'not_offered' | 'not_read'
  canReconnect: boolean
}

export interface HomeConnectOption {
  id: string
  label: string
  icon: IconName
  /**
   * The viewer's own accounts on the same sign-in, saved for another source (a Google account used
   * for Drive, say), that connecting can start from; empty when there are none.
   */
  signIns: readonly HomeSignIn[]
}

/** A saved account offered by its email, so connecting only asks the provider for consent. */
export interface HomeSignIn {
  id: string
  email: string
}

/**
 * Every state an account-backed widget can be in. Each one renders differently, because an
 * organization that offers no email and a mailbox with no mail must never look alike.
 */
export type HomeWidgetState<T> =
  | { status: 'loading' }
  | { status: 'not_offered' }
  | { status: 'not_connected'; options: readonly HomeConnectOption[] }
  | { status: 'needs_reauth'; accounts: readonly HomeAccountView[] }
  | { status: 'error'; retrying: boolean }
  | { status: 'ready'; data: T; accounts: readonly HomeAccountView[] }

export interface HomeCalendarDay {
  date: string
  /** Null on any day but today, which is the only day with a current time. */
  nowMinute: number | null
  status: 'loading' | 'error' | 'ready'
  meetings: readonly CalendarMeeting[]
  allDay: readonly { id: string; title: string; providerUrl?: string }[]
}

export type HomeListState<T> =
  | { status: 'loading' }
  | { status: 'error'; retrying: boolean }
  | { status: 'ready'; items: readonly T[] }

export interface ActivityPoint {
  date: string
  value: number
}

export type HomeActivityState =
  | { status: 'hidden' }
  | { status: 'loading' }
  | { status: 'error'; retrying: boolean }
  | { status: 'ready'; points: readonly ActivityPoint[] }

/** One calendar Change calendar offers, under the account it belongs to. */
export interface HomeCalendarOption {
  accountId: string
  accountLabel: string
  id: string
  name: string
  /** The account's own calendar, which Home reads until another is picked. */
  primary: boolean
  /** Whether Home reads this calendar for its account now. */
  shown: boolean
}

/** Change calendar: its list is read once the widget's menu opens, and a pick holds in this browser. */
export interface HomeCalendarChoice {
  state: HomeListState<HomeCalendarOption>
  open: () => void
  choose: (calendar: HomeCalendarOption) => void
  retry: () => void
}

export interface HomeWidgetActions {
  /** Absent while the connection cannot be started, which disables its button. */
  /** `signInId` starts from one of the option's saved sign-ins; without it the provider asks which. */
  connect?: (optionId: string, signInId?: string) => void
  reconnect?: (accountId: string) => void
  disconnect: (accountId: string) => void | Promise<void>
  retry: () => void
  /** Only a connected calendar offers Change calendar. */
  calendars?: HomeCalendarChoice
}
