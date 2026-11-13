import { createContext, type ReactElement } from 'react'

/**
 * EMCN-internal: a menu, popover or picker renders its Base UI trigger through the {@link Button}
 * inside this provider, so every trigger is the one Button without the public API taking `render`.
 * `solid` paints a destructive button solid, which only a dialog's primary slot does (L475). `nested`
 * sizes and insets a control that sits inside another control's edge, such as a field's reveal and
 * copy, exactly as a row's options button (L445). Not in the package's exports.
 */
export const ButtonSlot = createContext<{
  render?: ReactElement
  solid?: boolean
  nested?: boolean
} | null>(null)
