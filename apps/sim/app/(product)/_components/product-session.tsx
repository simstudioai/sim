'use client'

import type { ReactNode } from 'react'
import { PlatformSurface } from '@sim/emcn-platform/surface/platform-surface'
import { SuggestionListProvider } from '@/components/file-viewer/rich-markdown-editor/suggestion-list'
import { DesktopHost } from '@/app/(product)/_components/desktop-host/desktop-host'
import { EditorSuggestions } from '@/app/(product)/_components/editor-suggestions/editor-suggestions'
import { NotificationSession } from '@/app/(product)/_components/notification-tray/notification-tray'
import { PlatformShell } from '@/app/(product)/_components/platform-shell/platform-shell'
import { ChatChangesProvider } from '@/app/(product)/_components/session/chat-changes'
import { ComposerDrafts } from '@/app/(product)/_components/session/composer-drafts'
import { ComposerSession } from '@/app/(product)/_components/session/composer-host'
import { InterfacePreferences } from '@/app/(product)/_components/session/interface-preferences'
import { SidebarLayout } from '@/app/(product)/_components/sidebar/sidebar-layout'
import type { Scenario } from '@/app/(product)/_fixtures'
import { useTimeZoneCookie } from '@/app/(product)/_lib/data/home'
import { useShell } from '@/app/(product)/_lib/data/shell-context'
import type { Appearance } from '@/app/(product)/_lib/navigation'
import { SurfaceScopeProvider } from '@/app/(product)/_lib/surface-scope'

export interface SessionFrameProps {
  /** `/o/<organizationId>`: what every organization route's path needs in front of it. */
  routePrefix: string
  /** Above the shell, inside the theme: session states only a live session has. */
  banner?: ReactNode
  /** The `sidebar_collapsed` cookie the server read. Absent means collapse is session state. */
  sidebarCollapsed?: boolean
  children: ReactNode
}

interface SessionTreeProps extends SessionFrameProps {
  theme: Appearance
  /** Example data: its scenario resets the session's preferences. */
  scenario?: Scenario
  /**
   * Example data's session around the shell, which gives it the shell's data and actions. A live
   * session's shell reads them from `LiveProviders`.
   */
  wrapShell?: (shell: ReactNode) => ReactNode
}

/** The providers and shell every session renders, live or example data. */
export function SessionTree({
  children,
  routePrefix,
  banner,
  sidebarCollapsed,
  theme,
  scenario,
  wrapShell,
}: SessionTreeProps) {
  const shell = <PlatformShell banner={banner}>{children}</PlatformShell>
  return (
    <SurfaceScopeProvider routePrefix={routePrefix}>
      <InterfacePreferences key={scenario}>
        <DesktopHost />
        <SidebarLayout initialCollapsed={sidebarCollapsed}>
          <NotificationSession>
            <ChatChangesProvider>
              <ComposerDrafts>
                <ComposerSession>
                  <PlatformSurface theme={theme}>
                    <SuggestionListProvider list={EditorSuggestions}>
                      {wrapShell ? wrapShell(shell) : shell}
                    </SuggestionListProvider>
                  </PlatformSurface>
                </ComposerSession>
              </ComposerDrafts>
            </ChatChangesProvider>
          </NotificationSession>
        </SidebarLayout>
      </InterfacePreferences>
    </SurfaceScopeProvider>
  )
}

/**
 * A live session's shell, over the data `LiveProviders` holds. Every page under it names the browser's
 * time zone for Home's server-rendered greeting.
 */
export function ProductSession({
  routePrefix,
  banner,
  sidebarCollapsed,
  children,
}: SessionFrameProps) {
  const { data } = useShell()
  useTimeZoneCookie()
  return (
    <SessionTree
      routePrefix={routePrefix}
      banner={banner}
      sidebarCollapsed={sidebarCollapsed}
      theme={data.appearance ?? 'system'}
    >
      {children}
    </SessionTree>
  )
}
