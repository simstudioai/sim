'use client'

import {
  createContext,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Chip,
  chipFieldSurfaceClass,
  chipFieldTextClass,
  chipGeometryClass,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  focusRingOutsetClass,
  isImeKeyEvent,
  ListFilter,
  Popover,
  POPOVER_ANIMATION_CLASSES,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
  Search,
  X,
} from '@sim/emcn'
import {
  orderHeaderActions,
  type SettingsAction,
  SettingsActionChip,
} from '@/components/settings/settings-header'
import { countLabel } from '@/lib/core/utils/count-label'
import { FloatingOverflowText } from '@/app/workspace/[workspaceId]/components/resource/components/floating-overflow-text'
import { SelectionHostContext } from '@/app/workspace/[workspaceId]/components/resource/components/selection-actions'

const SEARCH_ICON = (
  <Search className='pointer-events-none size-4 shrink-0 text-[var(--text-icon)]' />
)

const RESOURCE_MENU_EDGE_OFFSET = 6

/**
 * Section heading inside a filter popover ("File Type", "Owner", …). One constant so every
 * resource list labels its filter sections identically — muted at the field-title size, per
 * the label role in `sim-styling.md`.
 */
export const FILTER_SECTION_LABEL_CLASS = 'text-[var(--text-muted)] text-sm'

/**
 * How many rows the page's list shows, published by `Resource.Table` so the bar can announce what
 * a search found. `null` while the count is unknown: loading, or more pages still to load.
 */
export const ResourceResultCountContext = createContext<number | null>(null)

type SortDirection = 'asc' | 'desc'

export interface ColumnOption {
  id: string
  label: string
  icon?: React.ElementType
}

export interface SortConfig {
  options: readonly ColumnOption[]
  active: { column: string; direction: SortDirection } | null
  onSort: (column: string, direction: SortDirection) => void
  onClear?: () => void
  keepOpenOnSelect?: boolean
}

/** An applied-filter chip: `onRemove` draws a × and removes its rule; `onOpen` opens the filter panel. */
export type FilterTag =
  { label: string; onRemove: () => void } | { label: string; onOpen: () => void }

export interface SearchConfig {
  value: string
  maxLength?: number
  onChange: (value: string) => void
  placeholder?: string
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void
  onClearAll?: () => void
}

/**
 * The Filter control has two shapes, picked by `mode`:
 * - `popover` (default): list pages pass the filter controls as `content`; the
 *   button opens them in a popover. `active` highlights the button.
 * - `toggle`: detail views (e.g. the table editor) that render their filter as a
 *   separate panel toggle the button instead of opening a popover.
 */
type FilterConfig =
  | { mode?: 'popover'; content: ReactNode; active?: boolean }
  | { mode: 'toggle'; active: boolean; onToggle: () => void }

interface ResourceOptionsProps {
  search?: SearchConfig
  sort?: SortConfig
  filter?: FilterConfig
  filterTags?: FilterTag[]
  /**
   * Lightweight control rendered immediately to the LEFT of the filter/sort
   * cluster, forming one group with it — e.g. the knowledge view's
   * connected-source badges, or the table's presence avatars, import progress and
   * views menu. With a search the group is pushed right (opposite the search);
   * without one the aside leads the bar and Filter and Sort sit on the right, as on
   * every list page. Keep it to badges, status widgets and view controls; actions
   * belong in `trailing` or `actions`.
   */
  aside?: ReactNode
  /**
   * Mirror of {@link aside} on the other side: rendered immediately to the RIGHT
   * of the filter/sort cluster and still grouped with it — e.g. the table editor's
   * Columns menu, which reads as the last item in the Filter/Sort/Columns row.
   */
  asideEnd?: ReactNode
  /**
   * The selection's commands (`ResourceSelectionActions`). While rows are picked they take the
   * place of `actions`, which stay laid out but hidden, so the bar keeps its rows and nothing moves
   * unless the selection is the wider of the two; clearing the selection brings the actions back.
   * A bar with no actions puts them in their own group left of the filters and sort.
   */
  selection?: ReactNode
  /**
   * Control pinned to the far RIGHT of the bar, opposite the filter/sort cluster —
   * e.g. the table editor's Stop all and Export, or a file's Download. Unlike
   * `aside` it is a real action, so it is separated from the menu group rather
   * than joined to it.
   */
  trailing?: ReactNode
  /**
   * The page's actions on what it holds (New table, Upload, Import CSV, Run all, …), as quiet
   * chips at the bar's right end after `trailing`, the main action last and a destructive one
   * after it. The record's own commands (Rename, Share, Delete) sit on the header's trail instead.
   */
  actions?: SettingsAction[]
  /**
   * Holds the bar still but unusable while the record it works on is still being read, so it
   * paints from the first frame without acting on nothing.
   */
  inert?: boolean
}

export const ResourceOptions = memo(function ResourceOptions({
  search,
  sort,
  filter,
  filterTags,
  aside,
  asideEnd,
  selection,
  trailing,
  actions,
  inert = false,
}: ResourceOptionsProps) {
  /**
   * Coordinates the Filter popover and Sort menu as a single menu bar: clicking
   * one while the other is open switches to it in a single click. Functional
   * updates make the close→open ordering race-proof, so whichever menu the click
   * targets wins regardless of which `onOpenChange` fires first.
   */
  const [openMenu, setOpenMenu] = useState<'filter' | 'sort' | null>(null)
  const [selectionStatus, setSelectionStatus] = useState<HTMLSpanElement | null>(null)
  const resultCount = useContext(ResourceResultCountContext)
  const barRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const [focusOrphaned, setFocusOrphaned] = useState(false)
  const onFocusOrphaned = useCallback(() => setFocusOrphaned(true), [])
  const selectionHost = useMemo(
    () => ({ statusRegion: selectionStatus, onFocusOrphaned }),
    [selectionStatus, onFocusOrphaned]
  )
  /**
   * The selection left with focus inside it (Escape, a bulk delete): the list's select-all box
   * takes it, or the page's first action where the selection stood.
   */
  useEffect(() => {
    if (!focusOrphaned) return
    setFocusOrphaned(false)
    if (document.activeElement && document.activeElement !== document.body) return
    const target =
      barRef.current?.parentElement?.querySelector<HTMLElement>(
        '[role="columnheader"] [aria-label="Select all"]:not(:disabled)'
      ) ?? actionsRef.current?.querySelector<HTMLElement>('button:not(:disabled), a[href]')
    target?.focus()
  }, [focusOrphaned])

  const popoverFilter = filter && filter.mode !== 'toggle' ? filter : null

  const sortChip =
    sort?.active && sort.onClear
      ? { options: sort.options, active: sort.active, onClear: sort.onClear }
      : null
  const hasChips = Boolean(filterTags?.length) || sortChip !== null
  const hasActions = Boolean(actions?.length)
  const hasEnd = Boolean(trailing) || hasActions
  const hasContent =
    search || sort || filter || aside || asideEnd || selection || hasEnd || hasChips
  if (!hasContent) return null
  const hasMenus = Boolean(aside) || Boolean(filter) || Boolean(sort) || Boolean(asideEnd)
  /** With no search to push them over, Filter and Sort still sit on the right, the aside left. */
  const menusRight = !search && (Boolean(filter) || Boolean(sort))
  const searchStatus =
    search?.value.trim() && resultCount !== null
      ? resultCount === 0
        ? 'No results'
        : countLabel(resultCount, 'result')
      : ''

  return (
    <div
      ref={barRef}
      inert={inert}
      className='@container/toolbar shrink-0 px-4 pb-4 first:pt-2.5 md:px-page-inline'
    >
      {/* Mounted before anything is announced, as a region that mounts holding text often isn't
        read. The selection's count and a search's result count each have their own, so a change
        to one never repeats the other. */}
      {selection && <span ref={setSelectionStatus} role='status' className='sr-only' />}
      {search && (
        <span role='status' className='sr-only'>
          {searchStatus}
        </span>
      )}
      <SelectionHostContext value={selectionHost}>
        <div className='flex flex-wrap items-center gap-x-2 gap-y-2'>
          {/* One wrap rule on a narrow bar: the search keeps Filter, Sort and the page's actions
            (icon faces there) on its row; a trailing status, a selection and an aside wrap to the
            rows below, so the field keeps its placeholder and the filters sit in one place on
            every page. A wide bar stays one row while its groups fit beside the search's floor,
            then the trailing groups wrap. */}
          {search && <SearchSection search={search} />}
          {/* What is applied leads the bar, after the search. A rule chip removes its rule; the
            compound chip opens the filter panel. */}
          {hasChips && (
            <div
              className={cn(
                'flex min-w-0 flex-wrap items-center gap-1 @4xl/toolbar:flex-nowrap',
                search && '@max-4xl/toolbar:order-last @max-4xl/toolbar:basis-full'
              )}
            >
              {filterTags?.map((tag) =>
                'onRemove' in tag ? (
                  <Chip
                    key={tag.label}
                    rightIcon={X}
                    onClick={tag.onRemove}
                    className='max-md:max-w-full'
                  >
                    {tag.label}
                  </Chip>
                ) : (
                  <Chip key={tag.label} onClick={tag.onOpen} className='max-md:max-w-full'>
                    {tag.label}
                  </Chip>
                )
              )}
              {sortChip && <SortChip {...sortChip} />}
            </div>
          )}
          {/* A bar with page actions shows the selection in their place, in the end group. Without
            them, a narrow bar with a search puts it on its own row, pulled out by the count's
            padding so the count starts on the search's edge, as the aside does below. */}
          {selection && !hasActions && (
            <div
              className={cn(
                'flex min-w-0 items-center empty:hidden @4xl/toolbar:shrink-0',
                search &&
                  '@max-lg/toolbar:order-last @max-lg/toolbar:-ml-2 @max-lg/toolbar:basis-full'
              )}
            >
              {selection}
            </div>
          )}
          {/* `ml-auto` moves to the end group when present, so with a search only the trailing
            controls and actions are pushed to the far edge; without one Filter and Sort take it
            and the end group follows them. The last chip outsets its padding so its label, or its
            icon on a narrow bar, ends on the table's edge with the rows' ⋯. */}
          {hasMenus && (
            <div
              className={cn(
                'flex min-w-0 flex-wrap items-center gap-1.5 @4xl/toolbar:shrink-0 @4xl/toolbar:flex-nowrap',
                search && '@max-4xl/toolbar:contents',
                search && !hasEnd && 'ml-auto',
                menusRight && 'grow',
                !hasEnd && 'md:-mr-2'
              )}
            >
              {aside && (
                // `empty:hidden`: a status widget that renders nothing (no imports running) leaves
                // no blank row on a narrow bar.
                <div
                  className={cn(
                    'flex min-w-0 flex-wrap items-center gap-1.5 empty:hidden @4xl/toolbar:flex-nowrap',
                    // On its own row its first chip's label lands on the search's edge. On a
                    // phone it stays directly under the search, above the actions' row.
                    search &&
                      '@max-4xl/toolbar:order-last @max-4xl/toolbar:-ml-2 @max-4xl/toolbar:basis-full @max-lg/toolbar:order-1'
                  )}
                >
                  {aside}
                </div>
              )}
              {/* `empty:hidden`: with no Filter or Sort, a host's own controls (a file's Find) start
                the bar on its edge rather than one gap in. Below @4xl a search makes the group
                around this `contents`, so its outset is lost; this box then ends the search row
                and outsets itself (a narrow bar moves the end group to its own row). */}
              <div
                className={cn(
                  'flex min-w-0 flex-wrap items-center gap-1 empty:hidden @4xl/toolbar:flex-nowrap',
                  search &&
                    !asideEnd &&
                    (trailing
                      ? 'md:@max-lg/toolbar:-mr-2'
                      : !hasEnd && 'md:@max-4xl/toolbar:-mr-2'),
                  menusRight && 'ml-auto'
                )}
              >
                {filter?.mode === 'toggle' ? (
                  <Chip
                    active={filter.active}
                    leftIcon={ListFilter}
                    mobileIconOnly
                    onClick={filter.onToggle}
                  >
                    Filter
                  </Chip>
                ) : popoverFilter ? (
                  <Popover
                    open={openMenu === 'filter'}
                    onOpenChange={(open) =>
                      setOpenMenu((current) =>
                        open ? 'filter' : current === 'filter' ? null : current
                      )
                    }
                  >
                    <PopoverAnchor asChild>
                      <div className='flex shrink-0 items-center gap-1'>
                        <PopoverTrigger asChild>
                          <Chip active={popoverFilter.active} leftIcon={ListFilter} mobileIconOnly>
                            Filter
                          </Chip>
                        </PopoverTrigger>
                        {sort && (
                          <SortDropdown
                            config={sort}
                            open={openMenu === 'sort'}
                            onOpenChange={(open) =>
                              setOpenMenu((current) =>
                                open ? 'sort' : current === 'sort' ? null : current
                              )
                            }
                          />
                        )}
                      </div>
                    </PopoverAnchor>
                    <PopoverContent
                      appearance='panel'
                      align='end'
                      alignOffset={RESOURCE_MENU_EDGE_OFFSET}
                      collisionPadding={6}
                      sideOffset={6}
                      className={POPOVER_ANIMATION_CLASSES}
                    >
                      {popoverFilter.content}
                    </PopoverContent>
                  </Popover>
                ) : null}
                {sort && !popoverFilter && <SortDropdown config={sort} />}
              </div>
              {asideEnd}
            </div>
          )}
          {hasEnd && (
            <div
              className={cn(
                'flex shrink-0 items-center gap-1 md:-mr-2',
                !menusRight && 'ml-auto',
                search &&
                  (trailing
                    ? '@max-lg/toolbar:order-2 @max-lg/toolbar:basis-full @max-lg/toolbar:justify-end'
                    : '@max-lg/toolbar:has-[[data-selection]>*]:order-2 @max-lg/toolbar:has-[[data-selection]>*]:basis-full @max-lg/toolbar:has-[[data-selection]>*]:justify-end')
              )}
            >
              {trailing}
              {/* The selection and the actions share one grid cell, so picking rows moves nothing
                while the selection is no wider than the actions. A selection with content hides
                the actions (`invisible` also takes them out of the tab order). */}
              {hasActions && (
                <div className='group/actions grid items-center'>
                  {selection && (
                    <div
                      data-selection=''
                      className='col-start-1 row-start-1 flex min-w-0 items-center justify-self-end empty:hidden'
                    >
                      {selection}
                    </div>
                  )}
                  <div
                    ref={actionsRef}
                    className='col-start-1 row-start-1 flex items-center gap-1 justify-self-end group-has-[[data-selection]>*]/actions:invisible'
                  >
                    {orderHeaderActions(actions).map(({ action }) => (
                      <SettingsActionChip
                        key={action.id ?? action.label}
                        action={action}
                        mobileIconOnly
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </SelectionHostContext>
    </div>
  )
})

interface SearchSectionProps {
  search: SearchConfig
}

const SearchSection = memo(function SearchSection({ search }: SearchSectionProps) {
  const clearSearch = search.onClearAll ?? (() => search.onChange(''))
  // The box keeps its content's minimum, the input's `min-w-20` (`w-0` keeps the input's native
  // width out of it), so a crowded bar wraps its other groups rather than drawing them over the field.
  return (
    <div
      className={cn(
        'flex flex-1 max-md:pointer-coarse:min-h-11',
        chipGeometryClass,
        chipFieldSurfaceClass
      )}
    >
      {SEARCH_ICON}
      <input
        type='text'
        value={search.value}
        maxLength={search.maxLength}
        onChange={(e) => search.onChange(e.target.value)}
        onKeyDown={(event) => {
          // Escape as in `SearchField`: clears a typed term, then leaves the empty field.
          const preventedBefore = event.defaultPrevented
          search.onKeyDown?.(event)
          const callerPrevented = !preventedBefore && event.defaultPrevented
          if (callerPrevented || event.key !== 'Escape' || isImeKeyEvent(event)) return
          // The key is spent here, so page-level Escape handlers (closing a details panel) skip it.
          event.preventDefault()
          if (!search.value) {
            event.currentTarget.blur()
            return
          }
          clearSearch()
        }}
        placeholder={search.placeholder ?? 'Search…'}
        className={cn(chipFieldTextClass, 'w-0 min-w-20 flex-1 bg-transparent')}
      />
      {search.value ? (
        <button
          type='button'
          aria-label='Clear search'
          className={cn(
            'relative mr-0.5 flex size-3.5 shrink-0 items-center justify-center text-[var(--text-muted)] transition-colors before:absolute before:-inset-1.25 before:content-[""] max-md:size-11 max-md:before:hidden hover-hover:text-[var(--text-primary)]',
            focusRingOutsetClass
          )}
          onClick={clearSearch}
        >
          <X className='size-3.5' />
        </button>
      ) : null}
    </div>
  )
})

interface SortChipProps {
  options: SortConfig['options']
  active: NonNullable<SortConfig['active']>
  onClear: () => void
}

/** The applied sort as a chip: its column and direction; pressing it clears the sort. */
function SortChip({ options, active, onClear }: SortChipProps) {
  const label = options.find((option) => option.id === active.column)?.label ?? active.column
  return (
    <Chip
      leftIcon={active.direction === 'asc' ? ArrowUp : ArrowDown}
      rightIcon={X}
      onClick={onClear}
      aria-label={`Clear sort by ${label}`}
      className='max-md:max-w-full'
    >
      {label}
    </Chip>
  )
}

interface SortDropdownProps {
  config: SortConfig
  /** Controlled open state — omit for standalone (uncontrolled) usage. */
  open?: boolean
  /** Controlled open-change handler, paired with {@link SortDropdownProps.open}. */
  onOpenChange?: (open: boolean) => void
  /** The trigger ends its row: its label sits on the content edge and its hover pill reaches past. */
  edge?: 'end'
}

export const SortDropdown = memo(function SortDropdown({
  config,
  open,
  onOpenChange,
  edge,
}: SortDropdownProps) {
  const { options, active, onSort, onClear, keepOpenOnSelect = false } = config

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Chip active={Boolean(active)} leftIcon={ArrowUpDown} mobileIconOnly edge={edge}>
          Sort
        </Chip>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align='end'
        alignOffset={RESOURCE_MENU_EDGE_OFFSET}
        width='menu'
        className='max-h-[var(--radix-dropdown-menu-content-available-height,400px)]'
      >
        {active && onClear && (
          <>
            <DropdownMenuItem
              onSelect={(event) => {
                if (keepOpenOnSelect) event.preventDefault()
                onClear()
              }}
            >
              <X />
              Clear sort
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {options.map((option) => {
          const isActive = active?.column === option.id
          const Icon = option.icon
          const DirectionIcon = isActive ? (active.direction === 'asc' ? ArrowUp : ArrowDown) : null

          return (
            <DropdownMenuItem
              key={option.id}
              onSelect={(event) => {
                if (keepOpenOnSelect) event.preventDefault()
                if (isActive) {
                  onSort(option.id, active.direction === 'asc' ? 'desc' : 'asc')
                } else {
                  onSort(option.id, 'desc')
                }
              }}
            >
              {Icon && <Icon />}
              <FloatingOverflowText label={option.label} className='block' />
              {DirectionIcon && (
                <DirectionIcon className='ml-auto size-4 text-[var(--text-icon)]' />
              )}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
})
