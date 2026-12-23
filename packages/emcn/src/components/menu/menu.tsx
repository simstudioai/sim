'use client'

import {
  createContext,
  Fragment,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react'
import { ContextMenu as BaseContextMenu } from '@base-ui/react/context-menu'
import { Menu as BaseMenu } from '@base-ui/react/menu'
import { Toolbar } from '@base-ui/react/toolbar'
import Link from 'next/link'
import { Button, type ButtonIcon, type ButtonSize } from '#emcn/components/button/button'
import { ButtonSlot } from '#emcn/components/button/trigger-slot'
import type { IconName } from '#emcn/components/icon/icon'
import { Icon } from '#emcn/components/icon/icon'
import styles from '#emcn/components/menu/menu.module.css'
import popup from '#emcn/components/menu/popup.shared.module.css'
import { PopupFailure, PopupLoading } from '#emcn/components/menu/popup-status'
import { usePopoverContainer } from '#emcn/components/menu/use-popover-container'
import { OverflowText } from '#emcn/components/overflow-text/overflow-text'
import { useScrollEdges } from '#emcn/components/scroll-area/use-scroll-edges'
import { MenuSearchField } from '#emcn/components/search-field/menu-search-field'
import { Tooltip } from '#emcn/components/tooltip/tooltip'
import { registry } from '#emcn/styles/registry'

interface InlineSelection {
  value?: string
  select: (value: string) => void
}
const InlineMenu = createContext<InlineSelection | null>(null)
const SearchableMenu = createContext(false)
const FloatingMenu = createContext<RefObject<HTMLDivElement | null> | null>(null)

export type MenuAction = {
  id: string
  label: string
  icon?: IconName
  headingBefore?: string
  separatorBefore?: boolean
} & (
  | {
      children: readonly [MenuAction, ...MenuAction[]]
      loading?: never
      error?: never
      onOpen?: never
      onRetry?: never
      onSelect?: never
    }
  /**
   * A group whose rows load once it is asked for, such as an account's calendars or a workspace's
   * resources: it opens on a spinner and holds no rows until they arrive. `onOpen` asks for them as
   * the group itself opens.
   */
  | {
      children: readonly []
      loading: true
      error?: never
      onOpen?: () => void
      onRetry?: never
      onSelect?: never
    }
  /** The same group when its rows did not arrive: why, over a Retry row that keeps the menu open. */
  | {
      children: readonly []
      error: string
      loading?: never
      onOpen?: never
      onRetry: () => void
      onSelect?: never
    }
  | {
      children?: never
      loading?: never
      error?: never
      onOpen?: never
      onRetry?: never
      onSelect?: () => void
      /** A row that navigates, such as a collapsed breadcrumb, as a link rather than a command. */
      href?: string
      checked?: boolean
      disabled?: boolean
      disabledReason?: string
      destructive?: boolean
      /** Sim blue, for the one row the menu wants noticed, such as the desktop app (L209). */
      accent?: boolean
      /** Opens outside the app, as a download or a new tab does: the row ends in an up-right arrow. */
      external?: boolean
    }
)

/** A function is called only once the menu opens, so a closed row builds none of its actions. */
type MenuActions = readonly MenuAction[] | (() => readonly MenuAction[])

/** Rows the caller writes as `MenuItem`s, drawn open in place rather than behind a trigger. */
interface InlineMenuProps {
  label: string
  defaultValue?: string
  children: ReactNode
  actions?: never
  options?: never
}

interface TriggeredMenuProps {
  label: string
  disabled?: boolean
  disabledReason?: string
  actions: MenuActions
  /**
   * A row or toolbar trigger's glyph, drawn alone; with `triggerText` it leads that text, as a
   * provider's mark leads its name. Omitted or `null` draws the label as a text button instead.
   */
  icon?: ButtonIcon | null
  open?: boolean
  onOpenChange?: (open: boolean) => void
  align?: 'start' | 'end'
  heading?: string
  search?: { label: string; value: string; onValueChange: (value: string) => void }
  triggerSize?: ButtonSize
  triggerVariant?: 'default' | 'outline'
  /** A round trigger, for a control that sits among the composer's round buttons (L309). */
  triggerShape?: 'round'
  /** A short visible trigger, such as a count, which `label` then names for assistive technology. */
  triggerText?: string
  children?: never
  defaultValue?: never
  options?: never
}

interface Choice {
  label: string
  value: string
  /** The value's own glyph, on its row and on the trigger while it is picked. */
  icon?: IconName
  disabled?: boolean
  disabledReason?: string
}

type ChoiceOption = string | Choice | { label: string; options: readonly Choice[] }

/** One value picked from `options`, its label on the trigger, as a sort or a filter is (L127). */
interface ChoiceMenuProps {
  id?: string
  label: string
  options: readonly ChoiceOption[]
  value?: string
  defaultValue?: string
  defaultOpen?: boolean
  onValueChange?: (value: string) => void
  disabled?: boolean
  disabledReason?: string
  /** `sm` beside an `sm` header or in a toolbar; default among default rows, such as a table's cells. */
  triggerSize?: ButtonSize
  /** What the value sets, such as a filter or a zoom, leading it on the trigger as a command's glyph does. */
  icon?: IconName
  /**
   * The picked value's glyph and a chevron in place of its name, for a floating toolbar that switches
   * tools. The menu opens above the toolbar, from the glyph's edge.
   */
  iconOnly?: boolean
  actions?: never
  children?: never
}

/**
 * Base UI's Menu: `actions` behind a trigger, `options` for one value picked behind a trigger that
 * shows it, or `MenuItem` children drawn open in place.
 */
export function Menu(props: InlineMenuProps | TriggeredMenuProps | ChoiceMenuProps) {
  if (props.options)
    return (
      <ChoiceMenu
        id={props.id}
        label={props.label}
        options={props.options}
        value={props.value}
        defaultValue={props.defaultValue}
        defaultOpen={props.defaultOpen}
        onValueChange={props.onValueChange}
        disabled={props.disabled}
        disabledReason={props.disabledReason}
        triggerSize={props.triggerSize}
        icon={props.icon}
        iconOnly={props.iconOnly}
      />
    )
  if (props.actions)
    return (
      <TriggeredMenu
        label={props.label}
        disabled={props.disabled}
        disabledReason={props.disabledReason}
        actions={props.actions}
        icon={props.icon}
        open={props.open}
        onOpenChange={props.onOpenChange}
        align={props.align}
        heading={props.heading}
        search={props.search}
        triggerSize={props.triggerSize}
        triggerVariant={props.triggerVariant}
        triggerShape={props.triggerShape}
        triggerText={props.triggerText}
      />
    )
  return (
    <MenuSurface label={props.label} defaultValue={props.defaultValue}>
      {props.children}
    </MenuSurface>
  )
}

function actionRows(actions: readonly MenuAction[]): ReactNode {
  return actions.map((action) => (
    <Fragment key={action.id}>
      {action.separatorBefore && <BaseMenu.Separator className={styles.separator} />}
      {action.headingBefore && (
        <div className={popup.heading} role='presentation'>
          {action.headingBefore}
        </div>
      )}
      {action.children ? (
        <MenuSubmenu label={action.label} icon={action.icon} onOpen={action.onOpen}>
          {action.loading ? (
            <PopupLoading />
          ) : action.error !== undefined ? (
            <PopupFailure
              message={action.error}
              retry={
                <BaseMenu.Item
                  className={styles.menuItem}
                  closeOnClick={false}
                  label='Retry'
                  onClick={action.onRetry}
                >
                  <Icon name='I065' />
                  <span className={popup.label}>Retry</span>
                </BaseMenu.Item>
              }
            />
          ) : (
            actionRows(action.children)
          )}
        </MenuSubmenu>
      ) : (
        <MenuItem
          label={action.label}
          icon={action.icon}
          checked={action.checked}
          disabled={action.disabled}
          disabledReason={action.disabledReason}
          destructive={action.destructive}
          accent={action.accent}
          external={action.external}
          href={action.href}
          onSelect={action.onSelect}
        />
      )}
    </Fragment>
  ))
}

/** A boundary: the popup's portal renders it only while the menu is open. */
function MenuActionRows({ actions }: { actions: MenuActions }) {
  return actionRows(typeof actions === 'function' ? actions() : actions)
}

function TriggeredMenu({
  label,
  disabled,
  disabledReason,
  actions,
  icon,
  open,
  onOpenChange,
  align,
  heading,
  search,
  triggerSize = 'sm',
  triggerVariant = 'default',
  triggerShape,
  triggerText,
}: TriggeredMenuProps) {
  const { trigger, container, opener } = usePopoverContainer()
  const empty = typeof actions !== 'function' && !actions.length && !search
  const control =
    icon && !triggerText ? (
      <ButtonSlot.Provider value={{ render: <BaseMenu.Trigger ref={trigger} /> }}>
        <Button
          size={triggerSize}
          shape={triggerShape}
          label={label}
          iconLeft={icon}
          disabled={disabled || empty}
        />
      </ButtonSlot.Provider>
    ) : (
      <ButtonSlot.Provider
        value={{
          render: <BaseMenu.Trigger ref={trigger} aria-label={triggerText ? label : undefined} />,
        }}
      >
        <Button
          variant={triggerVariant}
          size={triggerSize}
          iconLeft={icon ?? undefined}
          disabled={disabled || empty}
        >
          {triggerText ?? label}
        </Button>
      </ButtonSlot.Provider>
    )
  const menu = (
    <BaseMenu.Root
      modal={false}
      open={open}
      disabled={disabled}
      onOpenChange={(next, details) => {
        if (!next && details.reason === 'item-press') opener.current?.focus({ preventScroll: true })
        onOpenChange?.(next)
      }}
    >
      {disabled && disabledReason ? (
        <Tooltip label={disabledReason} disabledControl>
          {control}
        </Tooltip>
      ) : (
        control
      )}
      <MenuPopup label={label} container={container} align={align} searchLabel={search?.label}>
        {heading && <div className={popup.heading}>{heading}</div>}
        <MenuActionRows actions={actions} />
      </MenuPopup>
    </BaseMenu.Root>
  )
  if (!search) return menu
  return (
    <SearchableMenu.Provider value>
      <BaseMenu.FilterProvider
        filter={null}
        autoHighlight
        value={search.value}
        onValueChange={search.onValueChange}
      >
        {menu}
      </BaseMenu.FilterProvider>
    </SearchableMenu.Provider>
  )
}

interface PointerContextMenuProps {
  label: string
  actions: MenuActions
  onOpenChange?: (open: boolean) => void
  children: ReactNode
  point?: never
}

interface PointContextMenuProps {
  label: string
  actions: MenuActions
  /** The viewport point the rows open from, such as a secondary click the caller measured; `null` closes the menu. */
  point: { x: number; y: number } | null
  onClose: () => void
  /** Receives the open popup, for a caller that tells its own outside presses apart from the rows. */
  popupRef?: RefObject<HTMLDivElement | null>
  children?: never
}

/**
 * Base UI's ContextMenu: the same rows as `Menu`, opened by a secondary click on `children`, or at
 * `point` for a surface that decides its own secondary click, such as a canvas or a spreadsheet cell.
 */
export function ContextMenu(props: PointerContextMenuProps | PointContextMenuProps) {
  const { trigger, container } = usePopoverContainer()
  const x = props.point?.x ?? 0
  const y = props.point?.y ?? 0
  const anchor = useMemo(
    () => ({ getBoundingClientRect: () => DOMRect.fromRect({ x, y, width: 0, height: 0 }) }),
    [x, y]
  )
  if (props.point === undefined) {
    const { onOpenChange } = props
    return (
      <BaseContextMenu.Root onOpenChange={(open) => onOpenChange?.(open)}>
        <BaseContextMenu.Trigger ref={trigger} className={styles.contextTrigger}>
          {props.children}
        </BaseContextMenu.Trigger>
        <MenuPopup label={props.label} container={container}>
          <MenuActionRows actions={props.actions} />
        </MenuPopup>
      </BaseContextMenu.Root>
    )
  }
  const { onClose } = props
  return (
    <>
      <span ref={trigger} hidden />
      <BaseMenu.Root
        modal={false}
        open={props.point !== null}
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
      >
        <MenuPopup
          label={props.label}
          container={container}
          anchor={anchor}
          popupRef={props.popupRef}
        >
          <MenuActionRows actions={props.actions} />
        </MenuPopup>
      </BaseMenu.Root>
    </>
  )
}

interface MenuPopupProps {
  label: string
  container: HTMLElement | null
  submenu?: boolean
  searchLabel?: string
  side?: 'top'
  align?: 'start' | 'end'
  /** A point to open from in place of the trigger, which then adds no offset. */
  anchor?: { getBoundingClientRect: () => DOMRect }
  popupRef?: RefObject<HTMLDivElement | null>
  children: ReactNode
}

/** Base UI measures the submenu from its item; Paper measures the gap between panel borders. */
function panelSpacing(panel: HTMLDivElement | null | undefined) {
  if (!panel) return { gap: registry.offsetPopup, edge: 0 }
  const style = getComputedStyle(panel)
  const gap = Number.parseFloat(style.paddingInlineStart)
  return {
    gap,
    edge: gap + Number.parseFloat(style.borderInlineStartWidth),
  }
}

function MenuPopup({
  label,
  container,
  submenu,
  searchLabel,
  side,
  align = 'start',
  anchor,
  popupRef,
  children,
}: MenuPopupProps) {
  const scrollEdges = useScrollEdges<HTMLDivElement>()
  const searchEdges = useScrollEdges<HTMLInputElement>('horizontal')
  const searchable = useContext(SearchableMenu)
  const parent = useContext(FloatingMenu)
  const panel = useRef<HTMLDivElement>(null)
  const setPanel = useCallback(
    (node: HTMLDivElement | null) => {
      panel.current = node
      if (popupRef) popupRef.current = node
    },
    [popupRef]
  )
  if (!container) return null
  return (
    <FloatingMenu.Provider value={panel}>
      <BaseMenu.Portal container={container}>
        <BaseMenu.Positioner
          className={popup.positioner}
          anchor={anchor}
          side={submenu ? 'inline-end' : (side ?? (searchable ? 'top' : 'bottom'))}
          align={align}
          sideOffset={
            submenu
              ? () => {
                  const { gap, edge } = panelSpacing(parent?.current)
                  return edge + gap
                }
              : anchor
                ? 0
                : registry.offsetPopup
          }
          alignOffset={submenu ? () => -panelSpacing(parent?.current).edge : 0}
          collisionPadding={registry.insetPopup}
        >
          <BaseMenu.Popup
            ref={setPanel}
            data-searchable={searchable || undefined}
            aria-label={searchLabel ? label : undefined}
            className={styles.menu}
            data-material='floating'
            data-elevation='menu'
          >
            {searchLabel && (
              <>
                <MenuSearchField
                  input={
                    <BaseMenu.Input
                      ref={searchEdges}
                      aria-label={searchLabel}
                      placeholder={searchLabel}
                    />
                  }
                />
                <BaseMenu.Empty className={popup.heading}>No matches</BaseMenu.Empty>
              </>
            )}
            <BaseMenu.List ref={scrollEdges} className={popup.list} aria-label={label}>
              {children}
            </BaseMenu.List>
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </FloatingMenu.Provider>
  )
}

interface MenuSubmenuProps {
  label: string
  icon?: IconName
  onOpen?: () => void
  children: ReactNode
}

/** A group row: its only right-side mark is the chevron that opens it (docs/platform-brief.md L297). */
function MenuSubmenu({ label, icon, onOpen, children }: MenuSubmenuProps) {
  const { trigger, container } = usePopoverContainer()
  return (
    <BaseMenu.SubmenuRoot onOpenChange={(open) => open && onOpen?.()}>
      <BaseMenu.SubmenuTrigger
        ref={trigger}
        render={<button type='button' />}
        nativeButton
        className={styles.menuItem}
        label={label}
      >
        {icon && <Icon name={icon} />}
        <span className={popup.label}>
          <OverflowText text={label} />
        </span>
        <span className={styles.trailing}>
          <Icon name='I032' />
        </span>
      </BaseMenu.SubmenuTrigger>
      <MenuPopup label={label} container={container} submenu>
        {children}
      </MenuPopup>
    </BaseMenu.SubmenuRoot>
  )
}

interface MenuSurfaceProps {
  label: string
  children: ReactNode
  defaultValue?: string
}

function MenuSurface({ label, children, defaultValue }: MenuSurfaceProps) {
  const [value, select] = useState(defaultValue)
  const [navigating, setNavigating] = useState(false)
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key.startsWith('Arrow')) {
      setNavigating(true)
      return
    }
    const rows = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role^=menuitem]')
    )
    const index = rows.findIndex((row) => row === document.activeElement)
    const next =
      event.key === 'Home'
        ? rows[0]
        : event.key === 'End'
          ? rows.at(-1)
          : /^\S$/.test(event.key)
            ? [...rows.slice(index + 1), ...rows.slice(0, index + 1)].find((row) =>
                row.textContent.trim().toLowerCase().startsWith(event.key.toLowerCase())
              )
            : undefined
    if (!next) return
    event.preventDefault()
    setNavigating(true)
    next.focus()
  }
  return (
    <InlineMenu.Provider value={{ value, select }}>
      <Toolbar.Root
        orientation='vertical'
        role='menu'
        aria-label={label}
        className={styles.menu}
        data-navigating={navigating || undefined}
        data-material='floating'
        data-elevation='menu'
        onKeyDown={navigate}
        onPointerMove={() => setNavigating(false)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setNavigating(false)
        }}
      >
        {children}
      </Toolbar.Root>
    </InlineMenu.Provider>
  )
}

interface MenuItemProps {
  destructive?: boolean
  accent?: boolean
  external?: boolean
  label: string
  icon?: IconName
  checked?: boolean
  disabled?: boolean
  disabledReason?: string
  value?: string
  selected?: boolean
  href?: string
  onSelect?: () => void
}

export function MenuItem({
  label,
  icon,
  destructive,
  accent,
  external,
  value,
  selected,
  checked,
  disabled,
  disabledReason,
  href,
  onSelect,
}: MenuItemProps) {
  const inline = useContext(InlineMenu)
  const floating = useContext(FloatingMenu)
  const choice = value !== undefined || selected !== undefined
  const active =
    checked ?? (inline?.value === undefined ? selected : inline.value === (value ?? label))
  function explain(item: ReactElement) {
    return disabled && disabledReason ? <Tooltip label={disabledReason}>{item}</Tooltip> : item
  }
  const content = (
    <>
      {icon && <Icon name={icon} />}
      <span className={popup.label}>
        <OverflowText text={label} />
      </span>
      {external && (
        <span className={styles.trailing}>
          <Icon name='I030' />
        </span>
      )}
    </>
  )
  if (floating) {
    if (href !== undefined)
      return (
        <BaseMenu.LinkItem
          render={<Link href={href} />}
          className={styles.menuItem}
          label={label}
          closeOnClick
        >
          {content}
        </BaseMenu.LinkItem>
      )
    if (checked !== undefined)
      return explain(
        <BaseMenu.CheckboxItem
          checked={checked}
          disabled={disabled}
          onClick={onSelect}
          label={label}
          className={styles.menuItem}
        >
          {content}
          <BaseMenu.CheckboxItemIndicator className={popup.indicator}>
            <Icon name='I072' />
          </BaseMenu.CheckboxItemIndicator>
        </BaseMenu.CheckboxItem>
      )
    if (choice)
      return explain(
        <BaseMenu.RadioItem
          disabled={disabled}
          value={value ?? label}
          onClick={onSelect}
          closeOnClick
          label={label}
          className={styles.menuItem}
          data-option={value !== undefined || undefined}
        >
          {content}
          <BaseMenu.RadioItemIndicator className={popup.indicator}>
            <Icon name='I072' />
          </BaseMenu.RadioItemIndicator>
        </BaseMenu.RadioItem>
      )
    return explain(
      <BaseMenu.Item
        data-destructive-quiet={destructive || undefined}
        data-accent={accent || undefined}
        disabled={disabled}
        className={styles.menuItem}
        label={label}
        onClick={onSelect}
      >
        {content}
      </BaseMenu.Item>
    )
  }
  function choose() {
    if (choice) inline?.select(value ?? label)
    onSelect?.()
  }
  const row = (
    <>
      {content}
      {active && <Icon name='I072' />}
    </>
  )
  if (!inline)
    return explain(
      <button
        type='button'
        className={styles.menuItem}
        data-menu-row=''
        data-destructive-quiet={destructive || undefined}
        data-accent={accent || undefined}
        disabled={disabled}
        aria-pressed={checked !== undefined || choice ? Boolean(active) : undefined}
        onClick={choose}
      >
        {row}
      </button>
    )
  return explain(
    <Toolbar.Button
      data-destructive-quiet={destructive || undefined}
      data-accent={accent || undefined}
      disabled={disabled}
      className={styles.menuItem}
      data-option={value !== undefined || undefined}
      role={checked !== undefined ? 'menuitemcheckbox' : choice ? 'menuitemradio' : 'menuitem'}
      aria-checked={choice || checked !== undefined ? Boolean(active) : undefined}
      onClick={choose}
    >
      {row}
    </Toolbar.Button>
  )
}

function ChoiceMenu({
  id,
  label,
  options,
  value: controlledValue,
  defaultValue,
  defaultOpen = false,
  onValueChange,
  disabled,
  disabledReason,
  triggerSize = 'sm',
  icon,
  iconOnly,
}: ChoiceMenuProps) {
  const [localValue, setLocalValue] = useState(defaultValue)
  const selection = controlledValue ?? localValue
  const choices = options.flatMap((option): readonly Choice[] =>
    typeof option === 'string'
      ? [{ label: option, value: option }]
      : 'options' in option
        ? option.options
        : [option]
  )
  const selected = choices.find((choice) => choice.value === selection) ?? choices[0]
  const { trigger, container } = usePopoverContainer()
  function change(next: string) {
    if (controlledValue === undefined) setLocalValue(next)
    onValueChange?.(next)
  }
  const name = selected ? `${label}: ${selected.label}` : label
  const glyph = selected?.icon ?? icon
  const inert = disabled || !choices.length
  const control = (
    <ButtonSlot.Provider
      value={{ render: <BaseMenu.Trigger id={id} ref={trigger} aria-label={name} /> }}
    >
      {iconOnly && glyph ? (
        <Button
          size={triggerSize}
          disabled={inert}
          label={selected?.label || label}
          aria-label={name}
          iconLeft={glyph}
          iconRight='I051'
        />
      ) : (
        <Button size={triggerSize} disabled={inert} iconLeft={glyph}>
          {selected?.label || label}
        </Button>
      )}
    </ButtonSlot.Provider>
  )
  return (
    <BaseMenu.Root
      modal={false}
      disabled={disabled}
      defaultOpen={defaultOpen && choices.length > 0 && !disabled}
    >
      {disabled && disabledReason ? (
        <Tooltip label={disabledReason} disabledControl>
          {control}
        </Tooltip>
      ) : (
        control
      )}
      <MenuPopup
        label={label}
        container={container}
        side={iconOnly ? 'top' : undefined}
        align={iconOnly ? 'start' : 'end'}
      >
        <BaseMenu.RadioGroup value={selected?.value} onValueChange={change}>
          {options.map((option) => {
            if (typeof option === 'string')
              return <MenuItem key={option} label={option} value={option} />
            if ('options' in option)
              return (
                <MenuSubmenu key={option.label} label={option.label}>
                  <BaseMenu.RadioGroup value={selected?.value} onValueChange={change}>
                    {option.options.map((choice) => (
                      <MenuItem
                        key={choice.value}
                        label={choice.label}
                        icon={choice.icon}
                        value={choice.value}
                        disabled={choice.disabled}
                        disabledReason={choice.disabledReason}
                      />
                    ))}
                  </BaseMenu.RadioGroup>
                </MenuSubmenu>
              )
            return (
              <MenuItem
                key={option.value}
                label={option.label}
                icon={option.icon}
                value={option.value}
                disabled={option.disabled}
                disabledReason={option.disabledReason}
              />
            )
          })}
        </BaseMenu.RadioGroup>
      </MenuPopup>
    </BaseMenu.Root>
  )
}
