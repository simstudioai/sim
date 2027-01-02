'use client'

import {
  createContext,
  type CSSProperties,
  type ReactNode,
  type Ref,
  use,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { Button, cn, PanelResizer, stepPanelSize, TabStripAction } from '@sim/emcn'
import { Expand, PanelLeft, Shrink } from '@sim/emcn/icons'
import { RESOURCE_HEADER_CLASSES } from '@/components/home/resource-header'
import { countLabel } from '@/lib/core/utils/count-label'
import { RESOURCE_TAB_ICON_CLASS } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-tabs/resource-tab-controls'
import { useChatResourcePanelStore } from '@/stores/chat-resource-panel/store'

/** Narrowest either side of the split may get: a readable conversation beside a usable resource. */
export const CHAT_PANEL_SIDE_MIN_WIDTH = 380

/** The panel region's id, so the controls that open and resize it can name it. */
const ChatPanelIdContext = createContext<string | undefined>(undefined)

interface ChatPanelLayoutProps {
  /** The whole chat area, conversation and panel together. */
  ref?: Ref<HTMLDivElement>
  children: ReactNode
  header?: ReactNode
  /** Controls at the end of the conversation's top bar, clear of the panel's opener when it shows. */
  headerEnd?: ReactNode
  panel: ReactNode
  collapsed: boolean
  /** The panel takes the whole chat area and the conversation steps aside. */
  fullscreen: boolean
  /**
   * The panel covers the chat only because there is no room beside it (a phone, a narrow window),
   * so the chat's header steps aside with the conversation. Expanded by choice, the panel keeps the
   * chat's name and menu at the start of its tab row.
   */
  covered?: boolean
  /** The panel holds nothing; on a phone, where the navigation toggle already sits above, its opener hides. */
  empty?: boolean
  activityCount?: number
  /** Absent where the panel could hold nothing, so it offers no opener. */
  onOpen?: () => void
  openerRef?: Ref<HTMLButtonElement>
}

/**
 * The chat beside its resource panel. The open panel sits beside the conversation at the width the
 * person dragged it to, or takes the whole chat area when expanded. While the panel is closed its
 * opener sits in the header's end corner, marked when the agent has touched a resource since.
 */
export function ChatPanelLayout({
  ref,
  children,
  header,
  headerEnd,
  panel,
  collapsed,
  fullscreen,
  covered = false,
  empty = false,
  activityCount = 0,
  onOpen,
  openerRef,
}: ChatPanelLayoutProps) {
  const panelId = useId()
  const expanded = !collapsed && fullscreen
  const titleOverPanel = expanded && !covered && Boolean(header)
  const openerShown = collapsed && Boolean(onOpen)
  const [titleWidth, setTitleWidth] = useState<number | null>(null)
  /** The expanded panel's tabs start after the chat's name, however long it is. */
  const measureTitle = useCallback((title: HTMLDivElement | null) => {
    if (!title) return
    const observer = new ResizeObserver(() => setTitleWidth(title.getBoundingClientRect().width))
    observer.observe(title)
    return () => {
      observer.disconnect()
      setTitleWidth(null)
    }
  }, [])
  const openLabel = `Open panel${
    activityCount > 0 ? `, ${countLabel(activityCount, 'resource')} updated` : ''
  }`
  return (
    <div
      ref={ref}
      data-chat-area=''
      style={
        titleWidth === null
          ? undefined
          : ({ '--chat-panel-title-width': `${titleWidth}px` } as CSSProperties)
      }
      className={cn(
        'relative flex h-full min-h-0 min-w-0 bg-[var(--bg)]',
        RESOURCE_HEADER_CLASSES.layout
      )}
    >
      <div
        className={cn(
          'relative flex min-h-0 min-w-0 flex-1 flex-col',
          titleOverPanel && 'absolute top-0 left-0 z-20 max-w-[min(20rem,40%)]',
          expanded && !titleOverPanel && 'hidden'
        )}
      >
        {header && (
          <div
            ref={titleOverPanel ? measureTitle : undefined}
            className={cn(RESOURCE_HEADER_CLASSES.content, titleOverPanel && 'pr-0')}
          >
            {header}
          </div>
        )}
        {headerEnd && !expanded && (
          <div
            className={cn(
              'z-10',
              RESOURCE_HEADER_CLASSES.overlay,
              openerShown
                ? cn(
                    RESOURCE_HEADER_CLASSES.adjacentEndPosition,
                    empty && 'max-md:right-[var(--resource-header-end-inset)]'
                  )
                : RESOURCE_HEADER_CLASSES.endPosition
            )}
          >
            {headerEnd}
          </div>
        )}
        <div className={cn('contents', expanded && 'hidden')}>{children}</div>
      </div>
      <ChatPanelIdContext value={panelId}>{panel}</ChatPanelIdContext>
      {openerShown && (
        <div
          className={cn(
            'z-30 max-md:w-[var(--resource-header-toggle-hit-size)] max-md:justify-center',
            RESOURCE_HEADER_CLASSES.overlay,
            RESOURCE_HEADER_CLASSES.endPosition,
            empty && 'max-md:hidden'
          )}
        >
          <Button
            ref={openerRef}
            variant='quiet'
            size='icon'
            type='button'
            onClick={onOpen}
            aria-label={openLabel}
            aria-expanded={false}
            aria-controls={panelId}
            className="relative after:absolute after:top-1/2 after:left-1/2 after:size-[var(--resource-header-toggle-hit-size)] after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']"
          >
            <span className='relative'>
              <PanelLeft className='size-4 -scale-x-100 text-[var(--text-icon)]' />
              {activityCount > 0 && (
                <span
                  aria-hidden='true'
                  className='absolute -top-0.5 -right-0.5 size-2 rounded-full bg-[var(--brand-blue)]'
                />
              )}
            </span>
          </Button>
        </div>
      )}
    </div>
  )
}

interface ChatPanelControlsProps {
  fullscreen: boolean
  /**
   * Absent on a phone or where the chat area has no room for a split, so the panel stays whole and
   * covers the chat: close then reads as the way back to it.
   */
  onToggleFullscreen?: () => void
  onClose: () => void
}

/**
 * The open panel's own commands at the end of its tab row: expand to the whole chat area (or back
 * beside the chat) and close, which reads "Back to chat" where the panel covers the chat. Close
 * keeps the opener's glyph and corner on every width, so the panel opens and closes in one place.
 */
export function ChatPanelControls({
  fullscreen,
  onToggleFullscreen,
  onClose,
}: ChatPanelControlsProps) {
  return (
    <>
      {onToggleFullscreen && (
        <TabStripAction
          aria-label={fullscreen ? 'Restore split panel' : 'Expand panel'}
          onClick={onToggleFullscreen}
        >
          {fullscreen ? (
            <Shrink className={RESOURCE_TAB_ICON_CLASS} />
          ) : (
            <Expand className={RESOURCE_TAB_ICON_CLASS} />
          )}
        </TabStripAction>
      )}
      <TabStripAction
        aria-label={onToggleFullscreen ? 'Close panel' : 'Back to chat'}
        onClick={onClose}
      >
        <PanelLeft className={cn(RESOURCE_TAB_ICON_CLASS, '-scale-x-100')} />
      </TabStripAction>
    </>
  )
}

interface ChatPanelResizerProps {
  panelId: string | undefined
}

/**
 * The split's handle on the panel's start edge. It stores the panel's share of the chat area, so
 * the split keeps its proportions as the window changes, and holds both sides to their minimum.
 */
function ChatPanelResizer({ panelId }: ChatPanelResizerProps) {
  const share = useChatResourcePanelStore((state) => state.share)
  const setShare = useChatResourcePanelStore((state) => state.setShare)
  const areaRef = useRef<HTMLElement | null>(null)
  const [areaWidth, setAreaWidth] = useState(0)
  const measureArea = useCallback((handle: HTMLDivElement | null) => {
    const area = handle?.closest<HTMLElement>('[data-chat-area]')
    if (!area) return
    areaRef.current = area
    const observer = new ResizeObserver(() => setAreaWidth(area.getBoundingClientRect().width))
    observer.observe(area)
    return () => observer.disconnect()
  }, [])
  const max = Math.max(CHAT_PANEL_SIDE_MIN_WIDTH, areaWidth - CHAT_PANEL_SIDE_MIN_WIDTH)
  const width = Math.min(max, Math.max(CHAT_PANEL_SIDE_MIN_WIDTH, share * areaWidth))
  const resizeTo = (nextWidth: number, chatAreaWidth: number) => {
    if (chatAreaWidth > 0) setShare(nextWidth / chatAreaWidth)
  }
  return (
    <PanelResizer
      ref={measureArea}
      aria-label='Resize panel'
      aria-controls={panelId}
      value={areaWidth > 0 ? width : undefined}
      aria-valuemin={CHAT_PANEL_SIDE_MIN_WIDTH}
      aria-valuemax={Math.round(max)}
      onStep={(key) =>
        resizeTo(
          stepPanelSize(key, width, { min: CHAT_PANEL_SIDE_MIN_WIDTH, max, grows: 'left' }),
          areaWidth
        )
      }
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        const area = areaRef.current
        if (!area || !event.currentTarget.hasPointerCapture(event.pointerId)) return
        const { right, width: chatAreaWidth } = area.getBoundingClientRect()
        resizeTo(
          Math.min(
            chatAreaWidth - CHAT_PANEL_SIDE_MIN_WIDTH,
            Math.max(CHAT_PANEL_SIDE_MIN_WIDTH, right - event.clientX)
          ),
          chatAreaWidth
        )
      }}
      className='absolute inset-y-0 left-0 z-20 w-1.5'
    />
  )
}

interface ChatPanelContentProps {
  children: ReactNode
  collapsed: boolean
  fullscreen: boolean
  onInteraction?: () => void
}

/**
 * The panel's own box: beside the conversation at its resized width, or all of the chat area when
 * fullscreen. `data-expanded` and `data-share` tell the browser session which share of the chat area
 * the panel follows as the window resizes.
 * Fullscreen, the panel's tabs start where the chat header's contents did, clear of the navigation
 * toggle that overlays that corner on narrower screens and of the chat's name when it stays there.
 */
export function ChatPanelContent({
  children,
  collapsed,
  fullscreen,
  onInteraction,
}: ChatPanelContentProps) {
  const panelId = use(ChatPanelIdContext)
  const share = useChatResourcePanelStore((state) => state.share)
  useLayoutEffect(() => {
    void useChatResourcePanelStore.persist.rehydrate()
  }, [])
  const split = !collapsed && !fullscreen
  return (
    <div
      id={panelId}
      role='region'
      aria-label='Resources'
      data-mothership-panel=''
      data-expanded={(!collapsed && fullscreen) || undefined}
      data-share={split ? share : undefined}
      onPointerDownCapture={onInteraction}
      onKeyDownCapture={onInteraction}
      inert={collapsed}
      aria-hidden={collapsed || undefined}
      style={
        split
          ? {
              width: `clamp(${CHAT_PANEL_SIDE_MIN_WIDTH}px, ${share * 100}%, calc(100% - ${CHAT_PANEL_SIDE_MIN_WIDTH}px))`,
            }
          : undefined
      }
      className={cn(
        'relative z-10 flex h-full flex-none flex-col overflow-hidden border-[var(--border)] bg-[var(--bg)]',
        collapsed
          ? 'w-0 border-l-0'
          : fullscreen
            ? 'w-full [--resource-panel-inline-start:var(--chat-panel-title-width,var(--mobile-navigation-reserve,var(--resource-header-end-inset)))]'
            : 'border-l',
        '[--workspace-content-title-bar-inset:0px]'
      )}
    >
      {split && <ChatPanelResizer panelId={panelId} />}
      {children}
    </div>
  )
}
