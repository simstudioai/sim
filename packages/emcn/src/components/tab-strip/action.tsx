import { forwardRef } from 'react'
import { Button, type ButtonProps } from '../button/button'

export interface TabStripActionProps extends Omit<ButtonProps, 'size' | 'iconPadding'> {
  /** Accessible name for the icon action. */
  'aria-label': string
}

/**
 * Icon action beside a tab strip's tabs: the platform's 28px round icon button
 * (`Button size='icon'`), `quiet` unless the caller picks another variant, so a
 * panel header's actions, its new-tab button and the tabs' close buttons share
 * one shape. It centres in the strip's band.
 *
 * @example <TabStripAction aria-label='Export' onClick={onExport}><Download /></TabStripAction>
 */
export const TabStripAction = forwardRef<HTMLButtonElement, TabStripActionProps>(
  ({ variant = 'quiet', ...props }, ref) => (
    <Button {...props} ref={ref} variant={variant} size='icon' />
  )
)

TabStripAction.displayName = 'TabStripAction'
