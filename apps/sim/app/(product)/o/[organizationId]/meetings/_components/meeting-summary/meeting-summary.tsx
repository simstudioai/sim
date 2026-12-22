'use client'

import { type ComponentProps, type ReactNode, useMemo } from 'react'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import { InlineNotice, Spinner } from '@sim/emcn/status'
import Link from 'next/link'
import { defaultRehypePlugins, Streamdown } from 'streamdown'
import { useMeetingActions, useMissingSummaryReason } from '@/app/(product)/_lib/data/meetings'
import { linkedLine, type Meeting, meetingPaths } from '@/app/(product)/_lib/data/meetings-model'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import styles from '@/app/(product)/o/[organizationId]/meetings/_components/meeting-summary/meeting-summary.module.css'

/** Meeting text is untrusted, so the plugin that turns raw HTML into elements is left out. */
const REHYPE_PLUGINS = [defaultRehypePlugins.sanitize, defaultRehypePlugins.harden]

interface ContentProps {
  children?: ReactNode
}

const heading = ({ children }: ContentProps) => <h3 className={styles.heading}>{children}</h3>

/** The page names the meeting, so a summary's headings are all one level below it. */
const COMPONENTS = {
  h1: heading,
  h2: heading,
  h3: heading,
  h4: heading,
  h5: heading,
  h6: heading,
  p: ({ children }: ContentProps) => <p>{children}</p>,
  ul: ({ children }: ContentProps) => <ul>{children}</ul>,
  ol: ({ children, start }: ContentProps & { start?: number }) => <ol start={start}>{children}</ol>,
  li: ({ children }: ContentProps) => <li>{children}</li>,
  strong: ({ children }: ContentProps) => <strong>{children}</strong>,
  blockquote: ({ children }: ContentProps) => <blockquote>{children}</blockquote>,
  hr: () => <hr />,
  code: ({ children }: ContentProps) => <code className={styles.code}>{children}</code>,
  pre: ({ children }: ContentProps) => <pre className={styles.pre}>{children}</pre>,
  table: ({ children }: ContentProps) => <table className={styles.table}>{children}</table>,
  /** Showing it would fetch it from wherever the text says as soon as the page opens. */
  img: ({ alt }: ComponentProps<'img'>) => <>{alt}</>,
}

interface SummaryLinkProps {
  href: string | undefined
  meetingId: string
  children?: ReactNode
}

/** Opens a transcript line in place and a web or email address in a new tab; nothing else links. */
function SummaryLink({ href, meetingId, children }: SummaryLinkProps) {
  const paths = meetingPaths(useSurfaceScope(), meetingId)
  const line = href ? linkedLine(href, paths.meeting) : null
  if (line !== null)
    return (
      <Link href={paths.line(line)} scroll={false} className={styles.link}>
        {children}
      </Link>
    )
  const url = href && URL.canParse(href) ? new URL(href) : null
  if (!url || !['http:', 'https:', 'mailto:'].includes(url.protocol)) return <>{children}</>
  return (
    <a href={url.href} target='_blank' rel='noopener noreferrer' className={styles.link}>
      {children}
    </a>
  )
}

interface SummaryMarkdownProps {
  body: string
  meetingId: string
}

/**
 * A summary as its Markdown reads, with nothing in it able to act. It is its own renderer rather
 * than `ChatMarkdown`: the text comes from what was said in the meeting, so raw HTML is dropped and
 * sanitized, images never load, and links are limited to transcript lines and web or email
 * addresses, none of which a chat answer's renderer does.
 */
function SummaryMarkdown({ body, meetingId }: SummaryMarkdownProps) {
  const components = useMemo(
    () => ({
      ...COMPONENTS,
      a: ({ href, children }: ComponentProps<'a'>) => (
        <SummaryLink href={href} meetingId={meetingId}>
          {children}
        </SummaryLink>
      ),
    }),
    [meetingId]
  )
  return (
    <div className={styles.markdown}>
      <Streamdown
        mode='static'
        controls={false}
        components={components}
        rehypePlugins={REHYPE_PLUGINS}
      >
        {body}
      </Streamdown>
    </div>
  )
}

interface MeetingSummaryProps {
  organizationId: string
  meeting: Meeting
}

function RetrySummary({ organizationId, meeting }: MeetingSummaryProps) {
  const { retrySummary, retryingSummary } = useMeetingActions(organizationId, meeting.id)
  if (!meeting.isOwner) return null
  return (
    <Button iconLeft='I055' size='sm' disabled={retryingSummary} onClick={retrySummary}>
      {retryingSummary ? 'Retrying…' : 'Retry'}
    </Button>
  )
}

/** Why a finished meeting has no summary: nobody spoke, or they said too little to summarize. */
function NoSummary({ organizationId, meeting }: MeetingSummaryProps) {
  const reason = useMissingSummaryReason(organizationId, meeting)
  switch (reason) {
    case null:
      return null
    case 'too_short':
      return <EmptyState title='Too short to summarize' />
    case 'nothing_transcribed':
      return (
        <EmptyState
          title='Nothing was transcribed'
          description='Sim may not have had the microphone, or it was muted or the wrong one'
        />
      )
    case 'none':
      return <EmptyState title='No summary' />
  }
}

/** What stands in for a summary that is not there yet. */
function MissingSummary({ organizationId, meeting }: MeetingSummaryProps) {
  switch (meeting.status) {
    case 'recording':
    case 'paused':
      return (
        <EmptyState
          title={meeting.status === 'recording' ? 'Recording' : 'Recording paused'}
          description='The summary is written when the recording stops'
        />
      )
    case 'processing':
      return <EmptyState graphic={<Spinner />} title='Writing the summary' />
    case 'failed':
      return (
        <EmptyState
          title='The summary couldn’t be written'
          action={<RetrySummary organizationId={organizationId} meeting={meeting} />}
        />
      )
    case 'ready':
      return <NoSummary organizationId={organizationId} meeting={meeting} />
  }
}

/**
 * A meeting's summary: its gist, then the body, whose links to transcript lines open them in the
 * Transcript tab. While a new one is written, or after one failed, the last one stays under a notice.
 */
export function MeetingSummary({ organizationId, meeting }: MeetingSummaryProps) {
  if (!meeting.summary) return <MissingSummary organizationId={organizationId} meeting={meeting} />
  return (
    <article className={styles.summary}>
      {meeting.status === 'processing' && (
        <InlineNotice intent='info' message='Writing a new summary…' />
      )}
      {meeting.status === 'failed' && (
        <InlineNotice
          intent='warning'
          message='The summary couldn’t be updated'
          action={<RetrySummary organizationId={organizationId} meeting={meeting} />}
        />
      )}
      <p className={styles.gist}>{meeting.summary.gist}</p>
      <SummaryMarkdown body={meeting.summary.body} meetingId={meeting.id} />
    </article>
  )
}
