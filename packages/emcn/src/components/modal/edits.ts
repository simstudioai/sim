'use client'

import * as React from 'react'

/**
 * Tells the nearest `ChipModal` that the person changed a value in it, so a failed footer action's
 * error clears. Every `ModalContent` resets it to `null`, so a control in a nested dialog never
 * reaches the dialog underneath.
 */
export const ModalEditContext = React.createContext<(() => void) | null>(null)

/**
 * What a control that changes a value without a native `input` event (a Radix checkbox or switch,
 * a menu of options) calls when the person changes it. A no-op outside a `ChipModal`.
 */
export function useNotifyModalEdit(): () => void {
  return React.useContext(ModalEditContext) ?? noop
}

function noop() {}
