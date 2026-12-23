import type { ResourceColumn } from '@/app/workspace/[workspaceId]/components/resource/resource'
import type { MeetingView } from '@/hooks/queries/meetings'

const TITLE = { id: 'title', header: 'Title' }
const SUMMARY = { id: 'summary', header: 'Summary', widthMultiplier: 3, dropOrder: 2 }
const DATE = { id: 'date', header: 'Date' }
const LENGTH = { id: 'length', header: 'Length', dropOrder: 3 }

export const MEETING_COLUMNS: Record<MeetingView, readonly ResourceColumn[]> = {
  mine: [TITLE, SUMMARY, DATE, LENGTH],
  shared: [
    TITLE,
    SUMMARY,
    { id: 'owner', header: 'Owner', widthMultiplier: 1.2, dropOrder: 1 },
    DATE,
    LENGTH,
  ],
  deleted: [TITLE, SUMMARY, { ...DATE, dropOrder: 3 }, { id: 'deleted', header: 'Deleted' }],
}

export const MEETING_VIEWS = [
  { value: 'mine', label: 'My meetings' },
  { value: 'shared', label: 'Shared with me' },
  { value: 'deleted', label: 'Recently deleted' },
] as const
