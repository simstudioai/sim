'use client'

import { type MouseEventHandler, type ReactNode, useContext } from 'react'
import { useRender } from '@base-ui/react/use-render'
import Link from 'next/link'
import { Avatar } from '#emcn/components/avatar/avatar'
import styles from '#emcn/components/button/button.module.css'
import { ButtonSlot } from '#emcn/components/button/trigger-slot'
import type { IconName } from '#emcn/components/icon/icon'
import { Icon } from '#emcn/components/icon/icon'
import { ContextMenu, Menu, type MenuAction } from '#emcn/components/menu/menu'
import { OverflowText } from '#emcn/components/overflow-text/overflow-text'
import { Spinner } from '#emcn/components/status/status'
import { Tooltip, TooltipScope } from '#emcn/components/tooltip/tooltip'
import { isAbsoluteHref } from '#emcn/lib/navigation'

type ButtonVariant = 'default' | 'outline' | 'primary' | 'destructive'
export type ButtonSize = 'sm' | 'default'
/**
 * An interface icon, a provider's mark, `sim` for the Sim logo case (L207), or an avatar: a
 * person's photo (full radius) or an organization's logo (logo radius) at icon size (L145).
 */
export type ButtonIcon =
  | IconName
  | { providerId: string }
  | 'sim'
  | { avatar: string; src?: string; organization?: boolean }

interface ButtonBase {
  size?: ButtonSize
  /** Rounded ends, for the composer's controls (L309). */
  shape?: 'round'
  iconLeft?: ButtonIcon
  iconRight?: IconName
  /** Navigates instead of acting: a same-origin path or an absolute URL (opened in a new tab). */
  href?: string
  /** Opens a same-origin `href` in a new tab too, as "Open in new tab" does (L186). */
  target?: '_blank'
  /** Marks the current page or the open item. */
  selected?: boolean
  disabled?: boolean
  /** Why a disabled button is unavailable, in the shared tooltip for pointer and keyboard. */
  disabledReason?: string
  submit?: boolean
  onClick?: MouseEventHandler<HTMLButtonElement>
  /** Menu entries behind a "…" that replaces the button's right edge on hover, and on a secondary click (L121, L185). */
  options?: readonly MenuAction[] | (() => readonly MenuAction[])
  /** A state in the options slot: options-on-hover > loading/unread > pinned (L197). */
  indicator?: 'pinned' | 'loading' | 'unread'
  /** Removes the item: the left icon turns into × on hover, or with `removeAt: 'end'` a × always sits at the right (L311, L535). */
  onRemove?: () => void
  removeAt?: 'icon' | 'end'
  /** Names the action when several identical buttons sit side by side. */
  'aria-label'?: string
}

/** Only the default (quiet) button may fill its row; a shadow-border button never does (L143). */
type ButtonWidth =
  | { variant?: 'default'; width?: 'wrap' | 'full' }
  | { variant: Exclude<ButtonVariant, 'default'>; width?: 'wrap' }

/** A visible label, or an icon button named by `label`, a menu's with its chevron as `iconRight`. */
type ButtonLabel =
  | { children: string; label?: never }
  | { children?: never; label: string; iconLeft: ButtonIcon }

export type ButtonProps = ButtonBase & ButtonWidth & ButtonLabel

function ButtonIconMark({ icon }: { icon: ButtonIcon }) {
  if (icon === 'sim') return <Icon name='I113' />
  if (typeof icon === 'string') return <Icon name={icon} />
  if ('avatar' in icon)
    return (
      <Avatar
        name={icon.avatar}
        src={icon.src}
        organization={icon.organization}
        size='inline'
        decorative
      />
    )
  return <Icon providerId={icon.providerId} />
}

function Indicator({ kind }: { kind: 'pinned' | 'loading' | 'unread' }) {
  if (kind === 'loading') return <Spinner />
  if (kind === 'unread') return <span className={styles.unread} aria-label='Unread' role='img' />
  return <Icon name='I131' label='Pinned' />
}

const NESTED_IN_SMALL = { nested: 'sm' } as const

/**
 * Nests the Buttons inside it in a small control's end, as an email chip's ×: a size below small,
 * inset `--inset-control-nested` on every side, as a row's options button sits in a row (L311, L445).
 */
export function NestedInSmallControl({ children }: { children: ReactNode }) {
  return <ButtonSlot.Provider value={NESTED_IN_SMALL}>{children}</ButtonSlot.Provider>
}

/**
 * The one button of the design system (docs/platform-brief.md L121). Every action, row, nav
 * destination and icon control is a Button; its look comes only from these props and the token
 * registry (`styles/system.css`), never from the caller.
 */
export function Button({
  children,
  label,
  variant = 'default',
  width = 'wrap',
  size = 'default',
  shape,
  iconLeft,
  iconRight,
  href,
  target,
  selected,
  disabled,
  disabledReason,
  submit,
  onClick,
  options,
  indicator,
  onRemove,
  removeAt = 'icon',
  'aria-label': ariaLabel,
}: ButtonProps): ReactNode {
  const slot = useContext(ButtonSlot)
  const insideTooltip = useContext(TooltipScope)
  const name = children ?? label ?? ''
  const showLabel = children !== undefined
  const hasSlot = Boolean(options || indicator || onRemove)
  const content = (
    <>
      {iconLeft && (
        <span className={styles.icon}>
          <ButtonIconMark icon={iconLeft} />
        </span>
      )}
      {showLabel && (
        <span className={styles.label}>
          <OverflowText text={name}>{name}</OverflowText>
        </span>
      )}
      {iconRight && (
        <span className={styles.icon}>
          <Icon name={iconRight} />
        </span>
      )}
    </>
  )
  const element =
    slot?.render ??
    (href ? (
      isAbsoluteHref(href) || target === '_blank' ? (
        <a href={href} target='_blank' rel='noopener noreferrer'>
          {content}
        </a>
      ) : (
        <Link href={href} aria-current={selected ? 'page' : undefined} />
      )
    ) : undefined)
  const button = useRender({
    defaultTagName: 'button',
    render: element,
    props: {
      // Named for a trigger too: left out, it would clear the trigger's own and submit a form.
      type: href && !slot?.render ? undefined : submit ? 'submit' : 'button',
      className: styles.button,
      'data-variant': variant,
      'data-size': size,
      'data-width': width,
      'data-shape': shape,
      // A glyph beside a chevron keeps a text button's padding; a lone glyph is square.
      'data-icon-only': showLabel || iconRight ? undefined : '',
      'data-solid': slot?.solid || undefined,
      'data-nested': slot?.nested || undefined,
      'data-removable': onRemove && removeAt === 'icon' ? '' : undefined,
      // A disabled button's explanation makes its tooltip host the focus stop, which takes its name
      // from this label, so a text button names itself here too.
      'aria-label': ariaLabel ?? (showLabel && !(disabled && disabledReason) ? undefined : name),
      'aria-pressed': !href && !slot && selected !== undefined ? selected : undefined,
      disabled,
      onClick,
      children: content,
    },
  })
  // An icon-only button shows its name on hover and focus; the name is already its accessible
  // label, so the tip is visual only. A tooltip around the button says more and wins.
  const explained =
    disabled && disabledReason ? (
      <Tooltip label={disabledReason} disabledControl>
        {button}
      </Tooltip>
    ) : !showLabel && !hasSlot && !insideTooltip ? (
      <Tooltip label={name} visualOnly>
        {button}
      </Tooltip>
    ) : (
      button
    )
  // A trigger's own content never reads the slot it was given.
  const frame = slot ? (
    <ButtonSlot.Provider value={null}>{explained}</ButtonSlot.Provider>
  ) : (
    explained
  )
  if (!hasSlot) return frame
  const framed = (
    <span
      className={styles.frame}
      data-width={width}
      data-size={size}
      data-slot={options || indicator || (onRemove && removeAt === 'end') ? '' : undefined}
    >
      {frame}
      {onRemove && removeAt === 'icon' && (
        <button
          type='button'
          className={styles.removeIcon}
          aria-label={`Remove ${name}`}
          onClick={onRemove}
        >
          <Icon name='I105' />
        </button>
      )}
      {(options || indicator || (onRemove && removeAt === 'end')) && (
        <span className={styles.slot}>
          {indicator && (
            <span className={styles.indicator} data-hide-on-hover={options ? '' : undefined}>
              <Indicator kind={indicator} />
            </span>
          )}
          {options && (
            <span className={styles.options}>
              <Menu label='Actions' icon='I108' actions={options} />
            </span>
          )}
          {onRemove && removeAt === 'end' && (
            <button
              type='button'
              className={styles.removeEnd}
              aria-label={`Remove ${name}`}
              onClick={onRemove}
            >
              <Icon name='I105' />
            </button>
          )}
        </span>
      )}
    </span>
  )
  if (!options) return framed
  return (
    <ContextMenu label={`Actions for ${name}`} actions={options}>
      {framed}
    </ContextMenu>
  )
}
