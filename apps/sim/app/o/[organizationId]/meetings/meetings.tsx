'use client'

import { type MouseEvent, useCallback, useMemo, useState } from 'react'
import { Avatar, Chip, ChipTabs, cn, focusRingOutsetClass, OverflowText } from '@sim/emcn'
import { Undo } from '@sim/emcn/icons'
import { formatDay } from '@sim/utils/formatting'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { QueryLoadError, ResourceNoResults } from '@/components/resource-states'
import { toastError } from '@/lib/api/client/error-toast'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { MeetingListItem } from '@/lib/api/contracts/meetings'
import { MEETING_SEARCH_MAX_LENGTH } from '@/lib/meetings/constants'
import { organizationRoutes } from '@/lib/navigation/paths'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  MEETING_COLUMNS,
  MEETING_VIEWS,
  MEETINGS_SEARCH_PLACEHOLDER,
} from '@/app/o/[organizationId]/meetings/columns'
import { copyMeetingLink } from '@/app/o/[organizationId]/meetings/copy-meeting-link'
import { DeleteMeetingModal } from '@/app/o/[organizationId]/meetings/delete-meeting-modal'
import { formatMeetingLength } from '@/app/o/[organizationId]/meetings/format'
import { MeetingContextMenu } from '@/app/o/[organizationId]/meetings/meeting-context-menu'
import { MeetingStatus } from '@/app/o/[organizationId]/meetings/meeting-status'
import {
  meetingsParsers,
  meetingsUrlKeys,
  serializeMeetingsView,
} from '@/app/o/[organizationId]/meetings/search-params'
import { ShareMeetingModal } from '@/app/o/[organizationId]/meetings/share-meeting-modal'
import { useRecordMeeting } from '@/app/o/[organizationId]/meetings/use-record-meeting'
import {
  Resource,
  type ResourceRow,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  isRecording,
  type MeetingView,
  useMeetings,
  useRenameMeeting,
  useRestoreMeeting,
} from '@/hooks/queries/meetings'
import { useContextMenu } from '@/hooks/use-context-menu'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useInlineRename } from '@/hooks/use-inline-rename'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

interface RestoreMeetingProps {
  organizationId: string
  meeting: MeetingListItem
}

function RestoreMeeting({ organizationId, meeting }: RestoreMeetingProps) {
  const { mutate: restore, isPending } = useRestoreMeeting(organizationId)
  return (
    <Chip
      variant='border-shadow'
      leftIcon={Undo}
      mobileCompact
      className='shrink-0'
      disabled={isPending}
      aria-label={`Restore ${meeting.title}`}
      onClick={() =>
        restore(meeting.id, {
          onError: (error) => toastError("Couldn't restore meeting", error),
        })
      }
    >
      {isPending ? 'Restoring…' : 'Restore'}
    </Chip>
  )
}

const EMPTY_LINE: Record<MeetingView, string> = {
  mine: 'No meetings yet',
  shared: 'No meetings shared with you yet',
  deleted: 'No deleted meetings',
}

interface MeetingsProps {
  organizationId: string
}

/** The meetings a person recorded, those shared with them, and those they deleted. */
export function Meetings({ organizationId }: MeetingsProps) {
  const router = useRouter()
  const [{ view, search }, setView] = useQueryStates(meetingsParsers, meetingsUrlKeys)
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setView({ search: value }, { ...options, history: 'replace' })
  )
  const query = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const meetings = useMeetings(organizationId, view, query)
  const { action, modal } = useRecordMeeting(organizationId)

  const contextMenu = useContextMenu()
  const [menuMeetingId, setMenuMeetingId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<MeetingListItem | null>(null)
  /** The meeting last shared here, kept mounted so an email that failed is offered again. */
  const [shared, setShared] = useState<MeetingListItem | null>(null)
  const [sharing, setSharing] = useState(false)
  const rename = useRenameMeeting(organizationId)
  const listRename = useInlineRename({
    onSave: (meetingId, title) =>
      rename.mutateAsync(
        { meetingId, title },
        {
          onError: (error) => toastError("Couldn't rename meeting", error),
        }
      ),
  })

  const loadBlocked = isBlockingQueryError(meetings)
  const pages = loadBlocked ? undefined : meetings.data?.pages
  const meetingsById = useMemo(
    () => new Map((pages ?? []).flatMap((page) => page.meetings).map((m) => [m.id, m])),
    [pages]
  )
  const menuMeeting = menuMeetingId ? meetingsById.get(menuMeetingId) : undefined
  // A meeting can leave the list while its menu is open; forgetting it keeps the menu from
  // reappearing at the old position.
  if (menuMeetingId && !menuMeeting) setMenuMeetingId(null)
  const menuPath =
    menuMeeting &&
    serializeMeetingsView(organizationRoutes(organizationId).meeting(menuMeeting.id), {
      view,
      search: query,
    })
  /** Rename works mid-recording, as on the meeting's page; Share and Delete wait until it stops. */
  const canManageMenuMeeting =
    menuMeeting !== undefined && view === 'mine' && !isRecording(menuMeeting.status)
  const baseRows: ResourceRow[] = useMemo(() => {
    const { meeting: meetingPath } = organizationRoutes(organizationId)
    return (pages ?? []).flatMap((page) =>
      page.meetings.map((meeting) => ({
        id: meeting.id,
        cells: {
          title: {
            label: meeting.title,
            content:
              view === 'deleted' ? undefined : (
                <Link
                  href={serializeMeetingsView(meetingPath(meeting.id), { view, search: query })}
                  prefetch={false}
                  onClick={(event) => event.stopPropagation()}
                  className={cn(
                    'min-w-0 rounded-md text-[var(--text-primary)]',
                    focusRingOutsetClass
                  )}
                >
                  <OverflowText label={meeting.title} focusTarget='nearest-interactive' />
                </Link>
              ),
          },
          // A ready meeting has nothing to wait for, so its cell stays blank rather than a dash.
          status:
            meeting.status === 'ready'
              ? { content: <span className='sr-only'>Ready</span> }
              : {
                  content: (
                    <span className='text-control'>
                      <MeetingStatus status={meeting.status} />
                    </span>
                  ),
                },
          summary: { label: meeting.gist },
          owner: {
            icon: <Avatar size='xs' name={meeting.owner.name} aria-hidden />,
            label: meeting.owner.name,
          },
          date: { label: formatDay(meeting.startedAt) },
          length: { label: formatMeetingLength(meeting.startedAt, meeting.endedAt) },
          deleted: { label: meeting.deletedAt && formatDay(meeting.deletedAt) },
          restore: {
            content: <RestoreMeeting organizationId={organizationId} meeting={meeting} />,
          },
        },
      }))
    )
  }, [pages, organizationId, view, query])
  /** Layered on {@link baseRows}, so a keystroke in the rename field rebuilds one cell. */
  const rows: ResourceRow[] = useMemo(() => {
    if (!listRename.editingId) return baseRows
    return baseRows.map((row) =>
      row.id === listRename.editingId
        ? {
            ...row,
            cells: {
              ...row.cells,
              title: {
                ...row.cells.title,
                editing: {
                  value: listRename.editValue,
                  onChange: listRename.setEditValue,
                  onSubmit: listRename.submitRename,
                  onCancel: listRename.cancelRename,
                  disabled: listRename.isSaving,
                },
              },
            },
          }
        : row
    )
  }, [
    baseRows,
    listRename.editingId,
    listRename.editValue,
    listRename.isSaving,
    listRename.setEditValue,
    listRename.submitRename,
    listRename.cancelRename,
  ])

  const { fetchNextPage } = meetings
  const { handleContextMenu } = contextMenu
  // Rows are memoized, so stable handlers keep a keystroke from re-rendering every row.
  const openRow = useCallback(
    (meetingId: string) =>
      router.push(
        serializeMeetingsView(organizationRoutes(organizationId).meeting(meetingId), {
          view,
          search: query,
        })
      ),
    [router, organizationId, view, query]
  )
  const openRowMenu = useCallback(
    (event: MouseEvent, meetingId: string) => {
      if (!meetingsById.has(meetingId)) return
      setMenuMeetingId(meetingId)
      handleContextMenu(event)
    },
    [meetingsById, handleContextMenu]
  )
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage])

  return (
    <Resource>
      <Resource.Header
        title='Meetings'
        tabs={
          <ChipTabs
            aria-label='Meetings shown'
            value={view}
            options={MEETING_VIEWS}
            onChange={(next) => void setView({ view: next })}
          />
        }
      />
      <Resource.Options
        search={{
          value: search,
          maxLength: MEETING_SEARCH_MAX_LENGTH,
          onChange: setSearch,
          onClearAll: () => setSearch(''),
          placeholder: MEETINGS_SEARCH_PLACEHOLDER,
        }}
        actions={[action]}
      />
      {meetings.error && (loadBlocked || !meetings.isFetchNextPageError) && (
        <QueryLoadError query={meetings} fallback="Couldn't load meetings" />
      )}
      <Resource.Table
        key={view}
        virtualized
        columns={MEETING_COLUMNS[view]}
        rows={rows}
        onRowClick={view === 'deleted' ? undefined : openRow}
        onRowContextMenu={view === 'deleted' ? undefined : openRowMenu}
        onLoadMore={loadMore}
        hasMore={meetings.hasNextPage}
        isLoadingMore={meetings.isFetchingNextPage}
        isFetching={meetings.isFetching}
        loadMoreFailed={meetings.isFetchNextPageError}
        emptyState={
          meetings.isPending || meetings.error ? undefined : query ? (
            <ResourceNoResults
              noun='meetings'
              search={query}
              filterCount={0}
              onClear={() => setSearch('')}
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
          onOpenInNewTab={() => window.open(menuPath, '_blank', 'noopener,noreferrer')}
          onCopyLink={() => void copyMeetingLink(organizationId, menuMeeting.id)}
          onShare={
            canManageMenuMeeting
              ? () => {
                  setShared(menuMeeting)
                  setSharing(true)
                }
              : undefined
          }
          onRename={
            view === 'mine'
              ? () => listRename.startRename(menuMeeting.id, menuMeeting.title)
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
