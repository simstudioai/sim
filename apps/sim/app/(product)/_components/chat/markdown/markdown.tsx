'use client'

import { createContext, memo, type ReactNode, useContext } from 'react'
import { CopyButton } from '@sim/emcn/button/copy-button'
import { Icon } from '@sim/emcn/icon'
import { ScrollArea } from '@sim/emcn/scroll-area'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { Streamdown } from 'streamdown'
import styles from '@/app/(product)/_components/chat/markdown/markdown.module.css'
import { extractTextContent } from '@/app/(product)/_lib/data/node-text'
import { useSourceLinkClick } from '@/app/(product)/_lib/data/source-links'

interface ContentProps {
  children?: ReactNode
}

/** Set inside a fenced block, so the `code` within it reads as the block's text, not inline code. */
const InCodeBlock = createContext(false)

function Code({ children }: ContentProps) {
  const block = useContext(InCodeBlock)
  return block ? <code>{children}</code> : <code className={styles.inlineCode}>{children}</code>
}

/**
 * A fenced block: its surface reaches past the text edge so its code starts on it, as a tool
 * payload's does; long lines scroll, and the whole block copies from its top-right corner.
 */
function CodeBlock({ children }: ContentProps) {
  const scroller = useScrollEdges<HTMLPreElement>('horizontal')
  return (
    <PageOverflow>
      <div className={styles.codeBlock}>
        <pre ref={scroller}>
          <InCodeBlock.Provider value>{children}</InCodeBlock.Provider>
        </pre>
        <span className={styles.copy}>
          <CopyButton label='Copy code' text={extractTextContent(children)} />
        </span>
      </div>
    </PageOverflow>
  )
}

/** A link the response returns: the link glyph, then its text in the accent ink (L523). */
function Link({ children, href }: ContentProps & { href?: string }) {
  const onClick = useSourceLinkClick({ url: href, title: extractTextContent(children) })
  return (
    <a
      className={styles.link}
      href={href}
      target='_blank'
      rel='noopener noreferrer'
      onClick={onClick}
    >
      <Icon name='link' />
      {children}
    </a>
  )
}

/** Set as the data table sets its rows (L459–469): muted headers, one line per cell, no rules. */
function Table({ children }: ContentProps) {
  return (
    <PageOverflow>
      <ScrollArea label='Table' axis='horizontal'>
        <table className={styles.table}>{children}</table>
      </ScrollArea>
    </PageOverflow>
  )
}

/**
 * Every block as plain semantic markup, styled only by this module: Streamdown's defaults carry
 * utility classes the Platform never loads. Headings step down one level, since the chat's title
 * is the page's own heading.
 */
const COMPONENTS = {
  p: ({ children }: ContentProps) => <p>{children}</p>,
  strong: ({ children }: ContentProps) => <strong>{children}</strong>,
  ul: ({ children }: ContentProps) => <ul>{children}</ul>,
  ol: ({ children, start }: ContentProps & { start?: number }) => <ol start={start}>{children}</ol>,
  li: ({ children }: ContentProps) => <li>{children}</li>,
  blockquote: ({ children }: ContentProps) => <blockquote>{children}</blockquote>,
  hr: () => <hr />,
  img: ({ src, alt }: { src?: string | Blob; alt?: string }) =>
    typeof src === 'string' ? <img src={src} alt={alt ?? ''} loading='lazy' /> : null,
  h1: ({ children }: ContentProps) => <h2 className={styles.title}>{children}</h2>,
  h2: ({ children }: ContentProps) => <h3 className={styles.title}>{children}</h3>,
  h3: ({ children }: ContentProps) => <h4 className={styles.heading}>{children}</h4>,
  h4: ({ children }: ContentProps) => <h5 className={styles.heading}>{children}</h5>,
  h5: ({ children }: ContentProps) => <h6 className={styles.heading}>{children}</h6>,
  h6: ({ children }: ContentProps) => <h6 className={styles.heading}>{children}</h6>,
  a: Link,
  code: Code,
  pre: CodeBlock,
  table: Table,
}

/**
 * Chat's one Markdown renderer (L521): every block Streamdown parses, set in the token registry
 * with `--gap-icon` between blocks. It renders while the text streams in.
 */
export const ChatMarkdown = memo(function ChatMarkdown({ text }: { text: string }) {
  return (
    <div className={styles.markdown}>
      <Streamdown components={COMPONENTS}>{text}</Streamdown>
    </div>
  )
})
