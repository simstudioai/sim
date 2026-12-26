'use client'

import type { ReactNode } from 'react'
import { cn } from '@sim/emcn'
import { usePathname } from 'next/navigation'
import { LoadFailureNotices } from '@/components/resource-states'
import { SettingsMobileNavigation } from '@/components/settings/mobile-navigation'
import {
  ACCOUNT_SETTINGS_GROUPS,
  ACCOUNT_SETTINGS_ITEMS,
  ACCOUNT_SETTINGS_PATH_ALIASES,
  getAccountSettingsHref,
  getSelfHostSettingsHref,
  getSettingsSectionMeta,
  parseSettingsPathSection,
  SELFHOST_SETTINGS_GROUPS,
  SELFHOST_SETTINGS_ITEMS,
  SETTINGS_PLANE_CHROME,
  toSettingsHeaderMeta,
} from '@/components/settings/navigation'
import { SettingsHeaderProvider, SettingsHeaderShell } from '@/components/settings/settings-header'
import { SettingsNavigationProvider } from '@/components/settings/settings-navigation-provider'
import { SettingsSectionProvider } from '@/components/settings/settings-panel'
import { SettingsPendingSection } from '@/components/settings/settings-pending-section'
import { SettingsSidebar } from '@/components/settings/settings-sidebar'
import type { DeploymentShape } from '@/lib/api/contracts/workspaces'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { hasDesktopSettings } from '@/lib/desktop'
import { SIDEBAR_NO_MOTION_CLASS } from '@/app/workspace/[workspaceId]/w/components/sidebar/constants'
import { useHydrated } from '@/hooks/use-hydrated'
import { useSeedDeploymentShape } from '@/hooks/use-seed-deployment-shape'
import { useSidebarWidth } from '@/hooks/use-sidebar-width'

interface StandaloneSettingsShellBaseProps {
  children: ReactNode
  /** The server-resolved deployment shape, seeded before the sidebar and sections read it. */
  deployment: DeploymentShape
}

interface AccountSettingsShellProps extends StandaloneSettingsShellBaseProps {
  plane: 'account'
  isSuperUser?: boolean
}

interface SelfHostSettingsShellProps extends StandaloneSettingsShellBaseProps {
  plane: 'selfhost'
}

type StandaloneSettingsShellProps = AccountSettingsShellProps | SelfHostSettingsShellProps

function pendingSectionMeta(plane: 'account' | 'selfhost', section: string) {
  const item = getSettingsSectionMeta(plane, section)
  return item ? toSettingsHeaderMeta(item) : null
}

export function StandaloneSettingsShell(props: StandaloneSettingsShellProps) {
  const { children, plane } = props
  useSeedDeploymentShape(props.deployment)
  const pathname = usePathname()
  const { hosted, billingEnabled } = useDeploymentShape()
  const isSuperUser = plane === 'account' ? (props.isSuperUser ?? false) : false

  useSidebarWidth()

  const desktopSettings = useHydrated() && hasDesktopSettings()
  const accountItems = ACCOUNT_SETTINGS_ITEMS.filter((item) => {
    if (item.id === 'desktop' && !desktopSettings) return false
    if (item.id === 'billing' && !billingEnabled) return false
    if (item.id === 'admin' && !isSuperUser) return false
    return true
  })
  const selfHostItems = SELFHOST_SETTINGS_ITEMS.filter((item) => {
    if (item.id === 'billing' && !billingEnabled) return false
    // Chat keys are issued by the managed service, so there are none to list on
    // a self-hosted deployment — useCopilotKeys is `enabled: hosted` for the
    // same reason. Self-hosters manage their keys on sim.ai.
    if (item.id === 'chat-keys' && !hosted) return false
    return true
  })
  const selfHostSection = parseSettingsPathSection({
    path: pathname,
    items: SELFHOST_SETTINGS_ITEMS,
    defaultSection: 'general',
  })
  const accountSection = parseSettingsPathSection({
    path: pathname,
    items: ACCOUNT_SETTINGS_ITEMS,
    defaultSection: 'general',
    aliases: ACCOUNT_SETTINGS_PATH_ALIASES,
  })
  const activeSection = plane === 'account' ? accountSection : selfHostSection
  const sidebar =
    plane === 'account' ? (
      <SettingsSidebar
        activeSection={accountSection}
        plane={plane}
        groups={ACCOUNT_SETTINGS_GROUPS}
        hrefForSection={getAccountSettingsHref}
        items={accountItems}
      />
    ) : (
      <SettingsSidebar
        activeSection={selfHostSection}
        plane={plane}
        groups={SELFHOST_SETTINGS_GROUPS}
        hrefForSection={getSelfHostSettingsHref}
        items={selfHostItems}
      />
    )

  return (
    <SettingsNavigationProvider>
      <LoadFailureNotices>
        <div className='flex h-dvh w-full overflow-hidden bg-[var(--surface-1)]'>
          {/*
          Mirrors the in-workspace chrome (WorkspaceChrome): a flush, borderless
          sidebar column against the app surface, meeting the content pane on a
          single hairline divider with no gutter. Keep the two in step — a settings
          page should look the same whether it is reached inside a workspace or not.
        */}
          <aside
            className={cn(
              'hidden h-full w-[var(--sidebar-expanded-width)] shrink-0 flex-col overflow-hidden bg-[var(--surface-1)] pt-3 lg:flex',
              SIDEBAR_NO_MOTION_CLASS
            )}
            aria-label={`${SETTINGS_PLANE_CHROME[plane].label} settings navigation`}
          >
            {sidebar}
          </aside>
          {/* Below lg the settings bar names the page, so the shell's breadcrumb steps aside. */}
          <div data-settings-navigation='' className='flex min-w-0 flex-1 flex-col'>
            {plane === 'account' ? (
              <SettingsMobileNavigation
                activeSection={accountSection}
                plane={plane}
                items={accountItems}
                hrefForSection={getAccountSettingsHref}
              />
            ) : (
              <SettingsMobileNavigation
                activeSection={selfHostSection}
                plane={plane}
                items={selfHostItems}
                hrefForSection={getSelfHostSettingsHref}
              />
            )}
            <main className='min-h-0 flex-1 overflow-hidden border-[var(--border)] bg-[var(--bg)] lg:border-l'>
              <SettingsPendingSection resolveMeta={(section) => pendingSectionMeta(plane, section)}>
                <SettingsHeaderProvider>
                  <SettingsHeaderShell>
                    <SettingsSectionProvider plane={plane} section={activeSection}>
                      {children}
                    </SettingsSectionProvider>
                  </SettingsHeaderShell>
                </SettingsHeaderProvider>
              </SettingsPendingSection>
            </main>
          </div>
        </div>
      </LoadFailureNotices>
    </SettingsNavigationProvider>
  )
}
