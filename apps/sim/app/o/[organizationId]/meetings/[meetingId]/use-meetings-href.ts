import { useQueryStates } from 'nuqs'
import { organizationRoutes } from '@/lib/navigation/paths'
import {
  meetingsParsers,
  serializeMeetingsView,
} from '@/app/o/[organizationId]/meetings/search-params'

/** The meetings list a meeting was opened from, with its view and search: the meeting's Back. */
export function useMeetingsHref(organizationId: string): string {
  const [list] = useQueryStates(meetingsParsers)
  return serializeMeetingsView(organizationRoutes(organizationId).meetings, list)
}
