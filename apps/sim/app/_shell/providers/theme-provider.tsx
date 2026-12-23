'use client'

import type { ThemeProviderProps } from 'next-themes'
import { ThemeProvider as NextThemesProvider } from 'next-themes'
import { usePathname } from 'next/navigation'

/**
 * First path segments whose pages pin the light token layer in their own
 * shell: the chat interfaces, the human-in-the-loop resume pages and the
 * public file view. Auth pages are not listed: `@sim/auth-ui` follows the
 * visitor's theme. Segments, not prefixes: they are matched by set
 * membership, so `f` covers `/f/<token>` and needs no trailing slash.
 */
const LIGHT_SEGMENTS = ['chat', 'resume', 'f'] as const

/**
 * Path segments rendered light regardless of the visitor's theme.
 *
 * These pages pin `light` on a wrapper *inside* the page, which leaves
 * `<html>` on the visitor's theme. Forcing the theme here puts the same
 * layer on `<html>`, so root-level chrome — scrollbars, `color-scheme`, and
 * anything portalled to `<body>` such as the cookie consent banner — matches
 * the page it sits on instead of contradicting it.
 */
export const LIGHT_MODE_SEGMENTS: ReadonlySet<string> = new Set(LIGHT_SEGMENTS)

export function ThemeProvider({ children, ...props }: ThemeProviderProps) {
  const pathname = usePathname()

  const forcedTheme = LIGHT_MODE_SEGMENTS.has(pathname.split('/')[1]) ? 'light' : undefined

  return (
    <NextThemesProvider
      attribute='class'
      defaultTheme='system'
      enableSystem
      disableTransitionOnChange
      storageKey='sim-theme'
      forcedTheme={forcedTheme}
      {...props}
    >
      {children}
    </NextThemesProvider>
  )
}
