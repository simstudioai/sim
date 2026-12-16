import { createContext, type ReactElement } from 'react'

/**
 * EMCN-internal: a menu, popover or picker renders its Base UI trigger through the {@link Button}
 * inside this provider, so every trigger is the one Button without the public API taking `render`.
 * `solid` paints a destructive button solid, which only a dialog's primary slot does (L475). `nested`
 * names the size of the control a Button sits inside and sizes and insets it to match, exactly as a
 * row's options button (L445): a field's reveal and copy nest in a default control, an email chip's
 * × in a small one. Not in the package's exports.
 */
export const ButtonSlot = createContext<{
  render?: ReactElement
  solid?: boolean
  nested?: 'default' | 'sm'
} | null>(null)
