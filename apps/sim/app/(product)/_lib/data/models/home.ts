import type { RecentItem } from '@sim/emcn-platform/recent-items'
import type { ComposerInventory } from '@/app/(product)/_lib/data/models/composer'
import type { HomeMode } from '@/app/(product)/_lib/data/models/shell'
import type {
  CalendarMeeting,
  HomeActivityState,
  HomeCalendarDay,
  HomeListState,
  HomeWidgetActions,
  HomeWidgetState,
} from '@/app/(product)/_lib/shared/home'

export interface EmailItem {
  id: string
  sender: string
  subject: string
  excerpt: string
  receivedAt: number
  count?: number
  /** Where this message opens in its provider. Fixture mail has none. */
  url?: string
}

/** What fixtures supply. Live data fills `HomeView` directly. */
export interface HomeData {
  asOf: number
  firstName: string
  address: string
  /** Sorted UTC day buckets. Days omitted between the first and last bucket have zero activity. */
  activity: { date: string; tasks: number; searches: number }[]
  email: EmailItem[]
  calendar: {
    date: string
    nowMinute: number
    meetings: CalendarMeeting[]
  }
  composerInventory?: ComposerInventory
  connected: boolean
}

export interface HomeView {
  asOf: number
  greeting: string
  firstName?: string
  activity: Record<HomeMode, HomeActivityState>
  email: HomeWidgetState<readonly EmailItem[]>
  calendar: HomeWidgetState<HomeCalendarDay>
  recents: HomeListState<RecentItem>
  composerInventory?: ComposerInventory
}

export interface HomeActions {
  email: HomeWidgetActions
  calendar: HomeWidgetActions
  openEmail: (mail: EmailItem) => void
  changeDay: (delta: number) => void
  returnToToday: () => void
  retryActivity: () => void
  retryRecents: () => void
  removeRecent: (id: string) => void
  /** Opens the New link dialog; unset for a viewer who cannot create Sim links. */
  addLink?: () => void
}
