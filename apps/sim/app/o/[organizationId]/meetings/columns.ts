import type { MeetingListView } from '@/app/o/[organizationId]/meetings/search-params'
import type { ResourceColumn } from '@/app/workspace/[workspaceId]/components/resource/resource'

const TITLE = { id: 'title', header: 'Name' }
const SUMMARY = { id: 'summary', header: 'Summary', widthMultiplier: 3, dropOrder: 2 }
const STATUS = { id: 'status', header: 'Status', dropOrder: 4 }
const DATE = { id: 'date', header: 'Date' }
const LENGTH = { id: 'length', header: 'Length', align: 'end', dropOrder: 3 } as const

export const MEETING_COLUMNS: Record<MeetingListView, readonly ResourceColumn[]> = {
  mine: [TITLE, SUMMARY, STATUS, DATE, LENGTH],
  shared: [
    TITLE,
    SUMMARY,
    { id: 'owner', header: 'Owner', widthMultiplier: 1.2, dropOrder: 1 },
    STATUS,
    DATE,
    LENGTH,
  ],
}

export const MEETING_VIEWS = [
  { value: 'mine', label: 'My meetings' },
  { value: 'shared', label: 'Shared with me' },
] as const

export const MEETINGS_SEARCH_PLACEHOLDER = 'Search meetings…'
