import { type AnchorHTMLAttributes, forwardRef, type ReactNode, type Ref } from 'react'
import Link, { type LinkProps } from 'next/link'
import { cn } from '../../lib/cn'
import { Button, type ButtonProps, buttonVariants } from '../button/button'
import { useControlTooltip } from '../tooltip/tooltip'

interface TabStripActionButtonProps extends Omit<ButtonProps, 'size' | 'iconPadding'> {
  /** Accessible name for the icon action. */
  'aria-label': string
  href?: never
}

interface TabStripActionLinkProps
  extends
    Omit<LinkProps, 'children'>,
    Omit<AnchorHTMLAttributes<HTMLAnchorElement>, keyof LinkProps | 'children'> {
  /** Accessible name for the icon action; say so when it opens a new tab. */
  'aria-label': string
  href: string
  variant?: ButtonProps['variant']
  children?: ReactNode
}

export type TabStripActionProps = TabStripActionButtonProps | TabStripActionLinkProps

/**
 * Icon action beside a tab strip's tabs: the platform's 28px round icon button
 * (`Button size='icon'`), `quiet` unless the caller picks another variant, so a
 * panel header's actions, its new-tab button and the tabs' close buttons share
 * one shape. It centres in the strip's band.
 *
 * Given an `href` it is a real link with the same chrome, so Cmd-click, middle-click, "Copy link"
 * and the status-bar preview all work; use it for an action that goes somewhere.
 *
 * @example <TabStripAction aria-label='Export' onClick={onExport}><Download /></TabStripAction>
 * @example <TabStripAction href={pageHref} target='_blank' aria-label='Open in new tab'><ArrowUpRight /></TabStripAction>
 */
export const TabStripAction = forwardRef<
  HTMLButtonElement | HTMLAnchorElement,
  TabStripActionProps
>((props, ref) => {
  if (props.href !== undefined) {
    return <TabStripActionLink {...props} ref={ref as Ref<HTMLAnchorElement>} />
  }
  const { variant = 'quiet', ...rest } = props
  return <Button {...rest} ref={ref as Ref<HTMLButtonElement>} variant={variant} size='icon' />
})

TabStripAction.displayName = 'TabStripAction'

const TabStripActionLink = forwardRef<HTMLAnchorElement, TabStripActionLinkProps>(
  function TabStripActionLink({ variant = 'quiet', className, children, ...props }, ref) {
    const { triggerProps, tooltip } = useControlTooltip(props['aria-label'], false, props)
    return (
      <Link
        ref={ref}
        className={cn(buttonVariants({ variant, size: 'icon' }), className)}
        {...props}
        {...triggerProps}
      >
        {children}
        {tooltip}
      </Link>
    )
  }
)
