'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { DataTable } from '@sim/emcn/data-display'
import { EmptyState } from '@sim/emcn/empty-state'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import type { MenuAction } from '@sim/emcn/menu'
import { FailureNotice, StatusText } from '@sim/emcn/status'
import { parseAsStringLiteral, useQueryState } from 'nuqs'
import {
  DirectoryHeading,
  DirectoryPage,
} from '@/app/(product)/_components/resource-directory/resource-directory'
import {
  canDeleteListed,
  useMeetingListActions,
  useMeetingsList,
} from '@/app/(product)/_lib/data/meetings'
import {
  MEETING_STATUS,
  MEETING_VIEWS,
  type MeetingListItem,
  type MeetingView,
  meetingPaths,
  meetingRowValues,
} from '@/app/(product)/_lib/data/meetings-model'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { RecordMeeting } from '@/app/(product)/o/[organizationId]/meetings/_components/record-meeting/record-meeting'

const VIEW = parseAsStringLiteral(MEETING_VIEWS.map(({ id }) => id))
  .withDefault('mine')
  .withOptions({ history: 'push', clearOnDefault: true })

const TITLE = { key: 'title', label: 'Title', kind: 'text', primary: true } as const
const SUMMARY = { key: 'summary', label: 'Summary', kind: 'text', dropOrder: 1 } as const
const STATUS = { key: 'status', label: 'Status', kind: 'status', dropOrder: 4 } as const
const DATE = { key: 'date', label: 'Date', kind: 'text', width: 'compact' } as const
const LENGTH = {
  key: 'length',
  label: 'Length',
  kind: 'text',
  width: 'compact',
  dropOrder: 3,
} as const

const COLUMNS = {
  mine: [TITLE, SUMMARY, STATUS, DATE, LENGTH],
  shared: [
    TITLE,
    SUMMARY,
    { key: 'owner', label: 'Owner', kind: 'text', dropOrder: 2 },
    STATUS,
    DATE,
    LENGTH,
  ],
  deleted: [TITLE, SUMMARY, DATE, { key: 'deleted', label: 'Deleted', kind: 'text' }],
} as const

const EMPTY: Record<MeetingView, string> = {
  mine: 'No meetings yet',
  shared: 'No meetings shared with you yet',
  deleted: 'No deleted meetings',
}

interface MeetingsPageProps {
  organizationId: string
}

/**
 * Meetings: the ones the viewer recorded, the ones people shared with them, and the ones they
 * deleted, newest first. A row opens its meeting; a deleted one is restored from its row. Each row's
 * menu opens the meeting or copies its link, restores a deleted one, and deletes one of the
 * viewer's own once it stopped. Record ends the toolbar as the page's main action.
 */
export function MeetingsPage({ organizationId }: MeetingsPageProps) {
  const scope = useSurfaceScope()
  const [view, setView] = useQueryState('view', VIEW)
  const list = useMeetingsList(organizationId, view)
  const { restoringId, restore, remove } = useMeetingListActions(organizationId)
  const { copy } = useClipboard()
  const [deleting, setDeleting] = useState<MeetingListItem | null>(null)
  const deleted = view === 'deleted'

  const rowActions = (meeting: MeetingListItem): MenuAction[] => {
    if (deleted)
      return [
        {
          id: 'restore',
          label: 'Restore',
          icon: 'I055',
          onSelect: () => restore(meeting.id),
        },
      ]
    const href = meetingPaths(scope, meeting.id).meeting
    const actions: MenuAction[] = [
      { id: 'open', label: 'Open', icon: 'I030', href },
      {
        id: 'copy-link',
        label: 'Copy link',
        icon: 'I006',
        onSelect: () => void copy(`${window.location.origin}${href}`),
      },
    ]
    if (canDeleteListed(view, meeting))
      actions.push({
        id: 'delete',
        label: 'Delete',
        icon: 'trash',
        destructive: true,
        separatorBefore: true,
        onSelect: () => setDeleting(meeting),
      })
    return actions
  }
  return (
    <DirectoryPage>
      <DirectoryHeading
        title='Meetings'
        description='Your meeting notes, and the meetings people share with you'
      />
      {list.refused ? (
        <EmptyState title='Meeting notes are turned off for you' />
      ) : (
        <>
          {list.status === 'error' && (
            <FailureNotice
              message='Meetings could not be loaded.'
              retrying={list.retrying}
              onRetry={list.retry}
            />
          )}
          <DataTable
            title='Meetings'
            titleHidden
            tabs={{
              label: 'Meetings shown',
              items: MEETING_VIEWS,
              current: view,
              onSelect: (id) => void setView(VIEW.parse(id)),
            }}
            toolbarEnd={<RecordMeeting organizationId={organizationId} />}
            columns={COLUMNS[view]}
            rowActions={deleted}
            virtualized
            loadMore={list.loadMore}
            empty={list.status === 'success' ? EMPTY[view] : ''}
            rows={list.meetings.map((meeting) => {
              const status = MEETING_STATUS[meeting.status]
              const restoring = restoringId === meeting.id
              return {
                id: meeting.id,
                values: meetingRowValues(meeting),
                menu: {
                  label: 'Meeting actions',
                  actions: () => rowActions(meeting),
                },
                cells:
                  meeting.status === 'ready'
                    ? undefined
                    : { status: <StatusText label={status.label} intent={status.intent} /> },
                ...(deleted
                  ? {
                      action: (
                        <Button
                          iconLeft='I055'
                          size='sm'
                          aria-label={`Restore ${meeting.title}`}
                          disabled={restoring}
                          onClick={() => restore(meeting.id)}
                        >
                          {restoring ? 'Restoring…' : 'Restore'}
                        </Button>
                      ),
                    }
                  : { href: meetingPaths(scope, meeting.id).meeting, prefetch: false }),
              }
            })}
          />
          <AlertDialog
            target={deleting}
            onClose={() => setDeleting(null)}
            title={(target) => `Delete ${target.title}`}
            description='It moves to Recently deleted, and the people you shared it with lose access'
            confirmLabel='Delete'
            pendingLabel='Deleting…'
            onConfirm={(target) => remove(target.id)}
          />
        </>
      )}
    </DirectoryPage>
  )
}
