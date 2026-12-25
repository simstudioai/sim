'use client'

import {
  Children,
  type ComponentProps,
  isValidElement,
  type ReactNode,
  useId,
  useMemo,
} from 'react'
import { Checkbox, focusRingOutsetClass } from '@sim/emcn'
import Link from 'next/link'
import { defaultRehypePlugins, Streamdown } from 'streamdown'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { linkedLine } from '@/app/o/[organizationId]/meetings/[meetingId]/line-link'
import '@/app/_styles/prose.css'
import '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/rich-markdown-editor.css'

/** Meeting text is untrusted, so the plugin that turns raw HTML into elements is left out. */
const REHYPE_PLUGINS = [defaultRehypePlugins.sanitize, defaultRehypePlugins.harden]

/** The editor's own document classes, so a summary reads the same in it and out of it. */
const PROSE_CLASS = 'rich-markdown-static rich-markdown-nodes sim-prose sim-prose-document'

const LINK_CLASS = focusRingOutsetClass

/**
 * The page's title is its only other heading, so a summary's are all one level under it: the
 * level the owner's editor gives them, so a member reads the summary at the same size.
 */
const heading = ({ children }: ComponentProps<'h2'>) => <h2>{children}</h2>

interface TaskItemProps {
  checked: boolean
  children: ReactNode
}

/**
 * A checklist item, laid out as the editor lays out its own so the stylesheet treats both alike.
 * The box is emcn's, as a chat reply's checklist draws it; the editor's stylesheet draws its own
 * native box to match.
 */
function TaskItem({ checked, children }: TaskItemProps) {
  const textId = useId()
  return (
    <li>
      <span>
        <Checkbox size='sm' checked={checked} readOnly aria-labelledby={textId} />
      </span>
      <div id={textId}>{children}</div>
    </li>
  )
}

/** A list item that is only a checkbox and its text, with no list inside it to lay out. */
function taskItem(item: ReactNode) {
  if (
    !isValidElement<ComponentProps<'li'>>(item) ||
    !item.props.className?.includes('task-list-item')
  )
    return null
  const [box, ...text] = Children.toArray(item.props.children)
  if (!isValidElement<ComponentProps<'input'>>(box) || box.type !== 'input') return null
  if (text.some((child) => isValidElement(child) && LISTS.has(child.type))) return null
  return { key: item.key, checked: box.props.checked ?? false, text }
}

/**
 * A bulleted list, or a checklist when every item is a plain checklist item. Anything else, such as
 * an item with more than one paragraph, keeps the bullets and shows its checkbox inline.
 */
function BulletList({ children }: ComponentProps<'ul'>) {
  const tasks = Children.toArray(children).filter(isValidElement).map(taskItem)
  if (tasks.length === 0 || tasks.some((task) => task === null)) return <ul>{children}</ul>
  return (
    <ul data-type='taskList'>
      {tasks.map(
        (task) =>
          task && (
            <TaskItem key={task.key} checked={task.checked}>
              {task.text}
            </TaskItem>
          )
      )}
    </ul>
  )
}

function NumberedList({ start, children }: ComponentProps<'ol'>) {
  return <ol start={start}>{children}</ol>
}

/** Lists, which a checklist item may hold but the checklist layout cannot. */
const LISTS = new Set<unknown>([BulletList, NumberedList])

/**
 * Typography comes from the editor's stylesheet. Each element Streamdown would style itself is
 * replaced by a bare one; the rest shape what the stylesheet styles or keep the text from acting.
 */
const COMPONENTS = {
  p: ({ children }: ComponentProps<'p'>) => <p>{children}</p>,
  strong: ({ children }: ComponentProps<'strong'>) => <strong>{children}</strong>,
  blockquote: ({ children }: ComponentProps<'blockquote'>) => <blockquote>{children}</blockquote>,
  hr: () => <hr />,
  pre: ({ children }: ComponentProps<'pre'>) => <pre>{children}</pre>,
  code: ({ children }: ComponentProps<'code'>) => <code>{children}</code>,
  h1: heading,
  h2: heading,
  h3: heading,
  h4: heading,
  h5: heading,
  h6: heading,
  ul: BulletList,
  ol: NumberedList,
  li: ({ children }: ComponentProps<'li'>) => <li>{children}</li>,
  table: ({ children }: ComponentProps<'table'>) => (
    <div className='tableWrapper'>
      <table>{children}</table>
    </div>
  ),
  thead: ({ children }: ComponentProps<'thead'>) => <thead>{children}</thead>,
  tbody: ({ children }: ComponentProps<'tbody'>) => <tbody>{children}</tbody>,
  tr: ({ children }: ComponentProps<'tr'>) => <tr>{children}</tr>,
  th: ({ children }: ComponentProps<'th'>) => <th>{children}</th>,
  td: ({ children }: ComponentProps<'td'>) => <td>{children}</td>,
  /** Showing it would fetch it from wherever the text says as soon as the page opens. */
  img: ({ alt }: ComponentProps<'img'>) => <>{alt}</>,
}

interface SummaryLinkProps {
  href: string | undefined
  meetingPath: string
  children?: ReactNode
}

/** Opens a transcript line in place and a web or email address in a new tab; nothing else is a link. */
function SummaryLink({ href, meetingPath, children }: SummaryLinkProps) {
  const url = href && URL.canParse(href, getBaseUrl()) ? new URL(href, getBaseUrl()) : null
  const line = href ? linkedLine(href, meetingPath) : null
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
    <Streamdown
      mode='static'
      controls={false}
      components={components}
      rehypePlugins={REHYPE_PLUGINS}
      className={PROSE_CLASS}
    >
      {children}
    </Streamdown>
  )
}
