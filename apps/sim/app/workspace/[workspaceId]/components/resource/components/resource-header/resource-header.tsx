'use client'

import { type DragEvent, forwardRef, Fragment, memo, type ReactNode } from 'react'
import {
  chipDropTargetSurfaceClass,
  chipGeometryClass,
  chipVariants,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  FloatingTooltip,
  overflowTextClipClass,
  overflowTextFadeClass,
  pageHeadingClassName,
  useFloatingTooltip,
  useIsOverflowing,
} from '@sim/emcn'
import { HEADER_ACTION_CLUSTER, PAGE_HEADER_BAR } from '@/components/page-header-bar'
import {
  orderHeaderActions,
  type SettingsAction,
  SettingsActionChip,
} from '@/components/settings/settings-header'
import { countLabel } from '@/lib/core/utils/count-label'
import { InlineRenameInput } from '@/app/workspace/[workspaceId]/components/inline-rename-input'
import { useInResourcePane } from '@/app/workspace/[workspaceId]/components/resource/resource-navigation'
import { useRecordTitle } from '@/hooks/use-record-title'

export interface BreadcrumbEditing {
  isEditing: boolean
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  onCancel: () => void
  /** Read-only while the save is in flight (`useInlineRename`'s `isSaving`). */
  saving?: boolean
}

export interface BreadcrumbItem {
  label: string
  /**
   * The folder this crumb navigates to (`null` is the workspace root). Supplying it makes the
   * crumb a drag destination: hovering it mid-drag walks back up the tree, and releasing files
   * the drag there. Omit on a crumb that is not a folder, such as a trailing detail segment.
   */
  folderId?: string | null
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
  title?: string
  breadcrumbs?: BreadcrumbItem[]
  /**
   * The open record's own commands (Duplicate, Rename, Tags, Share, Security, then Delete), as
   * quiet chips at the right end of the trail's line. Only on a nested page, and only once the
   * record has loaded: a pending leaf (`PENDING_CRUMB_LABEL`) hides them. Commands that work on what the page
   * holds (its make/add actions, Export, Filter, Sort) belong on `Resource.Options` instead.
   */
  trailActions?: SettingsAction[]
  /**
   * The page's view switch (`ChipTabs` or `ChipLink`s), under the header. Every page puts its view
   * tabs here, so the same control sits in the same place everywhere; never in `aside`.
   */
  tabs?: ReactNode
  breadcrumbDrop?: BreadcrumbDropConfig
}

/**
 * The page header every resource page wears: a borderless top lane holding where you are and the
 * commands on that thing. The page's own make/add actions sit at the end of its control bar
 * (`Resource.Options`), never here.
 *
 * A single crumb, or none, is a root page: the lane is empty and a title at the page heading size
 * names the page (on a phone, the top bar names it instead). On a nested page (an open record or
 * folder) there is no title: the lane carries the whole trail, the last crumb names the record
 * (its rename field replaces it in place), and the record's own commands sit at the lane's right
 * end as `trailActions`. Crumbs are plain text; a deep trail keeps its first crumb and its last two
 * and folds the rest into one "…" menu. On a phone the top bar names the record, so the trail
 * keeps its first crumb and the parent, the way back, and folds anything between them.
 */
export const ResourceHeader = memo(function ResourceHeader({
  title,
  breadcrumbs,
  trailActions,
  tabs,
  breadcrumbDrop,
}: ResourceHeaderProps) {
  const hasBreadcrumbs = breadcrumbs != null && breadcrumbs.length > 1
  const leaf = breadcrumbs ? breadcrumbs[breadcrumbs.length - 1] : undefined
  const leafPending = leaf?.label === PENDING_CRUMB_LABEL
  // A page in the chat's resource panel is not what the browser tab is showing.
  const inPane = useInResourcePane()
  useRecordTitle(hasBreadcrumbs && !leafPending && !inPane ? leaf?.label : undefined)
  /**
   * A pending leaf is held back, so the trail lands in one piece once the record is read. On a
   * phone the top bar already names the record, so the trail keeps only the way back, until a
   * rename needs the leaf's field.
   */
  const phoneLeafHidden = leafPending || !leaf?.editing?.isEditing
  const showTrailActions = hasBreadcrumbs && !leafPending && trailActions && trailActions.length > 0

  /**
   * Only a crumb that names a folder is a destination; a trailing detail segment has no
   * `folderId` and stays inert.
   */
  const dragFor = (crumb: BreadcrumbItem, index: number) => {
    const { folderId } = crumb
    if (!breadcrumbDrop || folderId === undefined) return undefined
    return {
      isActive: breadcrumbDrop.activeIndex === index,
      onDragOver: (e: DragEvent<HTMLElement>) => breadcrumbDrop.onDragOver(e, folderId, index),
      onDragLeave: (e: DragEvent<HTMLElement>) => breadcrumbDrop.onDragLeave(e, index),
      onDrop: (e: DragEvent<HTMLElement>) => breadcrumbDrop.onDrop(e, folderId),
    }
  }

  return (
    <div className={cn('flex shrink-0 flex-col', hasBreadcrumbs || tabs ? 'pb-2' : 'pb-6')}>
      <div
        className={cn(
          PAGE_HEADER_BAR,
          'justify-between gap-x-2',
          // A trail shares the control bar's edges: the gutter, with its first crumb and last
          // command pulled out by their padding so their text lands on the page's text edge.
          hasBreadcrumbs && 'md:px-page-inline',
          // A phone's top bar names the page, so a root page's empty bar leaves no blank row.
          !hasBreadcrumbs && 'max-md:hidden'
        )}
      >
        <div
          className={cn(
            'flex min-w-0 flex-1 items-center gap-1 overflow-hidden',
            hasBreadcrumbs && '-ml-2'
          )}
        >
          {hasBreadcrumbs && (
            <>
              {/* Both trails render, and CSS shows the one that fits, so a phone's trail never
                  swaps in after hydration; the hidden one is display:none, out of reach. */}
              <BreadcrumbTrail
                breadcrumbs={breadcrumbs}
                leafHidden={leafPending}
                keepLast={2}
                minFolded={2}
                dragFor={dragFor}
                className='max-md:hidden'
              />
              <BreadcrumbTrail
                breadcrumbs={breadcrumbs}
                leafHidden={phoneLeafHidden}
                keepLast={1}
                minFolded={1}
                dragFor={dragFor}
                className='md:hidden'
              />
            </>
          )}
        </div>
        <div
          className={cn(
            HEADER_ACTION_CLUSTER,
            'ml-auto max-w-full shrink-0',
            showTrailActions && 'md:-mr-2'
          )}
        >
          {showTrailActions &&
            orderHeaderActions(trailActions).map(({ action }) => (
              <SettingsActionChip key={action.id ?? action.label} action={action} mobileIconOnly />
            ))}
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
 * The label a page passes for a crumb whose record is still loading. As the leaf, the lane shows
 * the ancestors only, with no leaf and no record commands, until the read lands.
 */
export const PENDING_CRUMB_LABEL = '…'

interface BreadcrumbTrailProps {
  breadcrumbs: BreadcrumbItem[]
  /** Leaves the leaf out: while it is pending, or on a phone whose top bar already names it. */
  leafHidden: boolean
  keepLast: number
  minFolded: number
  /** Makes a crumb a drag destination; omit where nothing is dragged onto the trail. */
  dragFor?: (crumb: BreadcrumbItem, index: number) => BreadcrumbSegmentProps['drag']
  className: string
}

/** One "Location" trail: the crumbs separated by `/`, a deep middle folded into one "…" menu. */
export function BreadcrumbTrail({
  breadcrumbs,
  leafHidden,
  keepLast,
  minFolded,
  dragFor,
  className,
}: BreadcrumbTrailProps) {
  const trail = leafHidden ? breadcrumbs.slice(0, -1) : breadcrumbs
  return (
    <nav aria-label='Location' className={cn('flex min-w-0 items-center gap-0.5', className)}>
      {trailEntries(trail, keepLast, minFolded).map((entry, i) => {
        const separator = i > 0 && (
          <span className='shrink-0 text-sm text-[var(--text-icon)] select-none'>/</span>
        )
        if (entry.kind === 'more') {
          return (
            <Fragment key='more'>
              {separator}
              <BreadcrumbMoreMenu hidden={entry.hidden} />
            </Fragment>
          )
        }
        const { crumb, index } = entry
        const isLeaf = !leafHidden && index === trail.length - 1
        return (
          <Fragment key={`${crumb.label}-${index}`}>
            {separator}
            <BreadcrumbSegment
              label={crumb.label}
              onClick={isLeaf ? undefined : crumb.onClick}
              editing={crumb.editing}
              current={isLeaf}
              className={
                index === 0 ? 'shrink-0' : 'max-w-[min(20rem,40vw)] min-w-0 flex-[0_1_auto]'
              }
              drag={dragFor?.(crumb, index)}
            />
          </Fragment>
        )
      })}
    </nav>
  )
}

type TrailEntry =
  | { kind: 'crumb'; crumb: BreadcrumbItem; index: number }
  | { kind: 'more'; hidden: BreadcrumbItem[] }

/**
 * Keeps the first crumb and the last `keepLast`, folding the crumbs between them into one "…"
 * entry once there are at least `minFolded` of them, so a path of any depth fits the lane on one
 * line. On a wide lane folding a single crumb saves nothing; on a phone it does.
 */
function trailEntries(trail: BreadcrumbItem[], keepLast: number, minFolded: number): TrailEntry[] {
  const crumbs = trail.map((crumb, index): TrailEntry => ({ kind: 'crumb', crumb, index }))
  if (trail.length - 1 - keepLast < minFolded) return crumbs
  return [
    crumbs[0],
    { kind: 'more', hidden: trail.slice(1, trail.length - keepLast) },
    ...crumbs.slice(trail.length - keepLast),
  ]
}

/** The folded middle of a deep trail: a "…" crumb opening the hidden locations, root first. */
function BreadcrumbMoreMenu({ hidden }: { hidden: BreadcrumbItem[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type='button'
          aria-label={countLabel(hidden.length, 'more location')}
          className={cn(chipVariants({ iconOnly: true }), 'shrink-0')}
        >
          …
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='start' width='menu'>
        {hidden.map((crumb, index) => (
          <DropdownMenuItem
            key={`${crumb.label}-${index}`}
            disabled={!crumb.onClick}
            onSelect={crumb.onClick}
          >
            {crumb.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** `text-nowrap` after `truncate`: the heading's `text-balance` would otherwise wrap the title. */
const TITLE_TEXT_CLASS = cn(pageHeadingClassName, 'min-w-0 truncate text-nowrap')

interface BreadcrumbSegmentProps {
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
        <InlineRenameInput
          value={editing.value}
          onChange={editing.onChange}
          onSubmit={editing.onSubmit}
          onCancel={editing.onCancel}
          saving={editing.saving}
        />
      </span>
    )
  }

  const content = <BreadcrumbLabel ref={labelRef} isOverflowing={isOverflowing} label={label} />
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
