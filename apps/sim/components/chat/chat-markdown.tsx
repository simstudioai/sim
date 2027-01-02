'use client'

import { type ComponentPropsWithoutRef, lazy, memo, Suspense, useRef } from 'react'
import {
  defaultRehypePlugins,
  defaultRemarkPlugins,
  Streamdown,
  useIsCodeFenceIncomplete,
} from 'streamdown'
import 'streamdown/styles.css'
import '@/app/_styles/prose.css'
import {
  Checkbox,
  cn,
  CopyButton,
  focusRingOutsetClass,
  Lightbox,
  overflowFadeSizeClass,
  scrollFadeAttributes,
  scrollFadeXClass,
  textLinkClass,
  Tooltip,
  useScrollEdges,
} from '@sim/emcn'
import { remarkPlainText } from '@/components/chat/remark-plain-text'
import { extractTextContent } from '@/lib/core/utils/react-node-text'

/**
 * Prism's grammars and code theme load with the first code block, so a chat with none (and the
 * public deployed chat's first load) carries neither; until then the block shows its code unstyled.
 */
const HighlightedCode = lazy(() =>
  import('@/components/chat/highlighted-code').then(({ HighlightedCode }) => ({
    default: HighlightedCode,
  }))
)

/** The shared Mermaid renderer, loaded with the first finished ```mermaid block. */
const MermaidDiagram = lazy(() =>
  import('@/components/mermaid/mermaid-diagram').then(({ MermaidDiagram }) => ({
    default: MermaidDiagram,
  }))
)

export const MARKDOWN_REMARK_PLUGINS = [
  ...Object.values(defaultRemarkPlugins),
  remarkPlainText,
] as const satisfies NonNullable<ComponentPropsWithoutRef<typeof Streamdown>['remarkPlugins']>

/**
 * The chat density of the shared prose stylesheet, on Streamdown's own root so the block rhythm
 * reaches each block. `sim-prose-chat` caps running text at a readable measure.
 */
export const CHAT_PROSE_CLASS = 'sim-prose sim-prose-chat'

/** Raw HTML is parsed and then sanitized in every chat: `raw`, `sanitize`, `harden`. */
export const CHAT_REHYPE_PLUGINS = Object.values(defaultRehypePlugins)

/**
 * Placeholder URLs Streamdown's streaming parser substitutes for a link or image
 * whose URL is still arriving. Neither resolves, so a pending link renders as
 * its text and a pending image is withheld until the URL completes.
 */
export const INCOMPLETE_LINK_HREF = 'streamdown:incomplete-link'
const INCOMPLETE_IMAGE_SRC = 'streamdown:incomplete-image'

type TdProps = ComponentPropsWithoutRef<'td'>
type ThProps = ComponentPropsWithoutRef<'th'>

interface MarkdownChildrenProps {
  children?: React.ReactNode
  className?: string
}

/**
 * A horizontal scroll region with the sanctioned edge fade, for a wide table or code block. It
 * becomes a named, focusable region only while it overflows, so a keyboard can scroll it.
 */
function useOverflowFade<T extends HTMLElement>(label: string) {
  const ref = useRef<T>(null)
  const edges = useScrollEdges(ref, { axis: 'x' })
  const isOverflowing = edges.left || edges.right
  return {
    ref,
    className: cn('overflow-x-auto', scrollFadeXClass, overflowFadeSizeClass),
    role: isOverflowing ? 'region' : undefined,
    'aria-label': isOverflowing ? label : undefined,
    tabIndex: isOverflowing ? 0 : undefined,
    ...scrollFadeAttributes(edges),
  }
}

function MarkdownTable({ children }: MarkdownChildrenProps) {
  const fade = useOverflowFade<HTMLDivElement>('Scrollable table')
  return (
    <div {...fade} className={cn('sim-prose-table w-full', fade.className)}>
      <table className='min-w-full'>{children}</table>
    </div>
  )
}

interface MarkdownCodeBlockProps {
  code: string
  language: string
}

/**
 * A fenced code block: its language and a copy button over the lazily highlighted code. A finished
 * ```mermaid block draws as its diagram, keeping the code block while it loads.
 */
function MarkdownCodeBlock({ code, language }: MarkdownCodeBlockProps) {
  const streaming = useIsCodeFenceIncomplete()
  const source = code.trimEnd()
  const codeBlock = <FencedCode source={source} language={language} streaming={streaming} />
  if (language !== 'mermaid' || streaming) return codeBlock
  return (
    <Suspense fallback={codeBlock}>
      <MermaidDiagram definition={source} className='mermaid-diagram-frame' />
    </Suspense>
  )
}

interface FencedCodeProps {
  source: string
  language: string
  streaming: boolean
}

function FencedCode({ source, language, streaming }: FencedCodeProps) {
  const fade = useOverflowFade<HTMLPreElement>('Scrollable code')
  return (
    <div className='sim-prose-code-block'>
      <div data-chat-find-ignore className='flex items-center justify-between py-2 pr-3 pl-4'>
        <span className='text-caption text-[var(--text-muted)]'>{language || 'code'}</span>
        <CopyButton value={source} label='Copy code' />
      </div>
      <div className='code-editor-theme'>
        <pre {...fade}>
          <Suspense fallback={source}>
            <HighlightedCode code={source} language={language} cache={!streaming} />
          </Suspense>
        </pre>
      </div>
    </div>
  )
}

/** The level a reply's `#` renders at: one under the nearest heading its surface renders. */
type ChatHeadingLevel = 2 | 3

/**
 * A reply's headings, shifted so a `#` renders at `topLevel` and never adds a second top-level
 * heading to the page, with deeper levels following it down to `h6`. Each carries its markdown level
 * as `sim-prose-h<n>` for the first two, so it keeps the type it was written at.
 */
export function chatMarkdownHeadings(topLevel: ChatHeadingLevel) {
  const heading = (markdownLevel: number) => {
    const Tag = `h${Math.min(6, topLevel + markdownLevel - 1)}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
    const className = markdownLevel <= 2 ? `sim-prose-h${markdownLevel}` : undefined
    return ({ children }: MarkdownChildrenProps) => <Tag className={className}>{children}</Tag>
  }
  return {
    h1: heading(1),
    h2: heading(2),
    h3: heading(3),
    h4: heading(4),
    h5: heading(5),
    h6: heading(6),
  }
}

/**
 * The chat's markdown elements, every one but headings ({@link chatMarkdownHeadings}, placed by the
 * surface) and links: in-app replies resolve links to sources and workspace resources, while
 * {@link ChatMarkdown} draws them as plain prose links. The shared prose
 * stylesheet types them; each element Streamdown would class itself is replaced by a bare one so
 * none of its own utilities reach the reply.
 */
export const CHAT_MARKDOWN_COMPONENTS = {
  strong: ({ children }: MarkdownChildrenProps) => <strong>{children}</strong>,
  hr: () => <hr />,
  sup: ({ children }: MarkdownChildrenProps) => <sup>{children}</sup>,
  sub: ({ children }: MarkdownChildrenProps) => <sub>{children}</sub>,
  table: MarkdownTable,
  thead: ({ children }: MarkdownChildrenProps) => <thead>{children}</thead>,
  tbody: ({ children }: MarkdownChildrenProps) => <tbody>{children}</tbody>,
  tr: ({ children }: MarkdownChildrenProps) => <tr>{children}</tr>,
  th({ children, style }: ThProps) {
    return (
      <th style={{ textAlign: style?.textAlign }} className='whitespace-nowrap'>
        {children}
      </th>
    )
  },
  td({ children, style }: TdProps) {
    return <td style={{ textAlign: style?.textAlign }}>{children}</td>
  },
  code({ children, className }: MarkdownChildrenProps) {
    const language = className?.match(/language-(\S+)/)?.[1] ?? ''
    const code = extractTextContent(children)
    if (!code) {
      return (
        <pre>
          <code>{children}</code>
        </pre>
      )
    }
    return <MarkdownCodeBlock code={code} language={language} />
  },
  inlineCode: ({ children }: MarkdownChildrenProps) => <code>{children}</code>,
  ul: ({ children, className }: MarkdownChildrenProps) => <ul className={className}>{children}</ul>,
  ol: ({ children }: MarkdownChildrenProps) => <ol>{children}</ol>,
  li: ({ children, className }: MarkdownChildrenProps) => <li className={className}>{children}</li>,
  blockquote: ({ children }: MarkdownChildrenProps) => <blockquote>{children}</blockquote>,
  input({ type, checked }: { type?: string; checked?: boolean }) {
    if (type === 'checkbox') {
      return (
        <Checkbox
          checked={checked || false}
          readOnly
          size='sm'
          className='-ms-6 mr-2 inline-flex align-middle'
        />
      )
    }
    return <input type={type} checked={checked} readOnly />
  },
  img({ src, alt }: ComponentPropsWithoutRef<'img'>) {
    if (typeof src !== 'string' || !src || src === INCOMPLETE_IMAGE_SRC) return null
    return (
      <Lightbox src={src} alt={alt ?? ''}>
        <button
          type='button'
          aria-label={alt ? `Preview ${alt}` : 'Preview image'}
          className={cn('block max-w-full cursor-zoom-in rounded-lg', focusRingOutsetClass)}
        >
          <img
            src={src}
            alt={alt ?? ''}
            loading='lazy'
            className='block size-auto max-h-90 max-w-full rounded-lg border border-[var(--border)] object-contain'
          />
        </button>
      </Lightbox>
    )
  },
}

interface PlainLinkProps {
  children?: React.ReactNode
  href?: string
}

/** A plain prose link that names its address on hover, for replies with no sources to resolve. */
function PlainLink({ children, href }: PlainLinkProps) {
  if (!href || href === INCOMPLETE_LINK_HREF) return <>{children}</>
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <a href={href} className={textLinkClass} target='_blank' rel='noopener noreferrer'>
          {children}
        </a>
      </Tooltip.Trigger>
      <Tooltip.Content className='max-w-sm'>
        <span className='truncate'>{href}</span>
      </Tooltip.Content>
    </Tooltip.Root>
  )
}

/** No row heading sits between a plain chat's reply and its surface, so a `#` is an `h2`. */
const PLAIN_MARKDOWN_COMPONENTS = {
  ...CHAT_MARKDOWN_COMPONENTS,
  ...chatMarkdownHeadings(2),
  a: PlainLink,
}

interface ChatMarkdownProps {
  content: string
  /** Repairs half-written markdown while the reply is still arriving. */
  isStreaming?: boolean
}

/**
 * A reply's markdown in the in-app chat's type, code blocks and tables, for a chat whose replies
 * carry no special tags, sources or workspace resources, such as a deployed chat.
 */
export const ChatMarkdown = memo(function ChatMarkdown({
  content,
  isStreaming = false,
}: ChatMarkdownProps) {
  return (
    <div data-chat-find-content>
      <Streamdown
        className={CHAT_PROSE_CLASS}
        isAnimating={isStreaming}
        components={PLAIN_MARKDOWN_COMPONENTS}
        rehypePlugins={CHAT_REHYPE_PLUGINS}
        remarkPlugins={MARKDOWN_REMARK_PLUGINS}
      >
        {content.trim()}
      </Streamdown>
    </div>
  )
})
