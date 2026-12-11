'use client'

import { type ComponentProps, type ReactNode, useMemo } from 'react'
import Link from 'next/link'
import { defaultRehypePlugins, Streamdown } from 'streamdown'

/** Meeting text is untrusted, so the plugin that turns raw HTML into elements is left out. */
const REHYPE_PLUGINS = [defaultRehypePlugins.sanitize, defaultRehypePlugins.harden]

/** An image would be fetched from wherever the text says as soon as the page opens. */
const DISALLOWED_ELEMENTS = ['img']

const LINK_CLASS =
  'text-[var(--brand-blue)] no-underline hover:underline focus-visible:outline-2 focus-visible:outline-[var(--brand-secondary)]'

const PROSE_CLASS = [
  'prose prose-base dark:prose-invert max-w-none break-words text-[var(--text-primary)]',
  'prose-headings:mt-6 prose-headings:mb-2 prose-headings:font-medium prose-headings:text-[var(--text-primary)] prose-headings:text-base',
  'prose-p:my-2 prose-p:text-[var(--text-primary)] prose-p:text-base',
  'prose-ul:my-2 prose-ol:my-2 prose-li:my-1 prose-li:text-[var(--text-primary)] prose-li:text-base',
  'prose-strong:font-medium prose-strong:text-[var(--text-primary)]',
  'prose-hr:my-6 prose-hr:border-[var(--border)]',
].join(' ')

/** The transcript line a link names, if it is a link to this meeting. */
function linkedLine(url: URL, meetingPath: string): number | null {
  if (url.pathname !== meetingPath) return null
  const line = url.searchParams.get('line')
  return line !== null && /^\d{1,7}$/.test(line) ? Number(line) : null
}

interface SummaryLinkProps {
  href: string | undefined
  meetingPath: string
  children?: ReactNode
}

/** Opens a transcript line in place and a web or email address in a new tab; nothing else is a link. */
function SummaryLink({ href, meetingPath, children }: SummaryLinkProps) {
  const url =
    href && URL.canParse(href, window.location.origin)
      ? new URL(href, window.location.origin)
      : null
  const line = url && linkedLine(url, meetingPath)
  if (line !== null)
    return (
      <Link href={`${meetingPath}?line=${line}`} scroll={false} className={LINK_CLASS}>
        {children}
      </Link>
    )
  if (!url || !['http:', 'https:', 'mailto:'].includes(url.protocol)) return <>{children}</>
  return (
    <a href={url.href} target='_blank' rel='noopener noreferrer' className={LINK_CLASS}>
      {children}
    </a>
  )
}

interface SummaryMarkdownProps {
  children: string
  /** The meeting's own page, where a link to one of its transcript lines points. */
  meetingPath: string
}

/** A summary as its Markdown reads, without anything in it being able to act. */
export function SummaryMarkdown({ children, meetingPath }: SummaryMarkdownProps) {
  const components = useMemo(
    () => ({
      a: ({ href, children: label }: ComponentProps<'a'>) => (
        <SummaryLink href={href} meetingPath={meetingPath}>
          {label}
        </SummaryLink>
      ),
    }),
    [meetingPath]
  )
  return (
    <div className={PROSE_CLASS}>
      <Streamdown
        mode='static'
        controls={false}
        components={components}
        rehypePlugins={REHYPE_PLUGINS}
        disallowedElements={DISALLOWED_ELEMENTS}
      >
        {children}
      </Streamdown>
    </div>
  )
}
