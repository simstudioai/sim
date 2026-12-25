import type { KeyboardEventHandler, ReactNode, Ref, UIEventHandler } from 'react'
import { OverflowText } from '@sim/emcn/overflow-text'
import styles from '@/app/(product)/_components/chat/conversation/conversation.module.css'
import { ChatPanelTrigger } from '@/app/(product)/_components/chat/panel/chat-panel-trigger'

interface ChatFrameProps {
  /** Absent where the page around the chat names it already, which leaves out the title row. */
  title?: string
  /** The page's own header, in place of the title row, as a deployed chat's names its owner. */
  header?: ReactNode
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
 * top left in button type, centered on the sidebar toggles' line, the panel toggle mirrored at the
 * right, then one centered column that the thread and the docked composer share, so messages and
 * the composer keep the same two edges (decision of 2026-12-18). A search uses it with its query as
 * the title and its result rows as the thread.
 */
export function ChatFrame({
  title,
  header,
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
      {header}
      {!header && title !== undefined && (
        <header className={styles.header} data-desktop-drag=''>
          <h1 className={styles.title}>
            <OverflowText text={title}>{title}</OverflowText>
          </h1>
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
        <div className={styles.column}>
          <div className={styles.thread} ref={threadRef}>
            {children}
          </div>
        </div>
      </div>
      <div className={styles.dock}>
        {dockOverlay}
        <div className={styles.column}>
          {prompts && <div className={styles.prompts}>{prompts}</div>}
          {composer}
        </div>
      </div>
    </div>
  )
}
