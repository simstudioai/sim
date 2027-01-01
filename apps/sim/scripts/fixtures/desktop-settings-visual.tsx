import { useEffect } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider, useTheme } from 'next-themes'
import {
  AppRouterContext,
  type AppRouterInstance,
} from 'next/dist/shared/lib/app-router-context.shared-runtime'
import {
  PathnameContext,
  PathParamsContext,
} from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import { NuqsAdapter } from 'nuqs/adapters/react'
import { createRoot } from 'react-dom/client'
import { SettingsHeaderProvider, SettingsHeaderShell } from '@/components/settings/settings-header'
import { SettingsSectionProvider } from '@/components/settings/settings-panel'
import { Browser } from '@/app/workspace/[workspaceId]/settings/components/browser/browser'
import { Desktop } from '@/app/workspace/[workspaceId]/settings/components/desktop/desktop'
import { resolveSettingsSection } from '@/app/workspace/[workspaceId]/settings/navigation'

/**
 * The desktop-only settings pages (Desktop, with its allowed folders, and Browser, with its
 * passwords), under the settings header as a settings route renders them, reading the real
 * desktop bridge. `?section=browser` picks Browser; the page's own query keys (`browserView`)
 * open its sub-views. The desktop's visual-review captures drive it.
 */

const WORKSPACE_ID = 'visual-review'
const SECTION =
  new URLSearchParams(location.search).get('section') === 'browser' ? 'browser' : 'desktop'

const router: AppRouterInstance = {
  back: () => undefined,
  forward: () => undefined,
  refresh: () => undefined,
  push: () => undefined,
  replace: () => undefined,
  prefetch: () => undefined,
  bfcacheId: 'visual-review',
}

type FixtureGlobals = typeof globalThis & { setFixtureTheme?: (theme: 'light' | 'dark') => void }

function SettingsFixture() {
  const { setTheme } = useTheme()
  useEffect(() => {
    ;(globalThis as FixtureGlobals).setFixtureTheme = setTheme
  }, [setTheme])
  const resolved = resolveSettingsSection(SECTION)
  return (
    <div className='flex h-screen flex-col bg-[var(--bg)]' data-ready=''>
      <SettingsHeaderProvider>
        <SettingsHeaderShell meta={resolved?.meta}>
          <SettingsSectionProvider
            section={SECTION}
            meta={resolved ? { label: resolved.meta.title } : undefined}
          >
            {SECTION === 'browser' ? <Browser /> : <Desktop />}
          </SettingsSectionProvider>
        </SettingsHeaderShell>
      </SettingsHeaderProvider>
    </div>
  )
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const root = document.getElementById('root')
if (!root) throw new Error('Missing fixture root')
createRoot(root).render(
  <AppRouterContext.Provider value={router}>
    <PathParamsContext.Provider value={{ workspaceId: WORKSPACE_ID, section: SECTION }}>
      <PathnameContext.Provider value={`/workspace/${WORKSPACE_ID}/settings/${SECTION}`}>
        <NuqsAdapter>
          <QueryClientProvider client={queryClient}>
            <ThemeProvider attribute='class' defaultTheme='light' enableSystem={false}>
              <SettingsFixture />
            </ThemeProvider>
          </QueryClientProvider>
        </NuqsAdapter>
      </PathnameContext.Provider>
    </PathParamsContext.Provider>
  </AppRouterContext.Provider>
)
