'use client'

import { useMemo, useState } from 'react'
import { Avatar, Chip, ChipTabs, OverflowText, toast } from '@sim/emcn'
import { Mic } from '@sim/emcn/icons'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import type { MeetingListItem } from '@/lib/api/contracts/meetings'
import { organizationRoutes } from '@/lib/navigation/paths'
import { MEETING_COLUMNS, MEETING_VIEWS } from '@/app/o/[organizationId]/meetings/columns'
import { copyMeetingLink } from '@/app/o/[organizationId]/meetings/copy-meeting-link'
import { DeleteMeetingModal } from '@/app/o/[organizationId]/meetings/delete-meeting-modal'
import { formatMeetingDate, formatMeetingLength } from '@/app/o/[organizationId]/meetings/format'
import { MeetingContextMenu } from '@/app/o/[organizationId]/meetings/meeting-context-menu'
import { MeetingStatus } from '@/app/o/[organizationId]/meetings/meeting-status'
import { meetingsParsers, meetingsUrlKeys } from '@/app/o/[organizationId]/meetings/search-params'
import { ShareMeetingModal } from '@/app/o/[organizationId]/meetings/share-meeting-modal'
import { useRecordMeeting } from '@/app/o/[organizationId]/meetings/use-record-meeting'
import { ResourceLoadError } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import {
  Resource,
  type ResourceRow,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  isRecording,
  isRefused,
  type MeetingView,
  useMeetings,
  useRestoreMeeting,
} from '@/hooks/queries/meetings'
import { useContextMenu } from '@/hooks/use-context-menu'

interface RestoreMeetingProps {
  organizationId: string
  meeting: MeetingListItem
}

function RestoreMeeting({ organizationId, meeting }: RestoreMeetingProps) {
  const { mutate: restore, isPending } = useRestoreMeeting(organizationId)
  return (
    <Chip
      variant='border'
      mobileCompact
      className='shrink-0'
      disabled={isPending}
      aria-label={`Restore ${meeting.title}`}
      onClick={() => restore(meeting.id, { onError: (error) => toast.error(error.message) })}
    >
      {isPending ? 'Restoring…' : 'Restore'}
    </Chip>
  )
}

const EMPTY_LINE: Record<MeetingView, string> = {
  mine: 'No meetings yet',
  shared: 'No shared meetings yet',
  deleted: 'No deleted meetings',
}

interface MeetingsProps {
  organizationId: string
}

/** The meetings a person recorded, those shared with them, and those they deleted. */
export function Meetings({ organizationId }: MeetingsProps) {
  const router = useRouter()
  const [{ view }, setView] = useQueryStates(meetingsParsers, meetingsUrlKeys)
  const meetings = useMeetings(organizationId, view)
  const { action, modal } = useRecordMeeting(organizationId)

  const contextMenu = useContextMenu()
  const [menuMeetingId, setMenuMeetingId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<MeetingListItem | null>(null)
  /** The meeting last shared here, kept mounted so an email that failed is offered again. */
  const [shared, setShared] = useState<MeetingListItem | null>(null)
  const [sharing, setSharing] = useState(false)

  const pages = isRefused(meetings.error) ? undefined : meetings.data?.pages
  const meetingsById = useMemo(
    () => new Map((pages ?? []).flatMap((page) => page.meetings).map((m) => [m.id, m])),
    [pages]
  )
  const menuMeeting = menuMeetingId ? meetingsById.get(menuMeetingId) : undefined
  // A meeting can leave the list while its menu is open; forgetting it keeps the menu from
  // reappearing at the old position.
  if (menuMeetingId && !menuMeeting) setMenuMeetingId(null)
  const menuPath = menuMeeting && organizationRoutes(organizationId).meeting(menuMeeting.id)
  const canManageMenuMeeting =
    menuMeeting !== undefined && view === 'mine' && !isRecording(menuMeeting.status)
  const rows: ResourceRow[] = useMemo(() => {
    const { meeting: meetingHref } = organizationRoutes(organizationId)
    return (pages ?? []).flatMap((page) =>
      page.meetings.map((meeting) => ({
        id: meeting.id,
        cells: {
          title: {
            label: meeting.title,
            content: (
              <span className='flex min-w-0 items-center gap-2 text-sm text-[var(--text-body)]'>
                {view === 'deleted' ? (
                  <>
                    <OverflowText label={meeting.title} />
                    <RestoreMeeting organizationId={organizationId} meeting={meeting} />
                  </>
                ) : (
                  <>
                    <Link
                      href={meetingHref(meeting.id)}
                      prefetch={false}
                      onClick={(event) => event.stopPropagation()}
                      className='min-w-0 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-secondary)]'
                    >
                      <OverflowText label={meeting.title} focusTarget='nearest-interactive' />
                    </Link>
                    <MeetingStatus status={meeting.status} />
                  </>
                )}
              </span>
            ),
          },
          summary: { label: meeting.gist },
          owner: {
            icon: <Avatar size='xs' name={meeting.owner.name} aria-hidden />,
            label: meeting.owner.name,
          },
          date: { label: formatMeetingDate(meeting.startedAt) },
          length: { label: formatMeetingLength(meeting.startedAt, meeting.endedAt) },
          deleted: { label: meeting.deletedAt && formatMeetingDate(meeting.deletedAt) },
        },
      }))
    )
  }, [pages, organizationId, view])

  return (
    <Resource>
      <Resource.Header
        icon={Mic}
        title='Meetings'
        aside={
          <ChipTabs
            aria-label='Meetings shown'
            value={view}
            options={MEETING_VIEWS}
            onChange={(next) => void setView({ view: next })}
          />
        }
        actions={[action]}
      />
      <Resource.Table
        key={view}
        virtualized
        columns={MEETING_COLUMNS[view]}
        rows={rows}
        onRowClick={
          view === 'deleted'
            ? undefined
            : (meetingId) => router.push(organizationRoutes(organizationId).meeting(meetingId))
        }
        onRowContextMenu={
          view === 'deleted'
            ? undefined
            : (event, meetingId) => {
                if (!meetingsById.has(meetingId)) return
                setMenuMeetingId(meetingId)
                contextMenu.handleContextMenu(event)
              }
        }
        onLoadMore={() => void meetings.fetchNextPage()}
        hasMore={meetings.hasNextPage}
        isLoadingMore={meetings.isFetchingNextPage}
        isFetching={meetings.isFetching}
        loadMoreFailed={meetings.isFetchNextPageError}
        emptyState={
          meetings.isPending ? undefined : meetings.error ? (
            <ResourceLoadError
              message={meetings.error.message}
              onRetry={() => void meetings.refetch()}
            />
          ) : (
            EMPTY_LINE[view]
          )
        }
      />
      {menuMeeting && menuPath && (
        <MeetingContextMenu
          isOpen={contextMenu.isOpen}
          position={contextMenu.position}
          onClose={contextMenu.closeMenu}
          onOpen={() => router.push(menuPath)}
          onCopyLink={() => void copyMeetingLink(organizationId, menuMeeting.id)}
          onShare={
            canManageMenuMeeting
              ? () => {
                  setShared(menuMeeting)
                  setSharing(true)
                }
              : undefined
          }
          onDelete={canManageMenuMeeting ? () => setDeleting(menuMeeting) : undefined}
        />
      )}
      {shared && (
        <ShareMeetingModal
          key={shared.id}
          organizationId={organizationId}
          meeting={shared}
          open={sharing}
          onClose={() => setSharing(false)}
        />
      )}
      {deleting && (
        <DeleteMeetingModal
          organizationId={organizationId}
          meeting={deleting}
          onClose={() => setDeleting(null)}
        />
      )}
      {modal}
    </Resource>
  )
}
