'use client'

import { type ComponentProps, type ReactNode, useMemo } from 'react'
import Link from 'next/link'
import { defaultRehypePlugins, Streamdown } from 'streamdown'

/** Meeting text is untrusted, so the plugin that turns raw HTML into elements is left out. */
const REHYPE_PLUGINS = [defaultRehypePlugins.sanitize, defaultRehypePlugins.harden]

const LINK_CLASS =
  'text-[var(--brand-blue)] hover:underline focus-visible:outline-2 focus-visible:outline-[var(--brand-secondary)]'

const heading = ({ children }: ComponentProps<'h3'>) => (
  <h3 className='mt-6 mb-2 font-medium text-[var(--text-primary)] text-base'>{children}</h3>
)

/** The page's title is its only other heading, so a summary's are all one level. */
const COMPONENTS = {
  h1: heading,
  h2: heading,
  h3: heading,
  h4: heading,
  h5: heading,
  h6: heading,
  p: ({ children }: ComponentProps<'p'>) => <p className='my-2'>{children}</p>,
  ul: ({ children }: ComponentProps<'ul'>) => (
    <ul className='my-2 list-disc space-y-1.5 pl-5 marker:text-[var(--text-icon)] [&_ol]:my-1.5 [&_ul]:my-1.5'>
      {children}
    </ul>
  ),
  ol: ({ children, start }: ComponentProps<'ol'>) => (
    <ol
      start={start}
      className='my-2 list-decimal space-y-1.5 pl-5 marker:text-[var(--text-icon)] [&_ol]:my-1.5 [&_ul]:my-1.5'
    >
      {children}
    </ol>
  ),
  li: ({ children }: ComponentProps<'li'>) => <li>{children}</li>,
  strong: ({ children }: ComponentProps<'strong'>) => (
    <strong className='font-medium'>{children}</strong>
  ),
  blockquote: ({ children }: ComponentProps<'blockquote'>) => (
    <blockquote className='my-2 border-[var(--border)] border-l-2 pl-4'>{children}</blockquote>
  ),
  hr: () => <hr className='my-6 border-[var(--border)]' />,
  pre: ({ children }: ComponentProps<'pre'>) => (
    <pre className='my-2 overflow-x-auto rounded-lg bg-[var(--surface-5)] p-3'>{children}</pre>
  ),
  code: ({ children }: ComponentProps<'code'>) => (
    <code className='rounded bg-[var(--surface-5)] px-1 font-mono text-small'>{children}</code>
  ),
  table: ({ children }: ComponentProps<'table'>) => (
    <div className='my-2 overflow-x-auto'>
      <table className='w-full text-sm'>{children}</table>
    </div>
  ),
  th: ({ children }: ComponentProps<'th'>) => (
    <th className='border-[var(--border)] border-b px-3 py-2 text-left font-medium'>{children}</th>
  ),
  td: ({ children }: ComponentProps<'td'>) => (
    <td className='border-[var(--border)] border-b px-3 py-2'>{children}</td>
  ),
  /** Showing it would fetch it from wherever the text says as soon as the page opens. */
  img: ({ alt }: ComponentProps<'img'>) => <>{alt}</>,
}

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
      ...COMPONENTS,
      a: ({ href, children: label }: ComponentProps<'a'>) => (
        <SummaryLink href={href} meetingPath={meetingPath}>
          {label}
        </SummaryLink>
      ),
    }),
    [meetingPath]
  )
  return (
    <div className='mt-5 break-words text-[var(--text-primary)] text-base leading-relaxed'>
      <Streamdown
        mode='static'
        controls={false}
        components={components}
        rehypePlugins={REHYPE_PLUGINS}
      >
        {children}
      </Streamdown>
    </div>
  )
}
