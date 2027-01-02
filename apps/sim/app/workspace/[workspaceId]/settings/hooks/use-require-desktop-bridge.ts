'use client'

import { useEffect } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { getDesktopBridge } from '@/lib/desktop'

/**
 * Sends a desktop-only settings page to General outside the desktop app. General sits beside
 * every desktop section, so only the last path segment changes.
 */
export function useRequireDesktopBridge() {
  const pathname = usePathname()
  const router = useRouter()

  useEffect(() => {
    if (!getDesktopBridge()) router.replace(pathname.replace(/\/[^/]+$/, '/general'))
  }, [router, pathname])
}
