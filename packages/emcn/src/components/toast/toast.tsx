'use client'

import {
  type ComponentType,
  createContext,
  type ReactNode,
  type SVGProps,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { generateId } from '@sim/utils/id'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { usePathname } from 'next/navigation'
import { createPortal } from 'react-dom'
import { Bell } from '../../icons/bell'
import { CircleAlert } from '../../icons/circle-alert'
import { CircleCheck } from '../../icons/circle-check'
import { CircleInfo } from '../../icons/circle-info'
import { TriangleAlert } from '../../icons/triangle-alert'
import { X } from '../../icons/x'
import { cn } from '../../lib/cn'
import { matchesFocusVisible } from '../../lib/keyboard'
import { EASE_IN_OUT, EASE_OUT } from '../../lib/motion'
import { Button } from '../button/button'
import { Chip } from '../chip/chip'
import { chipContentIconClass } from '../chip/chrome'
import { mobileTouchTargetClass } from '../mobile-touch-target/mobile-touch-target'

const AUTO_DISMISS_MS = 5000
/** Errors and warnings stay longer: the reader may need to act on them. */
const ATTENTION_DISMISS_MS = 10_000

function subscribeDocumentVisibility(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

const isDocumentHidden = () => document.visibilityState === 'hidden'
const SERVER_DOCUMENT_HIDDEN = () => false

/** Card width; tracks the workflow-panel inset on narrow viewports. */
const TOAST_MAX_WIDTH_PX = 280
const TOAST_WIDTH = `min(100vw - 2rem, ${TOAST_MAX_WIDTH_PX}px)`

/** Gap from the viewport edge on an ordinary page. */
const VIEWPORT_INSET_PX = 16
/** Gap between notifications and a registered content boundary. */
const BOUNDARY_INSET_PX = 12

/**
 * Spread on a surface docked at the bottom of the page whose controls a toast must never cover,
 * such as a chat composer and its send button. While toasts show, the stack rises above every
 * such surface that shares its lane.
 */
export const toastAvoidProps = {
  ref: (surface: HTMLElement | null) => {
    if (!surface) return
    avoidSurfaces.add(surface)
    notifyAvoidSurfaces()
    return () => {
      avoidSurfaces.delete(surface)
      notifyAvoidSurfaces()
    }
  },
} as const

/** The mounted `toastAvoidProps` surfaces; the provider re-measures when the set changes. */
const avoidSurfaces = new Set<HTMLElement>()
const avoidSurfaceListeners = new Set<() => void>()
let avoidSurfacesVersion = 0

function notifyAvoidSurfaces() {
  avoidSurfacesVersion += 1
  for (const listener of avoidSurfaceListeners) listener()
}

function subscribeAvoidSurfaces(listener: () => void) {
  avoidSurfaceListeners.add(listener)
  return () => {
    avoidSurfaceListeners.delete(listener)
  }
}

const readAvoidSurfacesVersion = () => avoidSurfacesVersion
const SERVER_AVOID_SURFACES_VERSION = () => 0

/** Most toasts kept alive at once; older arrivals are evicted. */
const STACK_LIMIT = 3
/** Per-depth lift and shrink that make collapsed cards peek above the front one. */
const COLLAPSED_OFFSET_PX = 13
const COLLAPSED_SCALE_STEP = 0.05
/** Vertical gap between cards once the stack is expanded. */
const EXPAND_GAP_PX = 8

/** Fallback card height used for the expanded fan-out before a toast is measured. */
const ESTIMATED_TOAST_HEIGHT = 56

/** Card border box, added to the measured content so the clamped `<li>` height matches. */
const CARD_BORDER_PX = 2

/** Shared expo-out easing so every card in the stack reshuffles with identical timing. */
const STACK_DURATION = 0.4
const RESIZE_DURATION = 0.3

/** Single-line cards use a tighter corner radius; taller cards keep the concentric 16px. */
const COMPACT_CARD_HEIGHT_PX = 46
const COMPACT_RADIUS_PX = 12
const CONCENTRIC_RADIUS_PX = 16

type ToastVariant = 'default' | 'info' | 'success' | 'warning' | 'error'

/** Leading icon per variant; the shape alone signals intent, tinted with the canonical chip icon color. */
const VARIANT_ICON: Record<ToastVariant, ComponentType<SVGProps<SVGSVGElement>>> = {
  default: Bell,
  info: CircleInfo,
  success: CircleCheck,
  warning: TriangleAlert,
  error: CircleAlert,
}

interface ToastAction {
  label: string
  onClick: () => void
  /** The chip's leading mark, such as `RefreshCw` on a `Try again`. */
  icon?: ComponentType<{ className?: string }>
}

interface ToastData {
  id: string
  /** Toasts sharing a key merge: see `ToastInput.id`. */
  dedupeKey: string
  /** Ids returned for later raises merged into this toast; dismissing any of them clears it. */
  aliases: readonly string[]
  /** Bumped on every merge so the auto-dismiss timer restarts. */
  revision: number
  message: string
  description?: string
  variant: ToastVariant
  action?: ToastAction
  secondaryAction?: ToastAction
  duration: number
  persistAcrossRoutes: boolean
  dismissible: boolean
  /** Every merged raise's `onDismiss`, most recent {@link MERGED_RAISE_LIMIT} kept. */
  dismissCallbacks: readonly (() => void)[]
  /** Every merged raise's `onUserDismiss`, most recent {@link MERGED_RAISE_LIMIT} kept. */
  userDismissCallbacks: readonly (() => void)[]
}

interface ToastRemoval {
  id: string
  callback: () => void
}

interface ToastState {
  toasts: ToastData[]
  removals: ToastRemoval[]
}

type ToastStateAction =
  | { type: 'add'; toast: ToastData }
  | { type: 'dismiss'; id: string }
  | { type: 'dismiss-all' }
  | { type: 'sweep-route' }
  | { type: 'ack-removals'; ids: string[] }

const INITIAL_TOAST_STATE: ToastState = { toasts: [], removals: [] }

function queueToastRemovals(state: ToastState, removed: ToastData[]): ToastRemoval[] {
  const callbacks = removed.flatMap(({ id, dismissCallbacks }) =>
    dismissCallbacks.length > 0 ? [{ id, callback: () => runAll(dismissCallbacks) }] : []
  )
  return callbacks.length > 0 ? [...state.removals, ...callbacks] : state.removals
}

function isToast(toast: ToastData, id: string): boolean {
  return toast.id === id || toast.aliases.includes(id)
}

/**
 * How many raises a merged toast remembers: their ids stay dismissable and their callbacks run
 * when it goes. A poll that keeps failing re-raises the same toast without end, so older raises
 * past this are forgotten rather than growing the toast forever.
 */
const MERGED_RAISE_LIMIT = 20

function runAll(callbacks: readonly (() => void)[]) {
  for (const callback of callbacks) callback()
}

/** Adds a raise's callback once, so a merged toast runs every raiser's callback when it goes. */
function withCallback(
  callbacks: readonly (() => void)[],
  callback: (() => void) | undefined
): readonly (() => void)[] {
  if (!callback || callbacks.includes(callback)) return callbacks
  return [...callbacks, callback].slice(-MERGED_RAISE_LIMIT)
}

function toastStateReducer(state: ToastState, action: ToastStateAction): ToastState {
  if (action.type === 'add') {
    const incoming = action.toast
    const existing = state.toasts.find(
      (toast) => toast.dedupeKey === incoming.dedupeKey || isToast(toast, incoming.id)
    )
    if (existing) {
      const merged: ToastData = {
        ...incoming,
        id: existing.id,
        aliases:
          incoming.id === existing.id || existing.aliases.includes(incoming.id)
            ? existing.aliases
            : [...existing.aliases, incoming.id].slice(-MERGED_RAISE_LIMIT),
        revision: existing.revision + 1,
        dismissCallbacks: incoming.dismissCallbacks.reduce(withCallback, existing.dismissCallbacks),
        userDismissCallbacks: incoming.userDismissCallbacks.reduce(
          withCallback,
          existing.userDismissCallbacks
        ),
      }
      return { ...state, toasts: [...state.toasts.filter((toast) => toast !== existing), merged] }
    }
    const toasts = [...state.toasts, incoming]
    if (toasts.length <= STACK_LIMIT) return { ...state, toasts }
    const timedIndex = state.toasts.findIndex((toast) => toast.duration > 0)
    const evictIndex =
      timedIndex === -1 ? state.toasts.findIndex((toast) => toast.dismissible) : timedIndex
    // A toast without a close button is a view's only way back to its retry: it is never evicted.
    if (evictIndex === -1) return { ...state, toasts }
    const [removed] = toasts.splice(evictIndex, 1)
    return { toasts, removals: queueToastRemovals(state, [removed]) }
  }

  if (action.type === 'dismiss') {
    const removed = state.toasts.find((toast) => isToast(toast, action.id))
    if (!removed) return state
    return {
      toasts: state.toasts.filter((toast) => toast !== removed),
      removals: queueToastRemovals(state, [removed]),
    }
  }

  if (action.type === 'dismiss-all') {
    if (state.toasts.length === 0) return state
    return { toasts: [], removals: queueToastRemovals(state, state.toasts) }
  }

  if (action.type === 'sweep-route') {
    const removed = state.toasts.filter((toast) => !toast.persistAcrossRoutes)
    if (removed.length === 0) return state
    return {
      toasts: state.toasts.filter((toast) => toast.persistAcrossRoutes),
      removals: queueToastRemovals(state, removed),
    }
  }

  const acknowledged = new Set(action.ids)
  return {
    ...state,
    removals: state.removals.filter((removal) => !acknowledged.has(removal.id)),
  }
}

/**
 * Front-to-back paint order for the stack: newest first, except that ongoing
 * status toasts — persistent and without an action, like "Reconnecting…" —
 * sit behind every other toast. A collapsed stack shows only the front card
 * whole, so a status that arrives later would otherwise hide an earlier
 * toast's action until the stack is expanded.
 */
export function orderToastStack(toasts: readonly ToastData[]): ToastData[] {
  const isOngoingStatus = (toast: ToastData) => toast.duration <= 0 && !toast.action
  const newestFirst = [...toasts].reverse()
  return [
    ...newestFirst.filter((toast) => !isOngoingStatus(toast)),
    ...newestFirst.filter(isOngoingStatus),
  ]
}

type ToastInput = {
  /**
   * Stable identity. A toast raised while one with the same id is showing
   * replaces it in place (newest content, restarted timer) instead of stacking.
   * Omitted, a timed toast's identity is its content (variant, message,
   * description and action label), so repeating an identical toast never stacks
   * copies; a persistent toast without an id never merges.
   * Either way the returned id dismisses the merged toast, and every merged
   * raise's `onDismiss` / `onUserDismiss` runs when it goes.
   */
  id?: string
  message: string
  description?: string
  variant?: ToastVariant
  action?: ToastAction
  /** A lesser action set before `action`. Taking it settles nothing, so the toast stays up. */
  secondaryAction?: ToastAction
  /** Called once when the toast leaves the stack, regardless of how it was dismissed. */
  onDismiss?: () => void
  /** Called directly when the user closes the toast or selects its action, before removal. */
  onUserDismiss?: () => void
  duration?: number
  /**
   * Keep the toast across navigation. The stack is otherwise cleared on every
   * route change (route-scoped notifications shouldn't trail the user); set
   * this for global, ongoing-state toasts like a connection/reconnect status.
   * @default false
   */
  persistAcrossRoutes?: boolean
  /**
   * Show the close button. Off for a notification that must stay until its cause clears or its
   * action runs (a load failure whose view paints nothing else).
   * @default true
   */
  dismissible?: boolean
}

type ToastFn = {
  (input: ToastInput): string
  success: (message: string, options?: Omit<ToastInput, 'message' | 'variant'>) => string
  error: (message: string, options?: Omit<ToastInput, 'message' | 'variant'>) => string
  warning: (message: string, options?: Omit<ToastInput, 'message' | 'variant'>) => string
  info: (message: string, options?: Omit<ToastInput, 'message' | 'variant'>) => string
  /** Dismisses a single toast by id. */
  dismiss: (id: string) => void
  /** Dismisses every visible toast. */
  dismissAll: () => void
}

interface ToastContextValue {
  toast: ToastFn
  dismiss: (id: string) => void
  dismissAll: () => void
  /** Anchors notifications within the active content surface; clear on unmount. */
  setViewportBoundary: (element: HTMLElement | null) => void
}

interface ToastViewportInsets {
  right: number
  bottom: number
  left: number
}

const ToastContext = createContext<ToastContextValue | null>(null)

let globalToast: ToastFn | null = null
let globalDismiss: ((id: string) => void) | null = null
let globalDismissAll: (() => void) | null = null

function createToastFn(add: (input: ToastInput) => string): ToastFn {
  const fn = ((input: ToastInput) => add(input)) as ToastFn
  fn.success = (message, options) => add({ ...options, message, variant: 'success' })
  fn.error = (message, options) => add({ ...options, message, variant: 'error' })
  fn.warning = (message, options) => add({ ...options, message, variant: 'warning' })
  fn.info = (message, options) => add({ ...options, message, variant: 'info' })
  fn.dismiss = (id) => globalDismiss?.(id)
  fn.dismissAll = () => globalDismissAll?.()
  return fn
}

/**
 * Imperative toast. Requires a mounted `<ToastProvider>`. A toast carrying an
 * `action` persists until dismissed; an error or warning dismisses after 10s and
 * any other after 5s, unless an explicit `duration` is passed.
 *
 * @example
 * ```tsx
 * toast.error('Upload failed', { description: 'Network timed out' })
 * toast.success('Saved', { action: { label: 'View', onClick: () => router.push('/x') } })
 * ```
 */
export const toast: ToastFn = createToastFn((input) => {
  if (!globalToast) {
    throw new Error('toast() called before <ToastProvider> mounted')
  }
  return globalToast(input)
})

/** Accesses notifications, dismissal, and optional content-boundary placement. */
export function useToast() {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast must be used within <ToastProvider>')
  return ctx
}

interface ToastGeometry {
  /** Vertical lift from the bottom anchor (negative = upward). */
  y: number
  /** Depth shrink; `1` when expanded or for the front card. */
  scale: number
  /** Rendered height; collapsed back cards are clamped to the front card's height. */
  height: number
  /** Paint order — the front card sits on top. */
  zIndex: number
}

interface ToastItemProps {
  toast: ToastData
  geometry: ToastGeometry
  reduceMotion: boolean
  onDismiss: (id: string) => void
  onMeasure: (id: string, height: number) => void
}

interface RevealTextProps {
  text: string
  /** Whether the parent card is hovered or holds focus — the trigger for revealing hidden lines. */
  expanded: boolean
  /** Lines kept visible before truncation. */
  clampLines: number
  /** Line height in px; must match the text leading so the head/tail split lands on a line boundary. */
  lineHeightPx: number
  /** Optional inline icon; included in head and tail so wrapping stays identical. */
  leadingIcon?: ReactNode
  className?: string
  reduceMotion: boolean
}

/**
 * Truncated text that reveals its hidden lines on hover or focus: the head shows the
 * first `clampLines` lines, and when expanded (and actually overflowing) the
 * remaining lines mount below and blur in as one continuous block. Text that
 * fits within the clamp is never truncated and the card never grows for it.
 */
function RevealText({
  text,
  expanded,
  clampLines,
  lineHeightPx,
  leadingIcon,
  className,
  reduceMotion,
}: RevealTextProps) {
  const headRef = useRef<HTMLDivElement>(null)
  const [truncated, setTruncated] = useState(false)
  const clampHeight = clampLines * lineHeightPx

  useLayoutEffect(() => {
    const el = headRef.current
    if (!el) return
    const check = () => setTruncated(el.scrollHeight - el.clientHeight > 1)
    check()
    const observer = new ResizeObserver(check)
    observer.observe(el)
    return () => observer.disconnect()
  }, [text])

  const open = expanded && truncated
  const fadeStart = Math.max(0, clampHeight - lineHeightPx * 1.5)
  const collapsedMask = `linear-gradient(to bottom, #000 ${fadeStart}px, transparent ${clampHeight}px)`

  return (
    <div className='[overflow-wrap:anywhere]'>
      <div
        ref={headRef}
        className={cn('overflow-hidden', className)}
        style={{
          maxHeight: clampHeight,
          maskImage: truncated && !open ? collapsedMask : undefined,
          WebkitMaskImage: truncated && !open ? collapsedMask : undefined,
        }}
      >
        {leadingIcon}
        {text}
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            className='overflow-hidden'
            aria-hidden
            initial={reduceMotion ? false : { height: 0 }}
            animate={{ height: 'auto' }}
            exit={{ height: 0 }}
            transition={
              reduceMotion ? { duration: 0 } : { duration: RESIZE_DURATION, ease: EASE_OUT }
            }
          >
            <motion.div
              className={className}
              style={{ marginTop: -clampHeight }}
              initial={reduceMotion ? false : { opacity: 0, filter: 'blur(5px)' }}
              animate={{ opacity: 1, filter: 'blur(0px)' }}
              transition={
                reduceMotion ? { duration: 0 } : { duration: RESIZE_DURATION, ease: EASE_IN_OUT }
              }
            >
              {leadingIcon}
              {text}
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

function ToastItem({ toast: t, geometry, reduceMotion, onDismiss, onMeasure }: ToastItemProps) {
  const contentRef = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const revealed = hovered || focused
  const Icon = VARIANT_ICON[t.variant]

  /**
   * Report the natural height — measured on the unconstrained inner content so
   * the outer `<li>` clamp can't feed back — so the provider lays the fan and
   * collapsed clamp against real heights. `useLayoutEffect` avoids a paint jump.
   */
  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el) return
    const report = () => onMeasure(t.id, el.offsetHeight + CARD_BORDER_PX)
    report()
    const observer = new ResizeObserver(report)
    observer.observe(el)
    return () => observer.disconnect()
  }, [t.id, onMeasure])

  const dismiss = () => {
    runAll(t.userDismissCallbacks)
    onDismiss(t.id)
  }

  const { action } = t
  const { y, scale, height, zIndex } = geometry
  const cornerRadius = height <= COMPACT_CARD_HEIGHT_PX ? COMPACT_RADIUS_PX : CONCENTRIC_RADIUS_PX
  /** One fixed-duration tween so all cards reshuffle in unison; height tracks content instantly. */
  const transition = reduceMotion
    ? { duration: 0 }
    : {
        duration: STACK_DURATION,
        ease: EASE_OUT,
        height: { duration: 0 },
      }

  return (
    <motion.li
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={(event) => {
        if (matchesFocusVisible(event.target)) setFocused(true)
      }}
      onBlur={(event) => {
        const next = event.relatedTarget
        if (!(next instanceof Node && event.currentTarget.contains(next))) setFocused(false)
      }}
      initial={reduceMotion ? false : { opacity: 0, y: height }}
      animate={{ opacity: 1, y, scale, height }}
      exit={{
        opacity: 0,
        scale: 0.95,
        transition: reduceMotion ? { duration: 0 } : { duration: 0.15, ease: EASE_OUT },
      }}
      transition={transition}
      style={{
        zIndex,
        transformOrigin: 'bottom',
        width: TOAST_WIDTH,
        borderRadius: cornerRadius,
      }}
      className='pointer-events-auto absolute right-0 bottom-0 m-0 overflow-hidden border border-[var(--border-control)] bg-[var(--surface-popup)] shadow-medium'
    >
      <div ref={contentRef} className='flex flex-col gap-2 p-2'>
        <div className='flex items-start gap-2'>
          <div className='min-w-0 flex-1'>
            <RevealText
              text={t.message}
              expanded={revealed}
              clampLines={2}
              lineHeightPx={20}
              leadingIcon={
                <span className='mr-1.5 inline-flex h-5 items-center align-top'>
                  <Icon className={chipContentIconClass} />
                </span>
              }
              className='text-sm leading-5 text-[var(--text-body)]'
              reduceMotion={reduceMotion}
            />
          </div>
          {t.dismissible ? (
            <div className='flex h-5 shrink-0 items-center'>
              <Button
                variant='quiet'
                onClick={dismiss}
                aria-label='Dismiss notification'
                size='icon-sm'
                className={mobileTouchTargetClass}
              >
                <X className='size-4' />
              </Button>
            </div>
          ) : null}
        </div>
        {t.description ? (
          <RevealText
            text={t.description}
            expanded={revealed}
            clampLines={3}
            lineHeightPx={18}
            className='text-control text-[var(--text-muted)]'
            reduceMotion={reduceMotion}
          />
        ) : null}
        {action ? (
          <div className='flex flex-wrap gap-2'>
            {t.secondaryAction ? (
              <Chip
                variant='border-shadow'
                size='sm'
                mobileCompact
                leftIcon={t.secondaryAction.icon}
                onClick={t.secondaryAction.onClick}
              >
                {t.secondaryAction.label}
              </Chip>
            ) : null}
            <Chip
              variant='border-shadow'
              size='sm'
              mobileCompact
              leftIcon={action.icon}
              onClick={() => {
                action.onClick()
                dismiss()
              }}
            >
              {action.label}
            </Chip>
          </div>
        ) : null}
      </div>
    </motion.li>
  )
}

/**
 * Toast container, mounted once in the root layout. Toasts pile bottom-right as
 * a collapsed stack that fans open on hover or keyboard focus, mirroring the
 * Sonner / Base-UI interaction; hovering or a hidden tab pauses auto-dismiss. On workflow pages
 * the stack is inset by the panel and terminal, and it clears on navigation.
 *
 * @example
 * ```tsx
 * <ToastProvider />
 * ```
 */
export function ToastProvider({ children }: { children?: ReactNode }) {
  const pathname = usePathname()
  const reduceMotion = useReducedMotion() ?? false

  const [{ toasts, removals }, dispatch] = useReducer(toastStateReducer, INITIAL_TOAST_STATE)
  const [heights, setHeights] = useState<Record<string, number>>({})
  const [expanded, setExpanded] = useState(false)
  const documentHidden = useSyncExternalStore(
    subscribeDocumentVisibility,
    isDocumentHidden,
    SERVER_DOCUMENT_HIDDEN
  )
  const [mounted, setMounted] = useState(false)
  const [viewportBoundary, setViewportBoundary] = useState<HTMLElement | null>(null)
  const [viewportInsets, setViewportInsets] = useState<ToastViewportInsets | null>(null)
  const hasToasts = toasts.length > 0

  useLayoutEffect(() => {
    if (!viewportBoundary || !hasToasts) {
      setViewportInsets(null)
      return
    }

    let frame: number | null = null
    const measure = () => {
      const bounds = viewportBoundary.getBoundingClientRect()
      const next = {
        right: window.innerWidth - bounds.right,
        bottom: window.innerHeight - bounds.bottom,
        left: bounds.left,
      }
      setViewportInsets((previous) =>
        previous?.right === next.right &&
        previous.bottom === next.bottom &&
        previous.left === next.left
          ? previous
          : next
      )
    }
    const scheduleMeasure = () => {
      frame ??= requestAnimationFrame(() => {
        frame = null
        measure()
      })
    }
    measure()
    const observer = new ResizeObserver(scheduleMeasure)
    observer.observe(viewportBoundary)
    window.addEventListener('resize', scheduleMeasure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', scheduleMeasure)
      if (frame !== null) cancelAnimationFrame(frame)
    }
  }, [viewportBoundary, hasToasts])

  const ordered = orderToastStack(toasts)
  const frontHeight = heights[ordered[0]?.id ?? ''] ?? ESTIMATED_TOAST_HEIGHT
  let cumulative = 0
  const layout = ordered.map((toast, index) => {
    const naturalHeight = heights[toast.id] ?? ESTIMATED_TOAST_HEIGHT
    const offsetBefore = cumulative
    cumulative += naturalHeight + EXPAND_GAP_PX
    /** Cards past the limit (only ones that cannot be closed) sit behind the last visible one. */
    const stackIndex = Math.min(index, STACK_LIMIT - 1)
    const geometry: ToastGeometry = {
      y: expanded ? -offsetBefore : -stackIndex * COLLAPSED_OFFSET_PX,
      scale: expanded ? 1 : 1 - stackIndex * COLLAPSED_SCALE_STEP,
      height: expanded || index === 0 ? naturalHeight : frontHeight,
      zIndex: ordered.length - index,
    }
    return { toast, geometry }
  })

  const collapsedHeight =
    frontHeight + Math.max(0, Math.min(ordered.length, STACK_LIMIT) - 1) * COLLAPSED_OFFSET_PX
  const expandedHeight = cumulative > 0 ? cumulative - EXPAND_GAP_PX : frontHeight
  const containerHeight = expanded ? expandedHeight : collapsedHeight

  /** Bottom offset that clears every `toastAvoidProps` surface under the stack's lane. */
  const [avoidBottom, setAvoidBottom] = useState<number | null>(null)
  const surfacesVersion = useSyncExternalStore(
    subscribeAvoidSurfaces,
    readAvoidSurfacesVersion,
    SERVER_AVOID_SURFACES_VERSION
  )
  useLayoutEffect(() => {
    if (viewportBoundary || !hasToasts) {
      setAvoidBottom(null)
      return
    }
    const surfaces = [...avoidSurfaces]
    if (surfaces.length === 0) {
      setAvoidBottom(null)
      return
    }
    let frame: number | null = null
    const measure = () => {
      const laneRight = window.innerWidth - VIEWPORT_INSET_PX
      const laneLeft =
        laneRight - Math.min(window.innerWidth - 2 * VIEWPORT_INSET_PX, TOAST_MAX_WIDTH_PX)
      let bottom: number | null = null
      for (const surface of surfaces) {
        const bounds = surface.getBoundingClientRect()
        const bandTop = window.innerHeight - VIEWPORT_INSET_PX - containerHeight
        if (
          bounds.height === 0 ||
          bounds.right <= laneLeft ||
          bounds.left >= laneRight ||
          bounds.bottom <= bandTop
        ) {
          continue
        }
        const clearance = window.innerHeight - bounds.top + BOUNDARY_INSET_PX
        bottom = Math.max(bottom ?? 0, clearance)
      }
      setAvoidBottom(bottom)
    }
    const scheduleMeasure = () => {
      frame ??= requestAnimationFrame(() => {
        frame = null
        measure()
      })
    }
    measure()
    // A surface can move without resizing (a scrolled pane, a composer docking on a new route);
    // only while a toast shows, and at most once a frame.
    const observer = new ResizeObserver(scheduleMeasure)
    for (const surface of surfaces) observer.observe(surface)
    window.addEventListener('resize', scheduleMeasure)
    window.addEventListener('scroll', scheduleMeasure, { capture: true, passive: true })
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', scheduleMeasure)
      window.removeEventListener('scroll', scheduleMeasure, { capture: true })
      if (frame !== null) cancelAnimationFrame(frame)
    }
  }, [viewportBoundary, hasToasts, surfacesVersion, containerHeight, pathname])

  const timersRef = useRef<Map<
    string,
    { timer: ReturnType<typeof setTimeout>; revision: number }
  > | null>(null)
  const timers = (timersRef.current ??= new Map())
  const processedRemovalIdsRef = useRef<Set<string> | null>(null)
  const processedRemovalIds = (processedRemovalIdsRef.current ??= new Set())

  /**
   * Clear the previous route's toasts when the route changes. Toasts flagged
   * `persistAcrossRoutes` — global, ongoing-state notifications like the
   * connection status — survive; page-scoped ones do not.
   *
   * Done during render rather than in an effect. Effects run child-first, so an
   * effect here would also sweep toasts the newly rendered route just raised: a
   * toast added from a child's mount effect — which is what happens whenever
   * that child's data is already cached — would be appended and filtered out in
   * the same commit, before it ever painted. Adjusting state during render runs
   * before children render, so only toasts predating the navigation are cleared.
   *
   * Stays a pure state update: orphaned timers and measured heights are already
   * reconciled by the effects below, which key off `toasts`.
   */
  const [sweptPathname, setSweptPathname] = useState(pathname)
  if (pathname !== sweptPathname) {
    setSweptPathname(pathname)
    dispatch({ type: 'sweep-route' })
  }

  useEffect(() => {
    setMounted(true)
  }, [])

  /**
   * Reset the hover-expanded flag whenever the stack empties, during render like the route sweep.
   * The hover wrapper unmounts without firing mouse-leave when the last toast goes (dismiss /
   * clear / navigation), so without this `expanded` could stay `true` and stop the next toasts
   * from auto-dismissing.
   */
  if (toasts.length === 0 && expanded) setExpanded(false)

  /**
   * Adds a toast. Actionable toasts persist (`duration: 0`), errors and warnings
   * dismiss after `ATTENTION_DISMISS_MS` and the rest after `AUTO_DISMISS_MS`,
   * unless an explicit `duration` is given. When the stack exceeds `STACK_LIMIT` the oldest
   * auto-dismissable toast is evicted first, so a persistent (actionable) toast
   * isn't silently dropped; an all-persistent overflow evicts the oldest one that
   * can be closed, and a toast that cannot be closed is never evicted.
   */
  const addToast = (input: ToastInput): string => {
    const id = input.id ?? generateId()
    const variant = input.variant ?? 'default'
    const duration =
      input.duration ??
      (input.action
        ? 0
        : variant === 'error' || variant === 'warning'
          ? ATTENTION_DISMISS_MS
          : AUTO_DISMISS_MS)
    const data: ToastData = {
      id,
      /**
       * Only timed toasts merge by content. A persistent one without an id stays its own card:
       * two owners raising the same status would otherwise share one, and the first to clear it
       * would hide the other's.
       */
      dedupeKey:
        input.id !== undefined
          ? `id:${input.id}`
          : duration > 0
            ? `content:${JSON.stringify([variant, input.message, input.description, input.action?.label])}`
            : `own:${id}`,
      aliases: [],
      revision: 0,
      message: input.message,
      description: input.description,
      variant,
      action: input.action,
      secondaryAction: input.secondaryAction,
      duration,
      persistAcrossRoutes: input.persistAcrossRoutes ?? false,
      dismissible: input.dismissible ?? true,
      dismissCallbacks: input.onDismiss ? [input.onDismiss] : [],
      userDismissCallbacks: input.onUserDismiss ? [input.onUserDismiss] : [],
    }
    dispatch({ type: 'add', toast: data })
    return id
  }

  useEffect(() => {
    if (removals.length === 0) {
      processedRemovalIds.clear()
      return
    }
    const ids: string[] = []
    for (const removal of removals) {
      if (processedRemovalIds.has(removal.id)) continue
      processedRemovalIds.add(removal.id)
      ids.push(removal.id)
      removal.callback()
    }
    if (ids.length > 0) dispatch({ type: 'ack-removals', ids })
  }, [removals])

  const dismissToast = useCallback((id: string) => {
    const running = timers.get(id)
    if (running) {
      clearTimeout(running.timer)
      timers.delete(id)
    }
    dispatch({ type: 'dismiss', id })
  }, [])

  const dismissAllToasts = useCallback(() => {
    for (const { timer } of timers.values()) clearTimeout(timer)
    timers.clear()
    dispatch({ type: 'dismiss-all' })
  }, [])

  const measureToast = useCallback((id: string, height: number) => {
    setHeights((prev) => (prev[id] === height ? prev : { ...prev, [id]: height }))
  }, [])

  /** Drops the measured heights of toasts that left the stack, however they left. */
  useEffect(() => {
    setHeights((prev) => {
      const live = new Set(toasts.map((t) => t.id))
      const stale = Object.keys(prev).filter((id) => !live.has(id))
      if (stale.length === 0) return prev
      const next = { ...prev }
      for (const id of stale) delete next[id]
      return next
    })
  }, [toasts])

  /**
   * Per-toast auto-dismiss timers. Each timed toast runs its own timer so it
   * expires independently regardless of how many toasts are stacked; persistent
   * toasts (`duration <= 0`) never get a timer. Hovering (`expanded`) and a
   * hidden tab both hold every timer, so a toast can't be cleared mid-read or
   * before the user is back to see it; each restarts with its full duration.
   */
  const holdTimers = expanded || documentHidden
  useEffect(() => {
    if (toasts.length === 0 || holdTimers) {
      for (const { timer } of timers.values()) clearTimeout(timer)
      timers.clear()
      return
    }

    for (const t of toasts) {
      const running = timers.get(t.id)
      if (running?.revision === t.revision) continue
      if (running) {
        clearTimeout(running.timer)
        timers.delete(t.id)
      }
      if (t.duration <= 0) continue
      timers.set(t.id, {
        revision: t.revision,
        timer: setTimeout(() => {
          timers.delete(t.id)
          dismissToast(t.id)
        }, t.duration),
      })
    }

    for (const [id, { timer }] of timers) {
      if (!toasts.some((t) => t.id === id)) {
        clearTimeout(timer)
        timers.delete(id)
      }
    }
  }, [toasts, holdTimers, dismissToast])

  useEffect(() => {
    return () => {
      for (const { timer } of timers.values()) clearTimeout(timer)
    }
  }, [])

  /** Held in a ref (seeded once from `addToast`) so the module-level `toast` binds to the live provider. */
  const toastFn = useRef<ToastFn>(createToastFn(addToast))

  useEffect(() => {
    const fn = toastFn.current
    globalToast = fn
    globalDismiss = dismissToast
    globalDismissAll = dismissAllToasts
    return () => {
      if (globalToast === fn) globalToast = null
      if (globalDismiss === dismissToast) globalDismiss = null
      if (globalDismissAll === dismissAllToasts) globalDismissAll = null
    }
  }, [dismissToast, dismissAllToasts])

  const ctx = useMemo<ToastContextValue>(
    () => ({
      toast: toastFn.current,
      dismiss: dismissToast,
      dismissAll: dismissAllToasts,
      setViewportBoundary,
    }),
    [dismissToast, dismissAllToasts]
  )

  return (
    <ToastContext.Provider value={ctx}>
      {children}
      {mounted
        ? createPortal(
            // The live region stays mounted from app start: one created together with its first
            // toast is skipped by screen readers, and a page-load failure is only a toast.
            <div aria-live='polite'>
              <AnimatePresence>
                {toasts.length > 0 ? (
                  <motion.ol
                    key='toast-stack'
                    aria-label='Notifications'
                    data-native-surface-overlay='passive'
                    className='fixed z-[var(--z-toast)] m-0 list-none p-0'
                    onMouseEnter={() => setExpanded(true)}
                    onMouseLeave={() => setExpanded(false)}
                    onFocusCapture={() => setExpanded(true)}
                    onBlurCapture={(event) => {
                      const next = event.relatedTarget
                      if (!(next instanceof Node && event.currentTarget.contains(next))) {
                        setExpanded(false)
                      }
                    }}
                    exit={{
                      opacity: 0,
                      transition: reduceMotion
                        ? { duration: 0 }
                        : { duration: 0.2, ease: EASE_OUT },
                    }}
                    style={{
                      right: viewportInsets
                        ? `clamp(${BOUNDARY_INSET_PX}px, ${viewportInsets.right + BOUNDARY_INSET_PX}px, max(${BOUNDARY_INSET_PX}px, calc(100vw - ${viewportInsets.left}px - ${TOAST_WIDTH} - ${BOUNDARY_INSET_PX}px)))`
                        : `${VIEWPORT_INSET_PX}px`,
                      bottom: viewportInsets
                        ? `max(env(safe-area-inset-bottom), clamp(${BOUNDARY_INSET_PX}px, ${viewportInsets.bottom + BOUNDARY_INSET_PX}px, max(${BOUNDARY_INSET_PX}px, calc(100dvh - ${containerHeight}px - ${BOUNDARY_INSET_PX}px))))`
                        : `max(${avoidBottom ?? VIEWPORT_INSET_PX}px, env(safe-area-inset-bottom))`,
                      width: TOAST_WIDTH,
                      height: containerHeight,
                    }}
                  >
                    <AnimatePresence>
                      {layout.map(({ toast, geometry }) => (
                        <ToastItem
                          key={toast.id}
                          toast={toast}
                          geometry={geometry}
                          reduceMotion={reduceMotion}
                          onDismiss={dismissToast}
                          onMeasure={measureToast}
                        />
                      ))}
                    </AnimatePresence>
                  </motion.ol>
                ) : null}
              </AnimatePresence>
            </div>,
            document.body
          )
        : null}
    </ToastContext.Provider>
  )
}
