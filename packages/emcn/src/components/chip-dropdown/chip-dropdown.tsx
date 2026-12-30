'use client'

import {
  type AriaAttributes,
  type ComponentType,
  Fragment,
  type ReactNode,
  type Ref,
  useContext,
  useId,
  useMemo,
  useState,
} from 'react'
import type { VariantProps } from 'class-variance-authority'
import { MENU_STYLES } from '#menu-styles'
import { Check, ChevronDown } from '../../icons'
import { cn } from '../../lib/cn'
import { chipVariants, TRIGGER_BORDER_CLASS } from '../chip/chip'
import { chipIconSlotClass } from '../chip/chrome'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuItemLabel,
  DropdownMenuLabel,
  DropdownMenuSearchInput,
  DropdownMenuTrigger,
} from '../dropdown-menu/dropdown-menu'
import { DropdownMenuStatus } from '../dropdown-menu/menu-status'
import {
  MobileTouchTarget,
  mobileTouchTargetClass,
} from '../mobile-touch-target/mobile-touch-target'
import { InsideModalContext } from '../modal/modal'
import { OverflowText, overflowTextClipClass } from '../overflow-text/overflow-text'

type ChipIcon = ComponentType<{ className?: string }>

/**
 * Single option rendered inside a {@link ChipDropdown}.
 */
interface ChipDropdownOption<T extends string = string> {
  /** Stable identifier returned via `onChange`. */
  value: T
  /** Visual label rendered both inside the trigger (when selected) and in the menu. */
  label: ReactNode
  /**
   * Optional leading icon rendered inside the menu item. Auto-sized to
   * `size-4` and tinted with `--text-icon` via the item's base classes
   * (see {@link dropdownMenuRowClass}).
   */
  icon?: ChipIcon
  /** Pre-rendered leading element (e.g. an avatar) — takes precedence over `icon`. */
  iconElement?: ReactNode
  /** Extra search-only terms; never rendered. */
  searchTerms?: readonly string[]
  /** Renders the option but blocks selecting it. */
  disabled?: boolean
}

/**
 * A labeled section of options in a {@link ChipDropdown}.
 */
interface ChipDropdownOptionGroup<T extends string = string> {
  /** Header rendered above the group's options. */
  section?: string
  options: ReadonlyArray<ChipDropdownOption<T>>
}

/** Matches an option's string label or one of its search-only terms. */
function chipDropdownOptionMatchesSearch(option: ChipDropdownOption, query: string): boolean {
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery) return true
  const terms = typeof option.label === 'string' ? [option.label] : []
  return [...terms, ...(option.searchTerms ?? [])].some((term) =>
    term.toLowerCase().includes(normalizedQuery)
  )
}

/**
 * Trigger + menu chrome props shared by both selection modes.
 */
interface ChipDropdownBaseProps<T extends string> extends Omit<
  VariantProps<typeof chipVariants>,
  'variant' | 'size' | 'edge' | 'destructiveHover' | 'iconOnly'
> {
  /** The trigger button. */
  ref?: Ref<HTMLButtonElement>
  /**
   * Trigger chrome. `filled` (default) is the bordered field chip; `ghost` is
   * the bare toolbar pill — no border, hover-only surface, label and chevron
   * both `--text-icon` — for visual parity with neighboring icon-toolbar
   * buttons (mirrors {@link ChipDatePicker}'s `ghost`).
   * Unlike the date picker's, a ghost dropdown keeps the owned chevron: its
   * label changes with the selected value, so the chevron is the one stable
   * cue that this is a picker. Other `chipVariants` values pass through
   * (e.g. `primary` for an inverse call-to-action trigger).
   */
  variant?: VariantProps<typeof chipVariants>['variant'] | 'ghost'
  /** Options to render in the menu. Ignored when `groups` is set. */
  options?: ReadonlyArray<ChipDropdownOption<T>>
  /** Options split into sections with headers. Takes precedence over `options`. */
  groups?: ReadonlyArray<ChipDropdownOptionGroup<T>>
  /** Shown in the trigger when nothing is selected. */
  placeholder?: string
  /** Overrides the computed trigger label (e.g. a custom count). */
  displayLabel?: ReactNode
  /** The options are being read: the menu shows one unworded spinner row. */
  loading?: boolean
  /** Why the options could not be read: the menu shows it over a `Retry` row. */
  error?: string | null
  /** Re-reads the options; renders the `Retry` row under `error`. */
  onRetry?: () => void
  /** Renders a search field at the top of the menu that filters options by label and `searchTerms`. */
  searchable?: boolean
  /** Placeholder for the search field. */
  searchPlaceholder?: string
  /** Aligns the dropdown popover relative to the trigger. */
  align?: 'start' | 'center' | 'end'
  /**
   * Whether the menu width should match the trigger's. When `true` (default),
   * the menu pins to `--radix-dropdown-menu-trigger-width`. Set `false` to let
   * the menu size to its widest item (avoids truncating long option labels on
   * narrow triggers). For anything finer-grained, pass `contentClassName`.
   */
  matchTriggerWidth?: boolean
  /**
   * Forwarded to the inner `DropdownMenuContent`. Use this as the shadcn-style
   * escape hatch when neither `matchTriggerWidth` value fits (e.g. a fixed
   * pixel width, a different `max-width`, a wider `min-width` floor than the
   * `min-w-[8rem]` baked into `DropdownMenuContent`).
   */
  contentClassName?: string
  /** Disables the trigger. */
  disabled?: boolean
  /** Reports menu visibility so adjacent UI can dismiss transient affordances. */
  onOpenChange?: (open: boolean) => void
  /** Optional icon rendered before the label (mirrors `Chip`'s `leftIcon`). */
  leftIcon?: ChipIcon
  /** Forwarded class for the trigger button. */
  className?: string
  /** Keeps the 30px trigger on mobile while reserving a 44px touch target, as `Chip`'s does. */
  mobileCompact?: boolean
  /**
   * Accessible name for the trigger. Use when the visible label sits outside
   * the component (a field label above it) rather than in the selected value.
   */
  'aria-label'?: string
  /**
   * Ids of the elements naming the trigger. Because `aria-labelledby` REPLACES
   * the name derived from the trigger's contents, include the trigger's own id
   * alongside the external label's — `\`${labelId} ${triggerId}\`` — or the
   * selected value is dropped from the accessible name.
   */
  'aria-labelledby'?: string
  /** Required state announced through the menu button's accessible description. */
  'aria-required'?: AriaAttributes['aria-required']
  /** Validation state announced through the menu button's accessible description. */
  'aria-invalid'?: AriaAttributes['aria-invalid']
  /** Hint and error descriptions supplied by the enclosing field. */
  'aria-describedby'?: AriaAttributes['aria-describedby']
  /** Id for the trigger button. Needed to reference it from `aria-labelledby`. */
  id?: string
}

/**
 * Single-select props (the default). Picking an option closes the menu and
 * reports the new value via `onChange`.
 */
interface ChipDropdownSingleProps<T extends string> extends ChipDropdownBaseProps<T> {
  multiple?: false
  /** Show `leftIcon` with the chevron instead of the selected label. */
  iconOnly?: boolean
  /** Currently selected value. */
  value?: T
  /** Called when the user picks a different option from the menu. */
  onChange?: (value: T) => void
  /**
   * Whether to render a trailing check icon on the currently selected item
   * (default `true`). When `false`, items render without the check affordance.
   */
  showSelectedCheck?: boolean
}

/**
 * Multi-select props. The menu stays open across toggles; each active option is
 * marked with a trailing check, and `onChange` reports the next selected set.
 */
interface ChipDropdownMultiProps<T extends string> extends ChipDropdownBaseProps<T> {
  multiple: true
  /** Currently selected values. Empty array reads as "all" / no filter. */
  value?: T[]
  /** Called with the next selected values when an option is toggled. */
  onChange?: (values: T[]) => void
  /** Label shown in the trigger and as the reset row when nothing is selected. */
  allLabel?: string
  /**
   * Whether to render the leading "all" reset row inside the menu. Defaults to
   * `true` for filter-style use (empty selection reads as "all"). Set `false`
   * for selection-style pickers where an empty list is a real "nothing
   * selected" state rather than an "all" shortcut.
   */
  showAllOption?: boolean
}

type ChipDropdownProps<T extends string = string> =
  ChipDropdownSingleProps<T> | ChipDropdownMultiProps<T>

/**
 * Dropdown counterpart to {@link Chip} — a 30px pill that opens a menu of
 * options. In single mode (the default) it reports the picked value; in
 * `multiple` mode it toggles values, keeps the menu open across selections,
 * and optionally renders an "all" reset row. Either mode can add a search
 * field (`searchable`) and section headers (`groups`). This is the one
 * picker and filter control: use it for every select-one or select-many
 * field. It is generic over the option values, so `onChange` reports the
 * options' own literal type.
 *
 * The trigger reuses `chipVariants` for visual parity with `Chip` — the
 * default `filled` variant with the trigger border, or the bare toolbar pill
 * via `variant='ghost'` (see the prop doc). The label
 * is `flex-1`, so the trailing chevron is pushed flush right. The chevron is
 * owned by the component and rendered at `size-4` — there is intentionally no `rightIcon` prop. The
 * trigger and menu shell are identical across modes; only the selection
 * semantics (label, item handlers, open state, search) branch on `multiple`.
 *
 * @example
 * // Single-select
 * <ChipDropdown
 *   value={member.role}
 *   onChange={(role) => updateRole(role)}
 *   options={ROLE_OPTIONS}
 *   placeholder='Select role'
 * />
 *
 * @example
 * // Multi-select
 * <ChipDropdown
 *   multiple
 *   value={ownerFilter}
 *   onChange={setOwnerFilter}
 *   options={memberOptions}
 *   allLabel='All'
 *   searchable
 *   searchPlaceholder='Search members…'
 *   fullWidth
 * />
 */
function ChipDropdown<T extends string = string>(props: ChipDropdownProps<T>) {
  const {
    ref,
    options,
    groups,
    placeholder,
    displayLabel: displayLabelOverride,
    loading = false,
    error,
    onRetry,
    searchable = false,
    searchPlaceholder = 'Search…',
    align = 'end',
    matchTriggerWidth = true,
    contentClassName,
    disabled,
    onOpenChange,
    leftIcon: LeftIcon,
    className,
    variant = 'filled',
    shape,
    active,
    fullWidth,
    mobileCompact = false,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'aria-required': ariaRequired,
    'aria-invalid': ariaInvalid,
    'aria-describedby': ariaDescribedBy,
    id,
  } = props

  const fieldStateId = useId()
  const fieldState = [
    (ariaRequired === true || ariaRequired === 'true') && 'Required.',
    ariaInvalid && ariaInvalid !== 'false' && 'Invalid selection.',
  ]
    .filter(Boolean)
    .join(' ')
  const describedBy = [ariaDescribedBy, fieldState && fieldStateId].filter(Boolean).join(' ')

  const isMultiple = props.multiple === true
  const selectedValues = useMemo<T[]>(
    () => (isMultiple ? (props.value ?? []) : props.value != null ? [props.value] : []),
    [isMultiple, props.value]
  )

  /**
   * Inside a modal dialog the menu must be modal too: a non-modal menu
   * portaled to `body` inherits the dialog's `pointer-events: none` body
   * lock and outside-scroll lock (unclickable, unscrollable), and the
   * dialog's still-active focus trap fights item focus. Outside dialogs we
   * stay non-modal so filter chips don't lock page scroll while open.
   */
  const insideModal = useContext(InsideModalContext)

  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const allLabel = isMultiple ? (props.allLabel ?? 'All') : ''
  const showAllOption = isMultiple ? props.showAllOption !== false : false
  const showSelectedCheck = isMultiple || props.showSelectedCheck !== false

  const sections = useMemo<ReadonlyArray<ChipDropdownOptionGroup<T>>>(
    () => groups ?? [{ options: options ?? [] }],
    [groups, options]
  )
  const allOptions = useMemo(() => sections.flatMap((group) => group.options), [sections])

  const filteredSections = useMemo(() => {
    if (!searchable || !search.trim()) return sections
    return sections
      .map((group) => ({
        ...group,
        options: group.options.filter((option) => chipDropdownOptionMatchesSearch(option, search)),
      }))
      .filter((group) => group.options.length > 0)
  }, [sections, searchable, search])
  const hasResults = filteredSections.some((group) => group.options.length > 0)

  const isGhost = variant === 'ghost'
  const isInverse = variant === 'primary' || variant === 'destructive'
  const hasTriggerBorder = !isGhost && !isInverse

  const selectedOption = allOptions.find((option) => option.value === selectedValues[0])
  let displayLabel: ReactNode
  if (displayLabelOverride != null) {
    displayLabel = displayLabelOverride
  } else if (isMultiple) {
    displayLabel =
      selectedValues.length === 0
        ? allLabel
        : selectedValues.length === 1
          ? (selectedOption?.label ?? allLabel)
          : `${selectedValues.length} selected`
  } else {
    displayLabel = selectedOption?.label ?? placeholder ?? 'Select…'
  }
  const isPlaceholder = !isMultiple && !selectedOption && displayLabelOverride == null

  const iconClass = cn('size-4 shrink-0', !isInverse && 'text-[var(--text-icon)]')
  const iconOnly = props.multiple !== true && props.iconOnly === true && Boolean(LeftIcon)
  /**
   * The chevron sits in the same 16px slot as `leftIcon`, so the chip's gap reads
   * equal on both sides of the label (what `ChipChevronDown` draws, except that an
   * inverse fill keeps its own ink).
   */
  const chevronSlotClass = cn(chipIconSlotClass, !isInverse && 'text-[var(--text-icon)]')
  /**
   * `flex-1` is always applied so the chevron is pushed flush against the
   * trailing edge whenever the trigger gets stretched — by `fullWidth`, by a
   * flex parent with `grow`, or by a CSS grid cell with a fixed track.
   * On intrinsic-width triggers (`inline-flex` with no parent constraint) the
   * container is sized to max-content, so `grow` has no leftover space to
   * consume and the layout collapses to the natural `gap-1.5` between items.
   *
   * The ghost pill's label is `--text-icon` (matching its chevron), not
   * `--text-body`: it sits in toolbars beside icon-only buttons, and a
   * body-colored label would read louder than every control around it.
   */
  const labelClass = cn(
    'flex-1 text-sm',
    !isInverse && (isGhost ? 'text-[var(--text-icon)]' : 'text-[var(--text-body)]')
  )

  const triggerLabelClass = cn(
    labelClass,
    isPlaceholder && !isInverse && 'text-[var(--text-muted)]'
  )
  const renderLabel = (label: ReactNode) => {
    const textLabel = typeof label === 'string' || typeof label === 'number' ? String(label) : null
    return textLabel == null ? (
      <span className={cn(overflowTextClipClass, triggerLabelClass)}>{label}</span>
    ) : (
      <OverflowText
        label={textLabel}
        className={triggerLabelClass}
        focusTarget='nearest-interactive'
      />
    )
  }

  const renderItem = (option: ChipDropdownOption<T>) => {
    const isSelected = selectedValues.includes(option.value)
    const OptionIcon = option.icon
    return (
      <DropdownMenuItem
        key={option.value}
        role={isMultiple ? 'menuitemcheckbox' : 'menuitemradio'}
        aria-checked={isSelected}
        active={!isMultiple && isSelected}
        disabled={option.disabled}
        onSelect={(event) => {
          if (isMultiple) {
            event.preventDefault()
            props.onChange?.(
              isSelected
                ? selectedValues.filter((v) => v !== option.value)
                : [...selectedValues, option.value]
            )
          } else {
            props.onChange?.(option.value)
          }
        }}
      >
        {option.iconElement ?? (OptionIcon ? <OptionIcon /> : null)}
        {typeof option.label === 'string' || typeof option.label === 'number' ? (
          <DropdownMenuItemLabel label={String(option.label)} />
        ) : (
          <span className={cn(overflowTextClipClass, 'flex-1')}>{option.label}</span>
        )}
        {showSelectedCheck && isSelected ? (
          <Check aria-hidden className={MENU_STYLES.selectionIcon} />
        ) : null}
      </DropdownMenuItem>
    )
  }

  return (
    <DropdownMenu
      modal={insideModal}
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setSearch('')
        onOpenChange?.(next)
      }}
    >
      <MobileTouchTarget enabled={mobileCompact} fullWidth={Boolean(fullWidth)}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button
            ref={ref}
            id={id}
            type='button'
            disabled={disabled}
            aria-label={
              ariaLabel ?? (iconOnly && typeof displayLabel === 'string' ? displayLabel : undefined)
            }
            aria-labelledby={ariaLabelledBy}
            aria-describedby={describedBy || undefined}
            className={cn(
              chipVariants({
                variant: isGhost ? 'default' : variant,
                shape: iconOnly ? 'round' : shape,
                active,
                fullWidth,
              }),
              hasTriggerBorder && TRIGGER_BORDER_CLASS,
              !fullWidth && !iconOnly && 'max-w-60',
              mobileCompact && mobileTouchTargetClass,
              className
            )}
          >
            {LeftIcon ? <LeftIcon className={iconClass} /> : null}
            {!iconOnly && renderLabel(displayLabel)}
            <span aria-hidden className={chevronSlotClass}>
              <ChevronDown className='size-4' />
            </span>
          </button>
        </DropdownMenuTrigger>
      </MobileTouchTarget>
      {fieldState && (
        <span id={fieldStateId} className='sr-only'>
          {fieldState}
        </span>
      )}
      <DropdownMenuContent
        align={align}
        onOpenAutoFocus={searchable ? (event) => event.preventDefault() : undefined}
        className={cn(
          matchTriggerWidth && 'w-[var(--radix-dropdown-menu-trigger-width)] max-w-none',
          insideModal && 'max-h-[min(240px,var(--radix-popper-available-height,240px))]',
          contentClassName
        )}
      >
        {searchable && (
          <DropdownMenuSearchInput
            placeholder={searchPlaceholder}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setOpen(false)
            }}
          />
        )}
        {showAllOption && !loading && !error && (
          <DropdownMenuItem
            role='menuitemcheckbox'
            aria-checked={selectedValues.length === 0}
            onSelect={(event) => {
              event.preventDefault()
              if (isMultiple) props.onChange?.([])
            }}
          >
            <DropdownMenuItemLabel label={allLabel} />
            {selectedValues.length === 0 ? (
              <Check aria-hidden className={MENU_STYLES.selectionIcon} />
            ) : null}
          </DropdownMenuItem>
        )}
        <DropdownMenuStatus loading={loading} error={error} onRetry={onRetry}>
          {hasResults ? (
            filteredSections.map((group, index) => (
              <Fragment key={group.section ?? index}>
                {group.section && <DropdownMenuLabel>{group.section}</DropdownMenuLabel>}
                {group.options.map(renderItem)}
              </Fragment>
            ))
          ) : (
            <div className={MENU_STYLES.empty}>
              {searchable && search.trim() ? 'No matching options' : 'No options'}
            </div>
          )}
        </DropdownMenuStatus>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export { ChipDropdown }
export type { ChipDropdownOption }
