'use client'

import {
  type DragEvent,
  forwardRef,
  Fragment,
  memo,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react'
import {
  Chip,
  chipContentIconClass,
  chipDropTargetSurfaceClass,
  chipGeometryClass,
  chipVariants,
  cn,
  FloatingTooltip,
  MENU_STYLES,
  OverflowText,
  overflowTextClipClass,
  overflowTextFadeClass,
  pageHeadingClassName,
  Popover,
  POPOVER_ANIMATION_CLASSES,
  PopoverAnchor,
  PopoverContent,
  PopoverItem,
  PopoverSection,
  useFloatingTooltip,
  useIsOverflowing,
} from '@sim/emcn'
import { ArrowUpLeft } from '@sim/emcn/icons'
import { createPortal } from 'react-dom'
import { HEADER_ACTION_CLUSTER, PAGE_HEADER_BAR } from '@/components/page-header-bar'
import {
  orderHeaderActions,
  type SettingsAction,
  SettingsActionChip,
} from '@/components/settings/settings-header'
import { InlineRenameInput } from '@/app/workspace/[workspaceId]/components/inline-rename-input'
import { isMobileViewport } from '@/hooks/use-is-mobile'

export interface BreadcrumbEditing {
  isEditing: boolean
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  onCancel: () => void
  /**
   * Disables the rename field while the save is in flight, mirroring
   * {@link ResourceCellEditing.disabled} on table cells. Threaded from
   * `useInlineRename`'s `isSaving`. Optional so existing consumers keep
   * working unchanged.
   */
  disabled?: boolean
}

export interface BreadcrumbItem {
  label: string
  /**
   * The folder this crumb navigates to (`null` is the workspace root). Supplying it makes the
   * crumb a drag destination: hovering it mid-drag walks back up the tree, and releasing files
   * the drag there. Omit on a crumb that is not a folder, such as a trailing detail segment.
   */
  folderId?: string | null
  icon?: React.ElementType
  onClick?: () => void
  editing?: BreadcrumbEditing
}

/**
 * Makes breadcrumb crumbs drag destinations, so a drag can walk back up the tree it walked
 * into. Hovering a crumb navigates to it after the same delay a folder row uses, and releasing
 * on one files the drag there — the counterpart to spring-loading, which only ever goes deeper.
 */
export interface BreadcrumbDropConfig {
  /** Index of the crumb currently under the drag, or `null`. Indexed because `null` is a folder. */
  activeIndex: number | null
  onDragOver: (e: DragEvent<HTMLElement>, folderId: string | null, index: number) => void
  onDragLeave: (e: DragEvent<HTMLElement>, index: number) => void
  onDrop: (e: DragEvent<HTMLElement>, folderId: string | null) => void
}

interface ResourceHeaderProps {
  icon?: React.ElementType
  title?: string
  breadcrumbs?: BreadcrumbItem[]
  /**
   * The open record's own commands (Rename, Tags, Share, Security, then Delete), as quiet chips
   * right after the last crumb. Only on a nested page, and only once the record has loaded: a
   * pending leaf (`'…'`) hides them.
   */
  trailActions?: SettingsAction[]
  /** Strict top-right action chips: the page's make/add actions. */
  actions?: SettingsAction[]
  /**
   * Supplementary right-aligned content rendered before `actions` — custom
   * widgets that cannot collapse into the strict {@link SettingsAction} chip
   * contract, e.g. the table editor's run/stop control, an import-progress
   * menu, or presence avatars. Anything that fits the chip contract belongs
   * in `actions`; never stuff primary actions in here.
   */
  aside?: ReactNode
  /**
   * The page's view switch (`ChipTabs` or `ChipLink`s), under the header. Every page puts its view
   * tabs here, so the same control sits in the same place everywhere; never in `aside`.
   */
  tabs?: ReactNode
  breadcrumbDrop?: BreadcrumbDropConfig
  /**
   * Framed on a reading column: the top lane takes the page gutter too, so its actions end on the
   * column's edge with the title, search and rows rather than overhanging it.
   */
  reading?: boolean
}

/**
 * The page header every resource page wears: a borderless top lane (the path on the left, the
 * page's make/add actions on the right, as on settings).
 *
 * A single crumb, or none, is a root page: the lane holds only the actions and a title at the page
 * heading size names the page (on a phone, the top bar names it instead). On a nested page (an
 * open record or folder) there is no title: the lane carries the whole trail, the last crumb names
 * the record (its rename field replaces it in place), and the record's own commands follow it as
 * `trailActions`.
 */
export const ResourceHeader = memo(function ResourceHeader({
  icon: Icon,
  title,
  breadcrumbs,
  trailActions,
  actions,
  aside,
  tabs,
  breadcrumbDrop,
  reading = false,
}: ResourceHeaderProps) {
  const headerRef = useRef<HTMLDivElement>(null)
  const hasBreadcrumbs = breadcrumbs != null && breadcrumbs.length > 1
  const leaf = breadcrumbs ? breadcrumbs[breadcrumbs.length - 1] : undefined
  const leafPending = leaf?.label === PENDING_LEAF_LABEL
  /** A pending leaf is held back, so the trail lands in one piece once the record is read. */
  const trail = hasBreadcrumbs ? (leafPending ? breadcrumbs.slice(0, -1) : breadcrumbs) : []
  /** With a path popover on the first crumb, a phone shows only it and the leaf. */
  const collapseMiddleOnMobile = (trail[0]?.icon ?? Icon) != null
  const hasActions = Boolean(aside) || (actions != null && actions.length > 0)
  const showTrailActions = hasBreadcrumbs && !leafPending && trailActions && trailActions.length > 0

  /**
   * Only a crumb that names a folder is a destination; a trailing detail segment has no
   * `folderId` and stays inert.
   */
  const dragFor = (crumb: BreadcrumbItem, index: number) =>
    breadcrumbDrop && crumb.folderId !== undefined
      ? {
          isActive: breadcrumbDrop.activeIndex === index,
          onDragOver: (e: DragEvent<HTMLElement>) =>
            breadcrumbDrop.onDragOver(e, crumb.folderId as string | null, index),
          onDragLeave: (e: DragEvent<HTMLElement>) => breadcrumbDrop.onDragLeave(e, index),
          onDrop: (e: DragEvent<HTMLElement>) =>
            breadcrumbDrop.onDrop(e, crumb.folderId as string | null),
        }
      : undefined

  return (
    <div
      ref={headerRef}
      className={cn('flex shrink-0 flex-col', hasBreadcrumbs || tabs ? 'pb-2' : 'pb-6')}
    >
      <div
        className={cn(
          PAGE_HEADER_BAR,
          'justify-between gap-x-2',
          reading && 'md:px-page-inline',
          // A phone's top bar names the page, so a bar with nothing else to hold leaves no blank row.
          !hasBreadcrumbs && !hasActions && 'max-md:hidden'
        )}
      >
        <div className='flex min-w-0 flex-1 items-center gap-1 overflow-hidden'>
          {hasBreadcrumbs && (
            <nav aria-label='Location' className='flex min-w-0 items-center gap-0.5'>
              {trail.map((crumb, i) => {
                const isLeaf = !leafPending && i === trail.length - 1
                const LocationIcon = i === 0 ? (crumb.icon ?? Icon) : undefined
                const hideOnMobile = collapseMiddleOnMobile && i > 0 && !isLeaf
                const segmentClassName = cn(
                  i === 0 ? 'shrink-0' : 'max-w-[min(20rem,40vw)] min-w-0 flex-[0_1_auto]',
                  hideOnMobile && 'hidden md:inline-flex'
                )
                const crumbDrag = dragFor(crumb, i)
                return (
                  <Fragment key={`${crumb.label}-${i}`}>
                    {i > 0 && (
                      <span
                        className={cn(
                          'shrink-0 text-sm text-[var(--text-icon)] select-none',
                          hideOnMobile && 'hidden md:inline'
                        )}
                      >
                        /
                      </span>
                    )}
                    {LocationIcon ? (
                      <BreadcrumbLocationPopover
                        icon={LocationIcon}
                        breadcrumbs={breadcrumbs}
                        className={segmentClassName}
                        veilBoundaryRef={headerRef}
                        drag={crumbDrag}
                      />
                    ) : (
                      <BreadcrumbSegment
                        icon={crumb.icon}
                        label={crumb.label}
                        onClick={isLeaf ? undefined : crumb.onClick}
                        editing={crumb.editing}
                        current={isLeaf}
                        className={segmentClassName}
                        drag={crumbDrag}
                      />
                    )}
                  </Fragment>
                )
              })}
            </nav>
          )}
          {showTrailActions && (
            <div className='flex shrink-0 items-center gap-1'>
              {orderHeaderActions(trailActions).map(({ action }) => (
                <SettingsActionChip
                  key={action.id ?? action.label}
                  action={action}
                  mobileIconOnly
                />
              ))}
            </div>
          )}
        </div>
        <div className={cn(HEADER_ACTION_CLUSTER, 'ml-auto max-w-full shrink-0')}>
          {hasActions && (
            <>
              {aside}
              {orderHeaderActions(actions).map(({ action }) => (
                <SettingsActionChip
                  key={action.id ?? action.label}
                  action={action}
                  mobileIconOnly
                />
              ))}
            </>
          )}
        </div>
      </div>
      {hasBreadcrumbs ? (
        !leafPending && <h1 className='sr-only'>{leaf?.label}</h1>
      ) : (
        // A phone's top bar already names the page, so the title there is for assistive tech only.
        <div className='flex h-8 min-w-0 items-center px-4 max-md:sr-only md:px-page-inline'>
          <h1 className={TITLE_TEXT_CLASS}>{title ?? leaf?.label ?? ''}</h1>
        </div>
      )}
      {tabs && (
        <div className='mt-4 flex h-11 min-w-0 items-center overflow-x-auto px-4 md:px-page-inline'>
          {tabs}
        </div>
      )}
    </div>
  )
})

/**
 * The leaf a page passes while its record is still loading. The lane shows the ancestors only,
 * with no leaf and no record commands, until the read lands.
 */
const PENDING_LEAF_LABEL = '…'

/** `text-nowrap` after `truncate`: the heading's `text-balance` would otherwise wrap the title. */
const TITLE_TEXT_CLASS = cn(pageHeadingClassName, 'min-w-0 truncate text-nowrap')

interface BreadcrumbSegmentProps {
  icon?: React.ElementType
  label: string
  onClick?: () => void
  editing?: BreadcrumbEditing
  /** The open record or folder: marked `aria-current`. */
  current?: boolean
  className?: string
  /** Drag handlers plus the active flag, when this crumb is a drag destination. */
  drag?: {
    isActive: boolean
    onDragOver: (e: DragEvent<HTMLElement>) => void
    onDragLeave: (e: DragEvent<HTMLElement>) => void
    onDrop: (e: DragEvent<HTMLElement>) => void
  }
}

const BreadcrumbSegment = memo(function BreadcrumbSegment({
  icon: Icon,
  label,
  onClick,
  editing,
  current,
  className,
  drag,
}: BreadcrumbSegmentProps) {
  const { ref: labelRef, node: labelNode, isOverflowing } = useIsOverflowing<HTMLSpanElement>()
  const { state: tooltipState, handlers: tooltipHandlers } = useFloatingTooltip((target) =>
    isBreadcrumbTextClipped(labelNode.current, target)
  )

  if (editing?.isEditing) {
    return (
      <span className={cn(chipGeometryClass, 'inline-flex min-w-0 justify-start', className)}>
        {Icon && <Icon className={chipContentIconClass} />}
        <InlineRenameInput
          value={editing.value}
          onChange={editing.onChange}
          onSubmit={editing.onSubmit}
          onCancel={editing.onCancel}
          disabled={editing.disabled}
        />
      </span>
    )
  }

  const content = (
    <>
      {Icon && <Icon className={chipContentIconClass} />}
      <BreadcrumbLabel ref={labelRef} isOverflowing={isOverflowing} label={label} />
    </>
  )
  /**
   * Interactive crumbs use a plain `<button>` with bare-chip geometry — NEVER
   * the Button component, whose buttonVariants inject rounded-[5px] /
   * justify-center and break chip parity with the static/title crumbs.
   */
  const triggerClassName = cn(chipVariants(), 'group max-w-full min-w-0 justify-start')

  if (onClick) {
    return (
      <>
        <FloatingTooltip label={label} state={tooltipState} />
        <button
          type='button'
          className={cn(triggerClassName, className, drag?.isActive && chipDropTargetSurfaceClass)}
          onClick={onClick}
          onDragOver={drag?.onDragOver}
          onDragLeave={drag?.onDragLeave}
          onDrop={drag?.onDrop}
          {...tooltipHandlers}
        >
          {content}
        </button>
      </>
    )
  }

  return (
    <>
      <FloatingTooltip label={label} state={tooltipState} />
      <span
        className={cn(
          chipGeometryClass,
          'group inline-flex max-w-full min-w-0 cursor-default justify-start',
          className,
          drag?.isActive && chipDropTargetSurfaceClass
        )}
        aria-current={current ? 'page' : undefined}
        onDragOver={drag?.onDragOver}
        onDragLeave={drag?.onDragLeave}
        onDrop={drag?.onDrop}
        {...tooltipHandlers}
      >
        {content}
      </span>
    </>
  )
})

interface BreadcrumbLocationPopoverProps {
  icon: React.ElementType
  breadcrumbs: BreadcrumbItem[]
  className?: string
  veilBoundaryRef: React.RefObject<HTMLDivElement | null>
  drag?: BreadcrumbSegmentProps['drag']
}

/**
 * Grace period before a hover-out dismisses the path popover. Covers the gap
 * the pointer crosses between the trigger and the popover content (and brief
 * jitter at their edges); re-entering either within this window cancels the
 * close. Standard hover-intent close delay — not tied to any navigation timing.
 */
const POPOVER_CLOSE_DELAY_MS = 120

function BreadcrumbLocationPopover({
  icon: Icon,
  breadcrumbs,
  className,
  veilBoundaryRef,
  drag,
}: BreadcrumbLocationPopoverProps) {
  const [open, setOpen] = useState(false)
  const closeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rootBreadcrumb = breadcrumbs[0]

  const cancelScheduledClose = () => {
    if (closeTimeoutRef.current) {
      clearTimeout(closeTimeoutRef.current)
      closeTimeoutRef.current = null
    }
  }

  /**
   * Hover-intent open. Driven only by pointer-/keyboard-enter — never by
   * pointer movement. This is what makes the popover dismiss cleanly on a
   * click-to-navigate: a stationary click fires no enter event, so once
   * {@link navigateAndClose} sets `open` false nothing re-opens it before the
   * route swaps. (A move-driven open would re-fire under the resting cursor and
   * flash the popover/veil back in mid-navigation.)
   */
  const openPopover = () => {
    cancelScheduledClose()
    setOpen(true)
  }

  const scheduleClose = () => {
    cancelScheduledClose()
    closeTimeoutRef.current = setTimeout(() => {
      setOpen(false)
      closeTimeoutRef.current = null
    }, POPOVER_CLOSE_DELAY_MS)
  }

  /**
   * Closes the popover up front, then runs the crumb's handler. Closing first
   * lets the veil fade and the popover play its exit animation instead of
   * snapping away when navigation unmounts the header.
   */
  const navigateAndClose = (onClick?: () => void) => {
    if (!onClick) return
    cancelScheduledClose()
    setOpen(false)
    onClick()
  }

  useEffect(() => {
    return () => {
      if (closeTimeoutRef.current) clearTimeout(closeTimeoutRef.current)
    }
  }, [])

  return (
    <>
      <LocationFocusVeil visible={open} boundaryRef={veilBoundaryRef} />
      <Popover size='md' open={open} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <Chip
            type='button'
            mobileIconOnly
            aria-label={rootBreadcrumb?.label ?? 'Path'}
            aria-expanded={open}
            aria-haspopup='dialog'
            onClick={() => {
              if (isMobileViewport()) {
                openPopover()
                return
              }
              navigateAndClose(rootBreadcrumb?.onClick)
            }}
            onFocus={openPopover}
            onBlur={scheduleClose}
            onPointerEnter={(event) => {
              if (event.pointerType === 'mouse') openPopover()
            }}
            onPointerLeave={(event) => {
              if (event.pointerType === 'mouse') scheduleClose()
            }}
            onDragOver={drag?.onDragOver}
            onDragLeave={drag?.onDragLeave}
            onDrop={drag?.onDrop}
            className={cn(
              'max-w-none',
              open && 'relative z-[var(--z-popover)]',
              className,
              drag?.isActive && chipDropTargetSurfaceClass
            )}
            leftAdornment={
              <span className='relative inline-grid size-4 shrink-0 place-items-center'>
                <Icon className='col-start-1 row-start-1 size-4 text-[var(--text-icon)] opacity-100 blur-none transition-[opacity,filter,transform] duration-200 ease-in-out group-hover:scale-[0.25] group-hover:opacity-0 group-hover:blur-[2px] group-focus-visible:scale-[0.25] group-focus-visible:opacity-0 group-focus-visible:blur-[2px] motion-reduce:transition-none' />
                <ArrowUpLeft className='col-start-1 row-start-1 size-4 scale-[0.25] text-[var(--text-icon)] opacity-0 blur-[2px] transition-[opacity,filter,transform] duration-200 ease-in-out group-hover:scale-100 group-hover:opacity-100 group-hover:blur-none group-focus-visible:scale-100 group-focus-visible:opacity-100 group-focus-visible:blur-none motion-reduce:transition-none' />
              </span>
            }
          >
            {rootBreadcrumb?.label}
          </Chip>
        </PopoverAnchor>
        <PopoverContent
          side='bottom'
          align='start'
          sideOffset={6}
          minWidth={220}
          maxWidth={300}
          maxHeight={420}
          border
          className={POPOVER_ANIMATION_CLASSES}
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse') openPopover()
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse') scheduleClose()
          }}
        >
          <PopoverSection>
            <span className='inline-flex items-center gap-1'>
              <span>Path</span>
              <span className='opacity-70'>/</span>
            </span>
          </PopoverSection>
          <div className='flex flex-col gap-0.5'>
            {breadcrumbs.map((crumb, index) => (
              <BreadcrumbLocationItem
                key={`${crumb.label}-${index}`}
                icon={crumb.icon || (index === 0 ? Icon : undefined)}
                label={crumb.label}
                onClick={crumb.onClick ? () => navigateAndClose(crumb.onClick) : undefined}
                active={index === breadcrumbs.length - 1}
              />
            ))}
          </div>
        </PopoverContent>
      </Popover>
    </>
  )
}

function LocationFocusVeil({
  visible,
  boundaryRef,
}: {
  visible: boolean
  boundaryRef: React.RefObject<HTMLDivElement | null>
}) {
  const [bounds, setBounds] = useState({ top: 0, left: 0 })
  /**
   * Portal-mount gate. The veil must render `null` on BOTH the server render
   * and the first client (hydration) render — branching on
   * `typeof document === 'undefined'` made the two renders diverge, which
   * failed hydration and forced React to regenerate the whole page tree on
   * the client (a visible header flash during load).
   */
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
  }, [])

  useEffect(() => {
    if (!visible) return

    const updateBounds = () => {
      const boundary = boundaryRef.current
      if (!boundary) return

      const rect = boundary.getBoundingClientRect()
      setBounds({ top: rect.top, left: rect.left })
    }

    updateBounds()
    window.addEventListener('resize', updateBounds)
    window.addEventListener('scroll', updateBounds, true)

    return () => {
      window.removeEventListener('resize', updateBounds)
      window.removeEventListener('scroll', updateBounds, true)
    }
  }, [boundaryRef, visible])

  if (!mounted) return null

  return createPortal(
    <div
      aria-hidden='true'
      className={cn(
        'pointer-events-none fixed right-0 bottom-0 z-[calc(var(--z-popover)-1)] bg-[var(--bg)] transition-opacity duration-150 ease-out motion-reduce:transition-none',
        visible ? 'opacity-60' : 'opacity-0'
      )}
      style={{ top: bounds.top, left: bounds.left }}
    />,
    document.body
  )
}

interface BreadcrumbLocationItemProps {
  icon?: React.ElementType
  label: string
  onClick?: () => void
  active: boolean
}

function BreadcrumbLocationItem({
  icon: Icon,
  label,
  onClick,
  active,
}: BreadcrumbLocationItemProps) {
  const labelContent = (
    <>
      <span className='flex size-[18px] shrink-0 items-center justify-center'>
        {Icon ? (
          <Icon className='size-3.5 text-[var(--text-icon)]' />
        ) : (
          <span className='size-1.5 rounded-full bg-[var(--text-muted)]' />
        )}
      </span>
      <OverflowText label={label} className='flex-1 text-left' />
    </>
  )

  if (onClick) {
    return (
      <PopoverItem active={active} onClick={onClick}>
        {labelContent}
      </PopoverItem>
    )
  }

  return (
    <div
      className={cn(
        MENU_STYLES.rowLayout,
        MENU_STYLES.sizes.md.className,
        'text-[var(--text-primary)]',
        active && 'bg-[var(--surface-active)]'
      )}
    >
      {labelContent}
    </div>
  )
}

const BreadcrumbLabel = memo(
  forwardRef<HTMLSpanElement, BreadcrumbLabelProps>(function BreadcrumbLabel(
    { isOverflowing, label },
    ref
  ) {
    return (
      <span
        ref={ref}
        className={cn(
          overflowTextClipClass,
          'text-[var(--text-primary)]',
          isOverflowing && overflowTextFadeClass
        )}
      >
        {label}
      </span>
    )
  })
)

interface BreadcrumbLabelProps {
  isOverflowing: boolean
  label: string
}

function isBreadcrumbTextClipped(
  labelElement: HTMLSpanElement | null,
  triggerElement: HTMLElement
): boolean {
  if (!labelElement) return false

  const labelWidth = labelElement.getBoundingClientRect().width
  const triggerWidth = triggerElement.getBoundingClientRect().width
  const visibleLabelWidth = Math.min(labelWidth, triggerWidth)

  return (
    labelElement.scrollWidth > labelElement.clientWidth + 1 ||
    triggerElement.scrollWidth > triggerElement.clientWidth + 1 ||
    labelElement.scrollWidth > visibleLabelWidth + 1
  )
}
