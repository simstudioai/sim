'use client'

import { useCallback, useRef, useState } from 'react'

/** Keep a floating control inside its active theme and the nearest native dialog's top layer. */
export function usePopoverContainer() {
  const [container, setContainer] = useState<HTMLElement | null>(null)
  const opener = useRef<HTMLElement>(null)
  const trigger = useCallback((node: HTMLElement | null) => {
    opener.current = node
    const locate = () => setContainer(node?.closest<HTMLElement>('dialog, [data-emcn]') ?? null)
    locate()
    if (!node || node.isConnected) return
    /** A bar that mounts off the page, as a text selection's does, has joined it by its first press. */
    node.addEventListener('pointerdown', locate)
    node.addEventListener('focus', locate)
  }, [])
  return { trigger, container, opener }
}
