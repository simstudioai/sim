'use client'

import { useMemo } from 'react'
import { Avatar, Chip, ChipLink, ChipSwitch, OverflowText, toast } from '@sim/emcn-legacy'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { EmptyState } from '@/components/empty-state/empty-state'
import type { MeetingListItem } from '@/lib/api/contracts/meetings'
import { isDesktopApp } from '@/lib/desktop'
import { getMeetingRecorder } from '@/lib/desktop/meetings'
import { organizationRoutes } from '@/lib/navigation/paths'
import { MEETING_COLUMNS, MEETING_VIEWS } from '@/app/(site)/o/[organizationId]/meetings/columns'
import { LoadError } from '@/app/(site)/o/[organizationId]/meetings/components/load-error'
import { MeetingsHeader } from '@/app/(site)/o/[organizationId]/meetings/components/meetings-header'
import {
  type MeetingRow,
  MeetingsTable,
} from '@/app/(site)/o/[organizationId]/meetings/components/meetings-table'
import { formatMeetingDate, formatMeetingLength } from '@/app/(site)/o/[organizationId]/meetings/format'
import { MeetingStatus } from '@/app/(site)/o/[organizationId]/meetings/meeting-status'
import { meetingsParsers, meetingsUrlKeys } from '@/app/(site)/o/[organizationId]/meetings/search-params'
import { useRecordMeeting } from '@/app/(site)/o/[organizationId]/meetings/use-record-meeting'
import {
  isRefused,
  type MeetingView,
  useMeetings,
  useRestoreMeeting,
} from '@/hooks/queries/meetings'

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
      {isPending ? 'Restoring...' : 'Restore'}
    </Chip>
  )
}

interface MeetingsEmptyProps {
  view: MeetingView
  /** Why Record is off, when it is. */
  recordBlocked: string | undefined
  onRecord: () => void
}

function MeetingsEmpty({ view, recordBlocked, onRecord }: MeetingsEmptyProps) {
  if (view === 'deleted') return <EmptyState title='No deleted meetings' />
  if (view === 'shared')
    return <EmptyState title='Meetings people share with you will appear here' />
  return getMeetingRecorder() ? (
    <EmptyState
      title='Your meetings will appear here'
      description={recordBlocked}
      action={
        <Chip variant='primary' disabled={recordBlocked !== undefined} onClick={onRecord}>
          Record
        </Chip>
      }
    />
  ) : (
    <EmptyState
      title='Your meetings will appear here'
      description='Record your first meeting in Sim Desktop'
      action={
        isDesktopApp() ? undefined : (
          <ChipLink variant='primary' href='/api/desktop/update/download' prefetch={false}>
            Download Sim Desktop
          </ChipLink>
        )
      }
    />
  )
}

interface MeetingsProps {
  organizationId: string
}

/** The meetings a person recorded, those shared with them, and those they deleted. */
export function Meetings({ organizationId }: MeetingsProps) {
  const router = useRouter()
  const [{ view }, setView] = useQueryStates(meetingsParsers, meetingsUrlKeys)
  const meetings = useMeetings(organizationId, view)
  const { action, modal, start } = useRecordMeeting(organizationId)

  const pages = isRefused(meetings.error) ? undefined : meetings.data?.pages
  const rows: MeetingRow[] = useMemo(() => {
    const { meeting: meetingHref } = organizationRoutes(organizationId)
    return (pages ?? []).flatMap((page) =>
      page.meetings.map((meeting) => ({
        id: meeting.id,
        cells: {
          title: (
              <span className='flex min-w-0 items-center gap-2 text-[var(--text-body)] text-sm'>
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
                      className='min-w-0 rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-[var(--brand-secondary)]'
                    >
                      <OverflowText label={meeting.title} focusTarget='nearest-interactive' />
                    </Link>
                    <MeetingStatus status={meeting.status} />
                  </>
                )}
              </span>
            ),
          summary: meeting.gist && <OverflowText label={meeting.gist} />,
          owner: (
            <>
              <Avatar size='xs' name={meeting.owner.name} aria-hidden />
              <OverflowText label={meeting.owner.name} />
            </>
          ),
          date: formatMeetingDate(meeting.startedAt),
          length: formatMeetingLength(meeting.startedAt, meeting.endedAt),
          deleted: meeting.deletedAt && formatMeetingDate(meeting.deletedAt),
        },
      }))
    )
  }, [pages, organizationId, view])

  return (
    <div className='flex h-dvh flex-col bg-[var(--bg)]'>
      <MeetingsHeader actions={[action]}>
        <h1 className='min-w-0 truncate'>Meetings</h1>
      </MeetingsHeader>
      <div className='flex shrink-0 px-4 py-2'>
        <ChipSwitch
          aria-label='Meetings shown'
          value={view}
          options={MEETING_VIEWS}
          onChange={(next) => void setView({ view: next })}
        />
      </div>
      <MeetingsTable
        key={view}
        columns={MEETING_COLUMNS[view]}
        rows={rows}
        onRowClick={
          view === 'deleted'
            ? undefined
            : (meetingId) => router.push(organizationRoutes(organizationId).meeting(meetingId))
        }
        onLoadMore={() => void meetings.fetchNextPage()}
        hasMore={meetings.hasNextPage}
        isLoadingMore={meetings.isFetchingNextPage}
        loadMoreFailed={meetings.isFetchNextPageError}
        emptyState={
          meetings.isPending ? undefined : meetings.error ? (
            <LoadError message={meetings.error.message} onRetry={() => void meetings.refetch()} />
          ) : (
            <MeetingsEmpty
              view={view}
              recordBlocked={action.disabled ? action.tooltip : undefined}
              onRecord={() => void start()}
            />
          )
        }
      />
      {modal}
    </div>
  )
}
