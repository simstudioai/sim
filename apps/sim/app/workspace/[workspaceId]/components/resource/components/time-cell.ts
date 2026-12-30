import { formatRelativeTime } from '@sim/utils/formatting'
import type { ResourceCell } from '@/app/workspace/[workspaceId]/components/resource/resource'

/** A list's time column: {@link formatRelativeTime}, or an empty cell when there is no time. */
export function timeCell(dateValue: string | Date | null | undefined): ResourceCell {
  return { label: dateValue ? formatRelativeTime(dateValue) : null }
}
