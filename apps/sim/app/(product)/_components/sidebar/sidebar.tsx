'use client'

import { Activity, type ReactNode, useRef } from 'react'
import { Button } from '@sim/emcn/button'
import { ContextActionMenu } from '@sim/emcn/menu/action-menu'
import { ScrollArea } from '@sim/emcn/scroll-area'
import { platformDestinations } from '@/app/(product)/_components/destinations'
import { OrganizationMenu } from '@/app/(product)/_components/organization-menu/organization-menu'
import { useInterfacePreferences } from '@/app/(product)/_components/session/interface-preferences'
import { SettingsNavigation } from '@/app/(product)/_components/settings-navigation/settings-navigation'
import { AccountMenu } from '@/app/(product)/_components/sidebar/account-menu'
import { ChatsSection } from '@/app/(product)/_components/sidebar/chats-section'
import { HelpMenu } from '@/app/(product)/_components/sidebar/help-menu'
import { linkMenuActions } from '@/app/(product)/_components/sidebar/row-links'
import styles from '@/app/(product)/_components/sidebar/sidebar.module.css'
import { WorkspacesSection } from '@/app/(product)/_components/sidebar/workspaces-section'
import type { ShellActions, ShellChat, ShellData } from '@/app/(product)/_lib/data/models/shell'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import type { ShellDestination } from '@/app/(product)/_lib/shared/shell'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { workspaceLocation } from '@/app/(product)/_lib/workspace-navigation'

interface SidebarProps {
  data: ShellData | null
  actions: ShellActions
  chats: readonly ShellChat[]
  activeChat?: string
  pathname: string
  settingsSection?: string
  toolbar?: ReactNode
  onBack: () => void
  navigate: (href: string) => void
  onNavigate: () => void
}

/**
 * The Platform sidebar (docs/platform-brief.md L103–209). From the top: the organization menu with
 * search and collapse, Home (always visible), then one scrolling region from the other destinations
 * to the end of Chats, and the account and help buttons fixed at the foot. Every control is a Button.
 */
export function Sidebar({
  data,
  actions,
  chats,
  activeChat,
  pathname,
  settingsSection,
  toolbar,
  onBack,
  navigate,
  onNavigate,
}: SidebarProps) {
  const settings = Boolean(settingsSection)
  const activeWorkspace = workspaceLocation(pathname)?.id
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  const header = useRef<HTMLDivElement>(null)
  const footer = useRef<HTMLElement>(null)
  const cancelWarm = useRef<(() => void) | null>(null)
  const preferences = useInterfacePreferences()
  const accountPhoto = preferences?.picture ?? data?.user.image ?? undefined
  const accountName = preferences?.profileName ?? data?.user.name ?? ''
  const destinations: readonly ShellDestination[] =
    data?.destinations ?? platformDestinations(scope)
  const home = destinations.find((item) => item.id === 'home')
  const rest = destinations.filter((item) => item.id !== 'home' && item.id !== 'settings')

  function destination(item: ShellDestination) {
    const selected = pathname === item.value || pathname.startsWith(`${item.value}/`)
    return (
      <ContextActionMenu
        key={item.id}
        label={`Actions for ${item.label}`}
        actions={() => linkMenuActions(item.value)}
      >
        <div
          className={styles.prefetch}
          onPointerEnter={() => {
            if (!selected) cancelWarm.current = actions.warmDestination?.(item.id) ?? null
          }}
          onPointerLeave={() => cancelWarm.current?.()}
        >
          <Button width='full' href={hrefFor(item.value)} selected={selected} iconLeft={item.icon}>
            {item.label}
          </Button>
        </div>
      </ContextActionMenu>
    )
  }

  return (
    <aside className={styles.sidebar} data-material='shell' aria-label='Platform sidebar'>
      <div ref={header} className={styles.header}>
        {settings ? (
          <Button iconLeft='I093' onClick={onBack}>
            Back to app
          </Button>
        ) : (
          <OrganizationMenu
            anchor={header}
            organization={data?.organization}
            actions={actions.organization}
            onSettings={() => navigate(surfaceHref(scope, '/settings/members'))}
            onOpen={() => actions.warmSettings?.('members')}
          />
        )}
        {toolbar}
      </div>
      <div
        className={styles.body}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest('a[href]')) onNavigate()
        }}
      >
        <Activity mode={settings ? 'hidden' : 'visible'}>
          <nav className={styles.nav} aria-label='Main navigation'>
            {home && destination(home)}
            <ScrollArea label='Platform navigation' hideScrollbar>
              <div className={styles.sections}>
                {rest.length > 0 && (
                  <div className={styles.destinations}>{rest.map(destination)}</div>
                )}
                <WorkspacesSection
                  data={data}
                  actions={actions}
                  activeWorkspace={activeWorkspace}
                  navigate={navigate}
                />
                {data?.chatsAvailable !== false && (
                  <ChatsSection
                    chats={chats}
                    status={data?.status?.chats}
                    activeChat={activeChat}
                    actions={actions.chats}
                    navigate={navigate}
                  />
                )}
              </div>
            </ScrollArea>
          </nav>
        </Activity>
        {settings && (
          <ScrollArea label='Settings navigation' hideScrollbar>
            <SettingsNavigation section={settingsSection} groups={data?.settingsNavigation} />
          </ScrollArea>
        )}
      </div>
      <footer ref={footer} className={styles.footer}>
        {!settings &&
          data &&
          accountName &&
          (actions.signOut ? (
            <AccountMenu
              anchor={footer}
              name={accountName}
              image={accountPhoto}
              onSettings={() => navigate(surfaceHref(scope, '/settings'))}
              onSignOut={actions.signOut}
              onOpen={() => actions.warmSettings?.('general')}
            />
          ) : (
            <Button
              iconLeft={{ avatar: accountName, src: accountPhoto }}
              onClick={() => navigate(surfaceHref(scope, '/settings'))}
            >
              {accountName}
            </Button>
          ))}
        <div className={styles.help}>
          <HelpMenu help={actions.help} />
        </div>
      </footer>
    </aside>
  )
}
