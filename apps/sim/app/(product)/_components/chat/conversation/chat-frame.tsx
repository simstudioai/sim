import type { KeyboardEventHandler, ReactNode, Ref, UIEventHandler } from 'react'
import { OverflowText } from '@sim/emcn/overflow-text'
import { PageColumn, PageOverflow } from '@sim/emcn-platform/page-column'
import styles from '@/app/(product)/_components/chat/conversation/conversation.module.css'
import { ChatPanelTrigger } from '@/app/(product)/_components/chat/panel/chat-panel-trigger'

interface ChatFrameProps {
  /** Absent where the page around the chat names it already, which leaves out the title row. */
  title?: string
  /** The thread: a chat's turns, or a search's result rows. */
  children: ReactNode
  /** The composer docked beneath the thread. */
  composer: ReactNode
  /** Laid over the top of the thread, beneath the title, such as the find bar. */
  overlay?: ReactNode
  /** Floats above the composer, such as Jump to latest. */
  dockOverlay?: ReactNode
  /** Quick asks in the dock above the composer, such as a live meeting's Catch me up. */
  prompts?: ReactNode
  containerRef?: Ref<HTMLDivElement>
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>
  readingRef?: Ref<HTMLDivElement>
  onReadingScroll?: UIEventHandler<HTMLDivElement>
  threadRef?: Ref<HTMLDivElement>
}

/**
 * Every chat's frame, Build, Research and Search alike (docs/platform-brief.md L495–501): the title
 * in button type on the page's text edge, centered on the sidebar toggles' line, the panel toggle
 * mirrored at the right, the scrolling thread, and the composer docked on the sidebar's bottom
 * padding line. A search uses it with its query as the title and its result rows as the thread.
 */
export function ChatFrame({
  title,
  children,
  composer,
  overlay,
  dockOverlay,
  prompts,
  containerRef,
  onKeyDown,
  readingRef,
  onReadingScroll,
  threadRef,
}: ChatFrameProps) {
  return (
    <div className={styles.chat} ref={containerRef} onKeyDown={onKeyDown}>
      {title !== undefined && (
        <header className={styles.header} data-desktop-drag=''>
          <PageColumn>
            <h1 className={styles.title}>
              <OverflowText text={title}>{title}</OverflowText>
            </h1>
          </PageColumn>
          <span className={styles.panelToggle}>
            <ChatPanelTrigger />
          </span>
        </header>
      )}
      {overlay}
      <div
        className={styles.reading}
        role='region'
        aria-label='Conversation'
        ref={readingRef}
        onScroll={onReadingScroll}
      >
        <PageColumn>
          <div className={styles.thread} ref={threadRef}>
            {children}
          </div>
        </PageColumn>
      </div>
      <div className={styles.dock}>
        {dockOverlay}
        <PageColumn>
          <PageOverflow>
            {prompts && <div className={styles.prompts}>{prompts}</div>}
            {composer}
          </PageOverflow>
        </PageColumn>
      </div>
    </div>
  )
}
