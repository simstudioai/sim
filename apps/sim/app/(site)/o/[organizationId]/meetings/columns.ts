import type { MeetingView } from '@/hooks/queries/meetings'

export type MeetingColumnId = 'title' | 'summary' | 'owner' | 'date' | 'length' | 'deleted'

export interface MeetingColumn {
  id: MeetingColumnId
  header: string
  /** Its share of the row's width, against 1 for a plain column. */
  widthMultiplier?: number
}

const TITLE: MeetingColumn = { id: 'title', header: 'Title' }
const SUMMARY: MeetingColumn = { id: 'summary', header: 'Summary', widthMultiplier: 3 }
const DATE: MeetingColumn = { id: 'date', header: 'Date' }
const LENGTH: MeetingColumn = { id: 'length', header: 'Length' }

export const MEETING_COLUMNS: Record<MeetingView, readonly MeetingColumn[]> = {
  mine: [TITLE, SUMMARY, DATE, LENGTH],
  shared: [TITLE, SUMMARY, { id: 'owner', header: 'Owner', widthMultiplier: 1.2 }, DATE, LENGTH],
  deleted: [TITLE, SUMMARY, DATE, { id: 'deleted', header: 'Deleted' }],
}

/** The grid columns a row of `columns` lays its cells out in. */
export function meetingGridColumns(columns: readonly MeetingColumn[]): string {
  return columns.map((column) => `minmax(0, ${column.widthMultiplier ?? 1}fr)`).join(' ')
}

export const MEETING_VIEWS = [
  { value: 'mine', label: 'My meetings' },
  { value: 'shared', label: 'Shared with me' },
  { value: 'deleted', label: 'Recently deleted' },
] as const
