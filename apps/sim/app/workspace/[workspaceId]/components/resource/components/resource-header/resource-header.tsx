'use client'

import {
  type ComponentType,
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
  ChipChevronDown,
  chipContentIconClass,
  chipDropTargetSurfaceClass,
  chipGeometryClass,
  chipVariants,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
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
import { orderHeaderActions, SettingsActionChip } from '@/components/settings/settings-header'
import { InlineRenameInput } from '@/app/workspace/[workspaceId]/components/inline-rename-input'
import { isMobileViewport } from '@/hooks/use-is-mobile'

export interface DropdownOption {
  label: string
  icon?: React.ElementType
  onClick: () => void
  disabled?: boolean
}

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
  dropdownItems?: DropdownOption[]
  editing?: BreadcrumbEditing
  /**
   * Marks a non-navigable trailing crumb (e.g. "New Chunk", "Loading...") so the
   * header sizes it as the terminal segment rather than the current resource.
   */
  terminal?: boolean
}

/**
 * The single, strict contract for a top-right header action. Every action renders
 * as a {@link Chip} — consumers describe intent through these fields and nothing
 * else, so the action row looks identical on every page and cannot drift. Omit
 * `variant` for the default chip; use `primary`/`destructive` for emphasis. Express
 * a selected/toggle state with `active` (e.g. the Logs/Dashboard view toggle).
 */
export interface ResourceAction {
  /**
   * Stable render identity, and the action's slot in the row. `'delete'` and
   * `'discard'` are ordered by {@link orderHeaderActions} rather than by where the
   * caller listed them; any other id is just a key. Falls back to `text`, which
   * remounts the chip whenever the label flips (Delete → Deleting...).
   */
  id?: string
  icon?: ComponentType<{ className?: string }>
  text: string
  variant?: 'primary' | 'destructive'
  active?: boolean
  onSelect: () => void
  /** Runs on hover or focus, to start loading what `onSelect` opens before the press. */
  onPrefetch?: () => void
  disabled?: boolean
  tooltip?: string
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
  /** Strict top-right action chips. List pages use ONLY this. */
  actions?: ResourceAction[]
  /**
   * Supplementary right-aligned content rendered before `actions` — custom
   * widgets that cannot collapse into the strict {@link ResourceAction} chip
   * contract, e.g. the table editor's run/stop control, an import-progress
   * menu, or a create dropdown. Anything that fits the chip contract belongs
   * in `actions`; never stuff primary actions in here.
   */
  aside?: ReactNode
  breadcrumbDrop?: BreadcrumbDropConfig
}

/**
 * The page header every resource page wears, on Paper's page geometry: a borderless top lane
 * (the path back on the left, the action chips on the right, as on settings), then the page
 * title at the page heading size on the content gutter.
 *
 * A single crumb, or none, is a root page: the lane holds only the actions and the title names
 * the page. On a nested page the lane carries every ancestor crumb (the first one opens the path
 * popover) and the title is the last crumb, so its rename field and its menu live on the title.
 */
export const ResourceHeader = memo(function ResourceHeader({
  icon: Icon,
  title,
  breadcrumbs,
  actions,
  aside,
  breadcrumbDrop,
}: ResourceHeaderProps) {
  const headerRef = useRef<HTMLDivElement>(null)
  const hasBreadcrumbs = breadcrumbs != null && breadcrumbs.length > 1
  const ancestors = hasBreadcrumbs ? breadcrumbs.slice(0, -1) : []
  const leaf = breadcrumbs ? breadcrumbs[breadcrumbs.length - 1] : undefined
  /** With a path popover on the first crumb, a phone shows only it and the parent. */
  const collapseMiddleOnMobile = (ancestors[0]?.icon ?? Icon) != null
  const hasActions = Boolean(aside) || (actions != null && actions.length > 0)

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
    <div ref={headerRef} className='flex shrink-0 flex-col pb-6'>
      <div className={cn(PAGE_HEADER_BAR, 'justify-between gap-x-2')}>
        <div className='flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden'>
          {ancestors.map((crumb, i) => {
            const LocationIcon = i === 0 ? (crumb.icon ?? Icon) : undefined
            const hideOnMobile = collapseMiddleOnMobile && i > 0 && i < ancestors.length - 1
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
                    breadcrumbs={breadcrumbs ?? []}
                    className={segmentClassName}
                    veilBoundaryRef={headerRef}
                    drag={crumbDrag}
                  />
                ) : (
                  <BreadcrumbSegment
                    icon={crumb.icon}
                    label={crumb.label}
                    onClick={crumb.onClick}
                    dropdownItems={crumb.dropdownItems}
                    editing={crumb.editing}
                    className={segmentClassName}
                    drag={crumbDrag}
                  />
                )}
              </Fragment>
            )
          })}
        </div>
        <div className={cn(HEADER_ACTION_CLUSTER, 'ml-auto max-w-full shrink-0')}>
          {hasActions && (
            <>
              {aside}
              {orderHeaderActions(actions).map(({ action }) => (
                <SettingsActionChip key={action.id ?? action.text} action={action} mobileIconOnly />
              ))}
            </>
          )}
        </div>
      </div>
      <div className='flex h-8 min-w-0 items-center px-4 md:px-page-inline'>
        {hasBreadcrumbs && leaf ? (
          <ResourceTitle
            label={leaf.label === PENDING_LEAF_LABEL ? '' : leaf.label}
            onClick={leaf.onClick}
            dropdownItems={leaf.dropdownItems}
            editing={leaf.editing}
            drag={dragFor(leaf, breadcrumbs.length - 1)}
          />
        ) : (
          <ResourceTitle label={title ?? leaf?.label ?? ''} />
        )}
      </div>
    </div>
  )
})

/**
 * The leaf a page passes while its name is still loading. The lane keeps its height and the title
 * stays blank, rather than a lone ellipsis at heading size.
 */
const PENDING_LEAF_LABEL = '…'

const TITLE_TEXT_CLASS = cn(pageHeadingClassName, 'min-w-0 truncate')

interface ResourceTitleProps {
  label: string
  onClick?: () => void
  dropdownItems?: DropdownOption[]
  editing?: BreadcrumbEditing
  drag?: BreadcrumbSegmentProps['drag']
}

/**
 * The page title. Static on a root page; on a nested page the leaf crumb's menu opens from it and
 * its rename field replaces it in place, at the same size, so the title never jumps.
 */
function ResourceTitle({ label, onClick, dropdownItems, editing, drag }: ResourceTitleProps) {
  const dragHandlers = {
    onDragOver: drag?.onDragOver,
    onDragLeave: drag?.onDragLeave,
    onDrop: drag?.onDrop,
  }

  if (editing?.isEditing) {
    return (
      <span className='flex min-w-0 flex-1 items-center'>
        <InlineRenameInput
          value={editing.value}
          onChange={editing.onChange}
          onSubmit={editing.onSubmit}
          onCancel={editing.onCancel}
          disabled={editing.disabled}
          className={pageHeadingClassName}
        />
      </span>
    )
  }

  const interactiveClassName = cn(
    chipVariants(),
    '-mx-2 h-8 max-w-full min-w-0 justify-start gap-1',
    drag?.isActive && chipDropTargetSurfaceClass
  )

  if (dropdownItems && dropdownItems.length > 0) {
    return (
      <DropdownMenu>
        <h1 className='flex min-w-0'>
          <DropdownMenuTrigger asChild>
            <button type='button' className={interactiveClassName} {...dragHandlers}>
              <span className={TITLE_TEXT_CLASS}>{label}</span>
              <ChipChevronDown />
            </button>
          </DropdownMenuTrigger>
        </h1>
        <DropdownMenuContent align='start'>
          {dropdownItems.map((item) => {
            const ItemIcon = item.icon
            return (
              <DropdownMenuItem key={item.label} onClick={item.onClick} disabled={item.disabled}>
                {ItemIcon && <ItemIcon />}
                {item.label}
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  if (onClick) {
    return (
      <h1 className='flex min-w-0'>
        <button type='button' className={interactiveClassName} onClick={onClick} {...dragHandlers}>
          <span className={TITLE_TEXT_CLASS}>{label}</span>
        </button>
      </h1>
    )
  }

  return (
    <h1
      className={cn(TITLE_TEXT_CLASS, drag?.isActive && chipDropTargetSurfaceClass)}
      {...dragHandlers}
    >
      {label}
    </h1>
  )
}

interface BreadcrumbSegmentProps {
  icon?: React.ElementType
  label: string
  onClick?: () => void
  dropdownItems?: DropdownOption[]
  editing?: BreadcrumbEditing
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
  dropdownItems,
  editing,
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

  if (dropdownItems && dropdownItems.length > 0) {
    return (
      <>
        <DropdownMenu>
          <FloatingTooltip label={label} state={tooltipState} />
          <DropdownMenuTrigger asChild>
            <button
              type='button'
              className={cn(
                triggerClassName,
                className,
                drag?.isActive && chipDropTargetSurfaceClass
              )}
              onDragOver={drag?.onDragOver}
              onDragLeave={drag?.onDragLeave}
              onDrop={drag?.onDrop}
              {...tooltipHandlers}
            >
              {content}
              <ChipChevronDown className='ml-auto' />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='start'>
            {dropdownItems.map((item) => {
              const ItemIcon = item.icon
              return (
                <DropdownMenuItem key={item.label} onClick={item.onClick} disabled={item.disabled}>
                  {ItemIcon && <ItemIcon className='size-[14px]' />}
                  {item.label}
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    )
  }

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
              <span className='relative inline-grid size-[16px] shrink-0 place-items-center'>
                <Icon className='col-start-1 row-start-1 size-[16px] text-[var(--text-icon)] opacity-100 blur-none transition-[opacity,filter,transform] duration-200 ease-in-out group-hover:scale-[0.25] group-hover:opacity-0 group-hover:blur-[2px] group-focus-visible:scale-[0.25] group-focus-visible:opacity-0 group-focus-visible:blur-[2px] motion-reduce:transition-none' />
                <ArrowUpLeft className='col-start-1 row-start-1 size-[16px] scale-[0.25] text-[var(--text-icon)] opacity-0 blur-[2px] transition-[opacity,filter,transform] duration-200 ease-in-out group-hover:scale-100 group-hover:opacity-100 group-hover:blur-none group-focus-visible:scale-100 group-focus-visible:opacity-100 group-focus-visible:blur-none motion-reduce:transition-none' />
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
          <Icon className='size-[14px] text-[var(--text-icon)]' />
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
        'text-[var(--text-body)]',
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
          'text-[var(--text-body)]',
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
