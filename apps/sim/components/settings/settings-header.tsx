'use client'

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  Chip,
  cn,
  type MenuAction,
  type MenuIcon,
  pageHeadingClassName,
  SearchField,
  Tooltip,
} from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { HEADER_ACTION_CLUSTER, PAGE_HEADER_BAR } from '@/components/page-header-bar'
import {
  SETTINGS_COLUMN_CLASS,
  SETTINGS_FRAME_ATTRIBUTE,
} from '@/components/settings/settings-frame'
import { matchesShortcut } from '@/lib/core/utils/keyboard'
import { formatShortcut } from '@/lib/core/utils/platform'

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * A collapsed desktop sidebar removes the content shell's 8px top gutter and the
 * pane's 1px border. Top-level settings headers have no left-side control to keep
 * clear of the traffic lights, so they reserve only those missing 9px instead of
 * the full title-bar lane. Their actions and body therefore stay at the same
 * window-relative height as the expanded layout. Detail headers with a Back
 * control retain the full lane inset.
 */
const COLLAPSED_DESKTOP_TOP_LEVEL_INSET =
  '[[data-sim-desktop-title-bar=inset]_[data-sidebar-collapsed]_&]:[--workspace-content-title-bar-inset:9px]'

/** The disabled reason for an action that waits on a change already in flight. */
export const BUSY_DISABLED_REASON = 'Wait for the current change to finish'

/**
 * The one contract for a header action, on a settings page or a resource page: every action
 * renders as a {@link SettingsActionChip}, so consumers describe intent through these fields and
 * the action row looks identical everywhere. Every action is the same quiet chip: `variant` and
 * `destructive` only rank it in {@link orderHeaderActions} (`primary` before Delete, a destructive
 * action last) and never paint a fill; a `destructive` action (as `deleteAction` builds) turns red
 * on hover.
 */
export type SettingsAction = Pick<
  MenuAction,
  'label' | 'disabled' | 'disabledReason' | 'destructive' | 'shortcut'
> & {
  variant?: 'primary'
  onSelect: () => void
  /** Runs on hover or focus, to start loading what `onSelect` opens before the press. */
  onPrefetch?: () => void
} & (
    | {
        /**
         * Stable render identity. Falls back to `label`, which remounts the chip whenever the label
         * flips (Save → Saving…). `'discard'` is ordered by {@link orderHeaderActions} rather than
         * by where the caller listed it.
         */
        id?: string
        /** The verb's mark (`sim-styling.md` → "One mark per verb"). */
        icon: MenuIcon
      }
    /** Save and Discard stay text-only. */
    | { id: 'save' | 'discard'; icon?: never }
  )

export interface SettingsHeaderSearch {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  maxLength?: number
  /**
   * A filter or sort control on the search's line. The section renders it into the header (a
   * portal), so it stays live with the section's own state.
   */
  trailing?: ReactNode
}

/** A detail sub-view's Back: always labelled "Back", it returns to the list it opened from. */
export interface SettingsBackAction {
  onSelect: () => void
}

export interface SettingsHeaderConfig {
  title?: string
  /**
   * A detail page's data line under the title: the record's email, owner and date, reach.
   * Data only, never prose about the page.
   */
  meta?: string
  back?: SettingsBackAction
  actions?: SettingsAction[]
  search?: SettingsHeaderSearch
}

/**
 * A section's static header identity, derivable from its navigation entry alone.
 *
 * The shell renders this until the section body mounts and registers a live config, so the
 * heading paints in the route's first frame instead of arriving a chunk fetch later.
 */
export interface SettingsHeaderMeta {
  title: string
}

const EMPTY_CONFIG: SettingsHeaderConfig = {}
const RegisterContext = createContext<((config: SettingsHeaderConfig | null) => void) | null>(null)

interface ReadContextValue {
  /** `null` means no body currently owns the header. */
  configRef: { current: SettingsHeaderConfig | null }
  signature: string
}

const ReadContext = createContext<ReadContextValue | null>(null)

interface SettingsHeaderSlots {
  /** Where a section's view tabs render: under the title, above the search. */
  tabs: HTMLElement | null
  /** Where a section's {@link SettingsHeaderSearch.trailing} control renders. */
  searchTrailing: HTMLElement | null
}

const HeaderSlotsContext = createContext<SettingsHeaderSlots | null>(null)

/** The header elements a section portals its view tabs and search controls into. */
export function useSettingsHeaderSlots() {
  return useContext(HeaderSlotsContext)
}

function computeSignature(config: SettingsHeaderConfig | null): string {
  if (config === null) return 'released'
  return JSON.stringify({
    title: config.title ?? '',
    meta: config.meta ?? '',
    back: config.back ? 1 : null,
    actions: config.actions?.map((action) => [
      action.label,
      // `id` participates in ordering, so a config that changes only the id
      // must still re-render — the sort key cannot be wider than the signature.
      action.id ?? '',
      action.variant ?? '',
      action.destructive ?? false,
      action.disabled ?? false,
      action.icon ? 1 : 0,
      action.disabledReason ?? '',
      action.onPrefetch ? 1 : 0,
      action.shortcut ?? '',
    ]),
    search: config.search
      ? [
          config.search.value,
          config.search.placeholder ?? '',
          config.search.disabled ?? false,
          config.search.maxLength ?? null,
        ]
      : null,
  })
}

export function SettingsHeaderProvider({ children }: { children: ReactNode }) {
  const configRef = useRef<SettingsHeaderConfig | null>(null)
  const [signature, setSignature] = useState('')

  const register = useCallback((config: SettingsHeaderConfig | null) => {
    configRef.current = config
    const next = computeSignature(config)
    setSignature((previous) => (previous === next ? previous : next))
  }, [])

  const readValue = useMemo<ReadContextValue>(() => ({ configRef, signature }), [signature])

  return (
    <RegisterContext.Provider value={register}>
      <ReadContext.Provider value={readValue}>{children}</ReadContext.Provider>
    </RegisterContext.Provider>
  )
}

export function useSettingsHeader(config: SettingsHeaderConfig) {
  const register = useContext(RegisterContext)

  /**
   * A layout effect, not a passive one, and load-bearing for that reason: on a section swap
   * the shell renders before the outgoing body's cleanup runs, so `configRef` still holds the
   * previous section's config during that render. Flushing the release synchronously before
   * paint is what stops the previous section's title showing for a frame. Downgrading this to
   * `useEffect` reintroduces that flicker.
   */
  useIsomorphicLayoutEffect(() => {
    register?.(config)
  })

  useIsomorphicLayoutEffect(() => {
    return () => register?.(null)
  }, [register])
}

interface SettingsActionChipProps {
  /** Presentation fields plus the default `onSelect` / `onPrefetch` handlers. */
  action: SettingsAction
  /** Overrides `action.onSelect` — the header shell passes a ref-reading indirection to avoid stale closures. */
  onSelect?: () => void
  /** Overrides `action.onPrefetch`, same reason. */
  onPrefetch?: () => void
  mobileIconOnly?: boolean
  /**
   * `end` on a cluster's last chip, so its label ends on the column's edge; `start` on a bar's
   * first chip, so its mark starts there (see `Chip`).
   */
  edge?: 'start' | 'end'
}

/**
 * The one chip rendering of a {@link SettingsAction}. Both header stacks render
 * through this, so an action's chrome — tone, icon, variant, disabled reason —
 * is identical wherever it is mounted. Container spacing still belongs to the
 * enclosing shell.
 */
export function SettingsActionChip({
  action,
  onSelect = action.onSelect,
  onPrefetch = action.onPrefetch,
  mobileIconOnly,
  edge,
}: SettingsActionChipProps) {
  const chip = (
    <Chip
      leftIcon={action.icon}
      edge={edge}
      mobileIconOnly={mobileIconOnly}
      onClick={onSelect}
      onMouseEnter={onPrefetch}
      onFocus={onPrefetch}
      disabled={action.disabled}
      disabledReason={action.disabledReason}
      destructiveHover={action.destructive}
    >
      {action.label}
    </Chip>
  )
  if (!action.shortcut) return chip
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{chip}</Tooltip.Trigger>
      <Tooltip.Content>
        {action.disabled && action.disabledReason ? (
          action.disabledReason
        ) : (
          <Tooltip.Shortcut keys={action.shortcut}>{action.label}</Tooltip.Shortcut>
        )}
      </Tooltip.Content>
    </Tooltip.Root>
  )
}

/**
 * Renders a {@link SettingsAction} list as chips using each action's own
 * handlers, in the one header order. A details page's subject row
 * (`DetailsHeader`) renders its commands through it, so they keep the settings
 * shell's chrome. The shell itself maps through {@link SettingsActionChip}
 * directly, since it must route every handler through a ref to avoid stale
 * closures.
 */
export function SettingsActionChips({ actions }: { actions: SettingsAction[] }) {
  return (
    <>
      {orderHeaderActions(actions).map(({ action }) => (
        <SettingsActionChip key={action.id ?? action.label} action={action} />
      ))}
    </>
  )
}

/**
 * Every header reads left→right, quietest first:
 * `[secondary actions] → [Discard] → [Save] → [Delete]`.
 *
 * The main action (Save, or whatever is ranked `primary`) follows the quiet ones, and a
 * `destructive` action always comes last, after the
 * main one, so it is never the nearest target to a habitual click on Save.
 *
 * The shell enforces it rather than trusting callsites. Ranking is stable, so an action's
 * position within its own band is still the caller's to choose.
 *
 * Pairs each action with its ORIGINAL index: the shell dereferences
 * `actions[index]` on a live ref to dodge stale closures, so a reordered render
 * must not renumber them.
 */
export function orderHeaderActions(
  actions: SettingsAction[] | undefined
): { action: SettingsAction; index: number }[] {
  const rank = (action: SettingsAction) => {
    if (action.destructive) return 3
    if (action.variant === 'primary') return 2
    if (action.id === 'discard') return 1
    return 0
  }
  return (actions ?? [])
    .map((action, index) => ({ action, index }))
    .sort((a, b) => rank(a.action) - rank(b.action))
}

interface SettingsHeaderShellProps {
  /**
   * The routed section's static header identity. Owns the heading whenever no section body
   * has registered one — on the route's first frame, while a lazily-loaded section chunk is
   * still in flight, and across the gap where an outgoing body has already reset the config.
   * Without it the heading blanks and re-fills on every section switch.
   */
  meta?: SettingsHeaderMeta | null
  children: ReactNode
}

export function SettingsHeaderShell({ meta, children }: SettingsHeaderShellProps) {
  const read = useContext(ReadContext)
  const configRef = read?.configRef
  const registered = configRef?.current ?? null
  /**
   * Meta fills in only while no body owns the header. Substituted wholesale rather than
   * field-by-field: a body that registers an empty config is deliberately asking for no
   * heading at all, which is how a surface that renders its own heading opts out.
   */
  const config: SettingsHeaderConfig = registered ?? meta ?? EMPTY_CONFIG
  const { title, meta: dataLine, back, actions, search } = config
  const [searchTrailingSlot, setSearchTrailingSlot] = useState<HTMLDivElement | null>(null)
  const [tabsSlot, setTabsSlot] = useState<HTMLDivElement | null>(null)
  const hasSearch = Boolean(search)
  const slots = useMemo<SettingsHeaderSlots>(
    () => ({ tabs: tabsSlot, searchTrailing: hasSearch ? searchTrailingSlot : null }),
    [tabsSlot, hasSearch, searchTrailingSlot]
  )

  /** Mod+S runs the page's Save, and stops the browser's "Save page as" wherever the page has one. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, 's')) return
      const save = configRef?.current?.actions?.find((action) => action.id === 'save')
      if (!save || document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')) {
        return
      }
      event.preventDefault()
      if (!save.disabled) save.onSelect()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [configRef])

  return (
    <div className='flex h-full flex-col bg-[var(--bg)]'>
      <div
        className={cn(
          PAGE_HEADER_BAR,
          'border-b border-[var(--border)]',
          !back && COLLAPSED_DESKTOP_TOP_LEVEL_INSET,
          // A phone's top bar names the page, and so does a standalone settings shell's section
          // menu below lg, so the crumb steps aside there and nowhere else.
          !back && 'max-md:hidden max-lg:[[data-settings-navigation]_&]:hidden'
        )}
      >
        {back ? (
          <Chip leftIcon={ArrowLeft} onClick={() => configRef?.current?.back?.onSelect()}>
            Back
          </Chip>
        ) : (
          <nav
            aria-label='Breadcrumb'
            className='flex h-7.5 min-w-0 items-center gap-3 px-2 text-control text-[var(--text-muted)]'
          >
            <span>Settings</span>
            {title && (
              <>
                <span aria-hidden>/</span>
                <span aria-current='page' className='truncate text-[var(--text-primary)]'>
                  {title}
                </span>
              </>
            )}
          </nav>
        )}
      </div>
      <div
        data-scroll-region=''
        className='min-h-0 flex-1 overflow-y-auto px-4 pb-[env(safe-area-inset-bottom)] md:[scrollbar-gutter:stable_both-edges] md:px-page-inline'
      >
        <div className={SETTINGS_COLUMN_CLASS} {...SETTINGS_FRAME_ATTRIBUTE}>
          {(title || dataLine || (actions?.length ?? 0) > 0) && (
            <div
              className={cn(
                'flex flex-wrap justify-between gap-x-4 gap-y-2',
                // A phone's cards stay unpulled, so the title and last action inset to the card
                // text like every section header (`SETTINGS_SECTION_HEADER_CLASS`).
                'max-md:px-5.25',
                // Centred on the title, so a phone's taller touch chip stays level with it.
                dataLine ? 'items-start' : 'items-center',
                // A phone's top bar already names a top-level page, so its heading stays for
                // screen readers only, and a row holding nothing else takes no room. A page with
                // no app chrome around it (`data-settings-unframed`) has no top bar, so it keeps both.
                !back &&
                  !actions?.length &&
                  'max-md:sr-only max-md:[[data-settings-unframed]_&]:not-sr-only'
              )}
            >
              <div className='flex min-w-0 flex-1 basis-40 flex-col gap-2'>
                {title && (
                  <h1
                    className={cn(
                      pageHeadingClassName,
                      !back && 'max-md:sr-only max-md:[[data-settings-unframed]_&]:not-sr-only'
                    )}
                  >
                    {title}
                  </h1>
                )}
                {dataLine && (
                  <p className='text-control leading-5 text-[var(--text-muted)]'>{dataLine}</p>
                )}
              </div>
              <div className={cn(HEADER_ACTION_CLUSTER, 'ml-auto gap-0.5 empty:hidden')}>
                {orderHeaderActions(actions).map(({ action, index }, position, ordered) => (
                  <SettingsActionChip
                    key={action.id ?? action.label}
                    edge={position === ordered.length - 1 ? 'end' : undefined}
                    // Save answers Mod+S here (the listener above), so its tooltip says so.
                    action={
                      action.id === 'save' && !action.shortcut
                        ? { ...action, shortcut: formatShortcut('S') }
                        : action
                    }
                    onSelect={() => configRef?.current?.actions?.[index]?.onSelect()}
                    onPrefetch={
                      action.onPrefetch
                        ? () => configRef?.current?.actions?.[index]?.onPrefetch?.()
                        : undefined
                    }
                  />
                ))}
              </div>
            </div>
          )}
          <div ref={setTabsSlot} className='empty:hidden' />
          {search && (
            <div className='flex flex-wrap items-center gap-2'>
              <SearchField
                placeholder={search.placeholder ?? 'Search…'}
                value={search.value}
                onChange={(value) => configRef?.current?.search?.onChange(value)}
                disabled={search.disabled}
                maxLength={search.maxLength}
                width='menu'
                className='shrink-0'
              />
              <div
                ref={setSearchTrailingSlot}
                className='ml-auto flex shrink-0 items-center gap-2 empty:hidden'
              />
            </div>
          )}
          <HeaderSlotsContext.Provider value={slots}>{children}</HeaderSlotsContext.Provider>
        </div>
      </div>
    </div>
  )
}
