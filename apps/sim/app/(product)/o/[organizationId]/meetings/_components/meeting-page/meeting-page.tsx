'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import { Icon } from '@sim/emcn/icon'
import { Menu } from '@sim/emcn/menu'
import { ScrollArea } from '@sim/emcn/scroll-area'
import { FailureNotice } from '@sim/emcn/status'
import { DestinationTabs } from '@sim/emcn-platform/destination-tabs'
import { PageColumn } from '@sim/emcn-platform/page-column'
import { useRouter } from 'next/navigation'
import { parseAsInteger, parseAsStringLiteral, useQueryStates } from 'nuqs'
import { RenameDialog } from '@/app/(product)/_components/rename-dialog/rename-dialog'
import {
  DirectoryBack,
  DirectorySubject,
} from '@/app/(product)/_components/resource-directory/resource-directory'
import {
  meetingPermissions,
  useCanAskAboutMeetings,
  useMeetingActions,
  useMeetingRecord,
  useOpensOnTranscript,
  useResumeMeeting,
} from '@/app/(product)/_lib/data/meetings'
import {
  describeMeeting,
  type Meeting,
  type MeetingTab,
  meetingPaths,
  resolveMeetingTab,
} from '@/app/(product)/_lib/data/meetings-model'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { MeetingAsk } from '@/app/(product)/o/[organizationId]/meetings/_components/meeting-ask/meeting-ask'
import styles from '@/app/(product)/o/[organizationId]/meetings/_components/meeting-page/meeting-page.module.css'
import { MeetingSummary } from '@/app/(product)/o/[organizationId]/meetings/_components/meeting-summary/meeting-summary'
import { ShareMeeting } from '@/app/(product)/o/[organizationId]/meetings/_components/share-meeting/share-meeting'
import { Transcript } from '@/app/(product)/o/[organizationId]/meetings/_components/transcript/transcript'

const MEETING_QUERY = {
  tab: parseAsStringLiteral(['summary', 'transcript', 'ask'] as const),
  line: parseAsInteger,
}

const TABS: readonly { id: MeetingTab; label: string }[] = [
  { id: 'summary', label: 'Summary' },
  { id: 'transcript', label: 'Transcript' },
  { id: 'ask', label: 'Ask' },
]

interface MeetingDetailsProps {
  organizationId: string
  meeting: Meeting
}

function MeetingDetails({ organizationId, meeting }: MeetingDetailsProps) {
  const router = useRouter()
  const paths = meetingPaths(useSurfaceScope(), meeting.id)
  const [query, setQuery] = useQueryStates(MEETING_QUERY, { history: 'push' })
  const canAsk = useCanAskAboutMeetings()
  const opensOnTranscript = useOpensOnTranscript(organizationId, meeting)
  const tab = resolveMeetingTab(query.tab, query.line, canAsk, opensOnTranscript)
  const defaultTab = opensOnTranscript ? 'transcript' : 'summary'
  const tabHref = (id: MeetingTab) => (id === defaultTab ? paths.meeting : paths.tab(id))
  // Once opened it stays, so reading the transcript loses neither a draft nor an answer.
  const [askOpened, setAskOpened] = useState(tab === 'ask')
  if (tab === 'ask' && !askOpened) setAskOpened(true)

  const actions = useMeetingActions(organizationId, meeting.id)
  const resume = useResumeMeeting(meeting.id)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [sharing, setSharing] = useState(false)
  const may = meetingPermissions(meeting)
  const showLine = (line: number) => void setQuery({ tab: 'transcript', line })

  return (
    <main className={styles.record}>
      <PageColumn>
        <div className={styles.head}>
          <DirectoryBack href={paths.list} />
          <DirectorySubject
            leading={<Icon name='I083' />}
            title={meeting.title}
            detail={describeMeeting(meeting)}
            actions={
              <>
                {may.rename && (
                  <Menu
                    label='Meeting actions'
                    icon='I108'
                    align='end'
                    actions={() => [
                      {
                        id: 'rename',
                        label: 'Rename',
                        icon: 'I036',
                        onSelect: () => setRenaming(true),
                      },
                      ...(may.remove
                        ? [
                            {
                              id: 'delete',
                              label: 'Delete',
                              icon: 'trash' as const,
                              destructive: true,
                              separatorBefore: true,
                              onSelect: () => setDeleting(true),
                            },
                          ]
                        : []),
                    ]}
                  />
                )}
                {resume && (
                  <Button iconLeft='I083' onClick={() => void resume()}>
                    Resume
                  </Button>
                )}
                {may.share && (
                  <Button iconLeft='invite' variant='primary' onClick={() => setSharing(true)}>
                    Share
                  </Button>
                )}
              </>
            }
          />
          <DestinationTabs
            label='Meeting'
            destinations={TABS.filter(({ id }) => id !== 'ask' || canAsk).map(({ id, label }) => ({
              label,
              href: tabHref(id),
            }))}
            currentHref={tabHref(tab)}
          />
        </div>
      </PageColumn>
      <div className={styles.panes} data-split={tab !== 'summary' || undefined}>
        <div className={styles.panel} data-beside={tab !== 'summary' || undefined}>
          <ScrollArea label='Summary'>
            <PageColumn>
              <MeetingSummary organizationId={organizationId} meeting={meeting} />
            </PageColumn>
          </ScrollArea>
        </div>
        {tab === 'transcript' && (
          <div className={styles.panel}>
            <Transcript
              organizationId={organizationId}
              meeting={meeting}
              line={query.line}
              onLineChange={(line) => void setQuery({ line }, { history: 'replace' })}
            />
          </div>
        )}
        {askOpened && (
          <div className={styles.panel} data-hidden={tab !== 'ask' || undefined}>
            <MeetingAsk organizationId={organizationId} meeting={meeting} onLineSelect={showLine} />
          </div>
        )}
      </div>
      <RenameDialog
        target={renaming ? { id: meeting.id, name: meeting.title } : null}
        noun='meeting'
        maxLength={actions.titleMaxLength}
        onClose={() => setRenaming(false)}
        onRename={(_id, title) => actions.rename(title)}
      />
      <AlertDialog
        target={deleting && meeting}
        onClose={() => setDeleting(false)}
        title={(target) => `Delete ${target.title}`}
        description='It moves to Recently deleted, and the people you shared it with lose access'
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={async () => {
          await actions.remove()
          router.push(paths.list)
        }}
      />
      {may.share && (
        <ShareMeeting
          organizationId={organizationId}
          meeting={meeting}
          open={sharing}
          onOpenChange={setSharing}
        />
      )}
    </main>
  )
}

interface MeetingPageProps {
  organizationId: string
  meetingId: string
}

/**
 * A meeting's page: Back to Meetings, the meeting with its owner's actions, then Summary, Transcript
 * and, where chat is on, Ask, the viewer's own chat about it. On a wide pane the transcript and Ask
 * open beside the summary, so a point and the line it cites read together. A link to one of its
 * lines opens the transcript there. Losing access while it is open takes the meeting away.
 */
export function MeetingPage({ organizationId, meetingId }: MeetingPageProps) {
  const scope = useSurfaceScope()
  const record = useMeetingRecord(organizationId, meetingId)
  if (record.meeting)
    return <MeetingDetails organizationId={organizationId} meeting={record.meeting} />
  return (
    <main className={styles.record}>
      <PageColumn>
        <div className={styles.head}>
          <DirectoryBack href={meetingPaths(scope, meetingId).list} />
          {record.refused && (
            <EmptyState
              title={
                record.lostAccess
                  ? 'You no longer have access to this meeting'
                  : 'This meeting is unavailable'
              }
              description='It may have been deleted, or its owner stopped sharing it'
            />
          )}
          {record.error && (
            <FailureNotice
              message='The meeting could not be loaded.'
              retrying={record.retrying}
              onRetry={record.retry}
            />
          )}
        </div>
      </PageColumn>
    </main>
  )
}
