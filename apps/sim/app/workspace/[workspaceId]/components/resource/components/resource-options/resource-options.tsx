'use client'

import { memo, type ReactNode, useState } from 'react'
import * as PopoverPrimitive from '@radix-ui/react-popover'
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
  ListFilter,
  MENU_STYLES,
  OverlayPresence,
  POPOVER_ANIMATION_CLASSES,
  Search,
  X,
} from '@sim/emcn'
import {
  orderHeaderActions,
  type SettingsAction,
  SettingsActionChip,
} from '@/components/settings/settings-header'
import { FloatingOverflowText } from '@/app/workspace/[workspaceId]/components/resource/components/floating-overflow-text'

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

type SortDirection = 'asc' | 'desc'

export interface ColumnOption {
  id: string
  label: string
  type?: string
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

interface SearchTag {
  label: string
  value: string
  onRemove: () => void
}

export interface SearchConfig {
  value: string
  maxLength?: number
  onChange: (value: string) => void
  placeholder?: string
  inputRef?: React.RefObject<HTMLInputElement | null>
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void
  onFocus?: () => void
  onBlur?: () => void
  tags?: SearchTag[]
  highlightedTagIndex?: number | null
  onClearAll?: () => void
  dropdown?: ReactNode
  dropdownRef?: React.RefObject<HTMLDivElement | null>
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
   * without one it stays left-aligned (the table editor). Keep it to badges,
   * status widgets and view controls; actions belong in `trailing` or `actions`.
   */
  aside?: ReactNode
  /**
   * Mirror of {@link aside} on the other side: rendered immediately to the RIGHT
   * of the filter/sort cluster and still grouped with it — e.g. the table editor's
   * Columns menu, which reads as the last item in the Filter/Sort/Columns row.
   */
  asideEnd?: ReactNode
  /**
   * The selection's commands (`ResourceSelectionActions`), in their own group left of the filters
   * and sort. It takes no room while nothing is selected, so the filters never move as rows are
   * picked.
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

  const isToggleFilter = filter?.mode === 'toggle'
  const popoverFilter = filter && filter.mode !== 'toggle' ? filter : null

  const sortChip = sort?.active && sort.onClear ? sort : null
  const hasChips = Boolean(filterTags?.length) || sortChip !== null
  const hasEnd = Boolean(trailing) || Boolean(actions?.length)
  const hasContent =
    search || sort || filter || aside || asideEnd || selection || hasEnd || hasChips
  if (!hasContent) return null
  const hasMenus = Boolean(aside) || Boolean(filter) || Boolean(sort) || Boolean(asideEnd)

  return (
    <div
      inert={inert}
      className='@container/options shrink-0 px-4 pb-4 first:pt-2.5 md:px-page-inline'
    >
      <div className='flex flex-wrap items-center gap-x-2 gap-y-2 @4xl/options:flex-nowrap'>
        {/* One wrap rule on a narrow bar: the search keeps Filter and Sort on its row, and the
            page's actions and an aside wrap to the rows below, so the field keeps its
            placeholder and the filters sit in one place on every page. */}
        {search && <SearchSection search={search} />}
        {/* What is applied leads the bar, after the search. A rule chip removes its rule; the
            compound chip opens the filter panel. */}
        {hasChips && (
          <div
            className={cn(
              'flex min-w-0 flex-wrap items-center gap-1 @4xl/options:flex-nowrap',
              search && '@max-4xl/options:order-last @max-4xl/options:basis-full'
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
            {sortChip && <SortChip config={sortChip} />}
          </div>
        )}
        {selection && (
          <div
            className={cn(
              'flex min-w-0 items-center empty:hidden @4xl/options:shrink-0',
              search && '@max-lg/options:order-last @max-lg/options:basis-full'
            )}
          >
            {selection}
          </div>
        )}
        {/* `ml-auto` moves to the end group when present so the menu cluster stays put and
            only the trailing controls and actions are pushed to the far edge. The last chip
            outsets its padding so its label ends on the table's edge; on a phone the chips are
            icons, so they stay in, centred over the rows' ⋯ column. */}
        {hasMenus && (
          <div
            className={cn(
              'flex min-w-0 flex-wrap items-center gap-1.5 @4xl/options:shrink-0 @4xl/options:flex-nowrap',
              search && '@max-4xl/options:contents',
              search && !hasEnd && 'ml-auto',
              !hasEnd && 'md:-mr-2'
            )}
          >
            {aside && (
              // `empty:hidden`: a status widget that renders nothing (no imports running) leaves
              // no blank row on a narrow bar.
              <div
                className={cn(
                  'flex min-w-0 flex-wrap items-center gap-1.5 empty:hidden @4xl/options:flex-nowrap',
                  // On its own row its first chip's label lands on the search's edge.
                  search &&
                    '@max-4xl/options:order-last @max-4xl/options:-ml-2 @max-4xl/options:basis-full'
                )}
              >
                {aside}
              </div>
            )}
            <div
              className={cn(
                'flex min-w-0 flex-wrap items-center gap-1 @4xl/options:flex-nowrap',
                search && '@max-4xl/options:contents'
              )}
            >
              {isToggleFilter && filter.mode === 'toggle' ? (
                <Chip
                  active={filter.active}
                  leftIcon={ListFilter}
                  mobileIconOnly
                  onClick={filter.onToggle}
                >
                  Filter
                </Chip>
              ) : popoverFilter ? (
                <PopoverPrimitive.Root
                  open={openMenu === 'filter'}
                  onOpenChange={(open) =>
                    setOpenMenu((current) =>
                      open ? 'filter' : current === 'filter' ? null : current
                    )
                  }
                >
                  <PopoverPrimitive.Anchor asChild>
                    <div className='flex shrink-0 items-center gap-1'>
                      <PopoverPrimitive.Trigger asChild>
                        <Chip active={popoverFilter.active} leftIcon={ListFilter} mobileIconOnly>
                          Filter
                        </Chip>
                      </PopoverPrimitive.Trigger>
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
                  </PopoverPrimitive.Anchor>
                  <PopoverPrimitive.Portal>
                    <PopoverPrimitive.Content
                      align='end'
                      alignOffset={RESOURCE_MENU_EDGE_OFFSET}
                      collisionPadding={6}
                      sideOffset={6}
                      className={cn(
                        POPOVER_ANIMATION_CLASSES,
                        'z-[var(--z-popover)] w-fit origin-[--radix-popover-content-transform-origin]',
                        MENU_STYLES.surface
                      )}
                      data-native-surface-overlay=''
                    >
                      <OverlayPresence />
                      {popoverFilter.content}
                    </PopoverPrimitive.Content>
                  </PopoverPrimitive.Portal>
                </PopoverPrimitive.Root>
              ) : null}
              {sort && (isToggleFilter || !popoverFilter) && <SortDropdown config={sort} />}
            </div>
            {asideEnd}
          </div>
        )}
        {hasEnd && (
          <div
            className={cn(
              'ml-auto flex shrink-0 items-center gap-1 md:-mr-2',
              search && '@max-lg/options:basis-full @max-lg/options:justify-end'
            )}
          >
            {trailing}
            {orderHeaderActions(actions).map(({ action }) => (
              <SettingsActionChip key={action.id ?? action.label} action={action} mobileIconOnly />
            ))}
          </div>
        )}
      </div>
    </div>
  )
})

interface SearchSectionProps {
  search: SearchConfig
}

const SearchSection = memo(function SearchSection({ search }: SearchSectionProps) {
  return (
    <div
      className={cn(
        'relative flex min-w-0 flex-1 max-md:pointer-coarse:min-h-11',
        chipGeometryClass,
        chipFieldSurfaceClass
      )}
    >
      {SEARCH_ICON}
      <div className='flex min-w-0 flex-1 [scrollbar-width:none] items-center gap-1.5 overflow-x-auto [&::-webkit-scrollbar]:hidden'>
        {search.tags?.map((tag, i) => (
          <Chip
            key={`${tag.label}-${tag.value}`}
            rightIcon={X}
            onClick={tag.onRemove}
            active={search.highlightedTagIndex === i}
            className='h-6 max-w-[280px] shrink-0'
          >
            <FloatingOverflowText label={`${tag.label}: ${tag.value}`} className='block'>
              {tag.label}: {tag.value}
            </FloatingOverflowText>
          </Chip>
        ))}
        <input
          ref={search.inputRef}
          type='text'
          value={search.value}
          maxLength={search.maxLength}
          onChange={(e) => search.onChange(e.target.value)}
          onKeyDown={search.onKeyDown}
          onFocus={search.onFocus}
          onBlur={search.onBlur}
          placeholder={search.tags?.length ? '' : (search.placeholder ?? 'Search…')}
          className={cn(chipFieldTextClass, 'min-w-[80px] flex-1 bg-transparent')}
        />
      </div>
      {search.tags?.length || search.value ? (
        <button
          type='button'
          aria-label='Clear search'
          className='mr-0.5 flex size-3.5 shrink-0 items-center justify-center text-[var(--text-muted)] transition-colors max-md:size-11 hover-hover:text-[var(--text-primary)]'
          onClick={search.onClearAll ?? (() => search.onChange(''))}
        >
          <X className='size-3.5' />
        </button>
      ) : null}
      {search.dropdown && (
        <div
          ref={search.dropdownRef}
          className={cn(
            'absolute top-full left-0 z-[var(--z-dropdown)] mt-1.5 w-full',
            MENU_STYLES.surface
          )}
        >
          {search.dropdown}
        </div>
      )}
    </div>
  )
})

interface SortChipProps {
  config: SortConfig
}

/** The applied sort as a chip: its column and direction; pressing it clears the sort. */
function SortChip({ config }: SortChipProps) {
  const { active, options, onClear } = config
  if (!active || !onClear) return null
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
}

export const SortDropdown = memo(function SortDropdown({
  config,
  open,
  onOpenChange,
}: SortDropdownProps) {
  const { options, active, onSort, onClear, keepOpenOnSelect = false } = config

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Chip active={Boolean(active)} leftIcon={ArrowUpDown} mobileIconOnly>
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
