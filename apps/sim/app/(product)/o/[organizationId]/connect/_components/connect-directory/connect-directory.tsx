'use client'

import type { ReactNode } from 'react'
import { Button } from '@sim/emcn/button'
import { Menu } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { DestinationTabs } from '@sim/emcn-platform/destination-tabs'
import { usePathname, useRouter } from 'next/navigation'
import { type Nullable, useQueryStates } from 'nuqs'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import { FilterMenu, type FilterScope } from '@/app/(product)/_components/filter-menu/filter-menu'
import type { AppSummary, ConnectTab } from '@/app/(product)/_lib/integrations/connect-model'
import {
  CONNECT_TABS,
  connectPageParams,
  serializeConnect,
  serializeConnectPage,
} from '@/app/(product)/_lib/integrations/connect-navigation'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { compareText } from '@/app/(product)/_lib/shared/time'
import styles from '@/app/(product)/o/[organizationId]/connect/_components/connect-directory/connect-directory.module.css'
import {
  AppGroup,
  CredentialGroup,
} from '@/app/(product)/o/[organizationId]/connect/_components/resource-list/resource-list'

/** A tab whose rows live data supplies, such as a workspace's skills or MCP servers. */
export interface LiveTab {
  /** Create and import, ending the control bar. */
  actions: ReactNode
  content: ReactNode
}

interface ConnectDirectoryProps {
  /** The directory's page heading. */
  heading?: ReactNode
  apps: readonly AppSummary[]
  credentials?: readonly AppSummary[]
  skills?: LiveTab
  mcps?: LiveTab
  /** Opens the dialog that creates a workspace secret, the Credentials tab's Create. */
  onCreateSecret?: () => void
  /** The choice every tab lists within, such as the workspace whose credentials and skills it shows. */
  scope?: FilterScope
}

const NOUN = { apps: 'apps', skills: 'skills', mcps: 'MCPs', credentials: 'credentials' } as const

/** Connect's tabs: the apps, the credentials, and a workspace's skills and MCP servers. */
export function ConnectDirectory({
  heading,
  apps,
  credentials = [],
  skills,
  mcps,
  onCreateSecret,
  scope,
}: ConnectDirectoryProps) {
  const pathname = usePathname()
  const router = useRouter()
  const hrefFor = usePlatformHref()
  const [view, setView] = useQueryStates(connectPageParams, {
    history: 'replace',
    shallow: true,
  })
  const tabs = CONNECT_TABS.filter(
    (tab) =>
      tab.id === 'apps' ||
      tab.id === 'credentials' ||
      (tab.id === 'skills' && skills) ||
      (tab.id === 'mcps' && mcps)
  )
  const current: ConnectTab = tabs.some((tab) => tab.id === view.tab) ? view.tab : 'apps'
  const base = hrefFor(pathname)
  const linkTo = (change: Partial<Nullable<typeof view>>) =>
    serializeConnectPage(base, { ...view, ...change })
  const destinations = tabs.map((tab) => ({
    label: tab.label,
    href: linkTo({
      tab: tab.id,
      q: null,
      category: null,
      connection: null,
      scope: null,
      resource: null,
      resourceTab: null,
    }),
  }))
  const currentHref = destinations[tabs.findIndex((tab) => tab.id === current)]?.href ?? pathname
  const term = view.q.trim().toLowerCase()
  const compare = (a: { name: string }, b: { name: string }) =>
    (view.order === 'asc' ? 1 : -1) * compareText(a.name, b.name)
  const categories = [...new Set(apps.map((app) => app.category))].sort()
  const visibleApps = apps
    .filter(
      (app) =>
        (view.category === 'all' || app.category === view.category) &&
        (view.connection === 'all' || app.connected === (view.connection === 'connected')) &&
        `${app.name} ${app.description} ${app.category} ${app.searchable ?? ''}`
          .toLowerCase()
          .includes(term)
    )
    .sort(compare)
    .map((app) => ({ ...app, href: serializeConnect(app.href, { ...view, resource: null }) }))
  const credentialLinks = credentials
    .filter(
      (item) =>
        (view.scope === 'all' || item.scope === view.scope) &&
        `${item.name} ${item.description}`.toLowerCase().includes(term)
    )
    .sort(compare)
    .map((app) => ({ ...app, href: serializeConnect(app.href, { ...view, resource: null }) }))
  const live = current === 'skills' ? skills : current === 'mcps' ? mcps : undefined

  async function navigate(href: string) {
    // Await pending filters without adding another shallow navigation before the route change.
    await setView({})
    router.push(href)
  }

  return (
    <>
      {heading}
      <div className={styles.center}>
        <div className={styles.navigation}>
          <DestinationTabs
            label='Integration categories'
            destinations={destinations}
            currentHref={currentHref}
          />
          <ControlBar
            search={
              <SearchField
                variant='quiet'
                label={`Search ${NOUN[current]}`}
                placeholder={`Search ${NOUN[current]}…`}
                value={view.q}
                onValueChange={(q) => void setView({ q })}
              />
            }
          >
            {(current === 'apps' || !live || scope) && (
              <FilterMenu
                label={`Filter ${NOUN[current]}`}
                filters={
                  current === 'apps'
                    ? [
                        {
                          label: 'Connection',
                          inline: true,
                          choices: [
                            { value: 'connected', label: 'Connected' },
                            { value: 'available', label: 'Available' },
                          ],
                          selected: view.connection === 'all' ? [] : [view.connection],
                          onChange: ([next]) =>
                            void setView({
                              connection:
                                next === 'connected' || next === 'available' ? next : 'all',
                            }),
                        },
                        {
                          label: 'Categories',
                          choices: categories.map((category) => ({
                            value: category,
                            label: category,
                          })),
                          selected: view.category === 'all' ? [] : [view.category],
                          onChange: ([next]) => void setView({ category: next ?? 'all' }),
                        },
                      ]
                    : live
                      ? []
                      : [
                          {
                            label: 'Access',
                            inline: true,
                            choices: [
                              { value: 'shared', label: 'Shared' },
                              { value: 'personal', label: 'Personal' },
                            ],
                            selected: view.scope === 'all' ? [] : [view.scope],
                            onChange: ([next]) =>
                              void setView({
                                scope: next === 'shared' || next === 'personal' ? next : 'all',
                              }),
                          },
                        ]
                }
                scope={scope}
              />
            )}
            <Menu
              label={`Sort ${NOUN[current]}`}
              icon='I050'
              triggerSize='default'
              actions={[
                {
                  id: 'asc',
                  label: 'Name A–Z',
                  checked: view.order === 'asc',
                  onSelect: () => void setView({ order: 'asc' }),
                },
                {
                  id: 'desc',
                  label: 'Name Z–A',
                  checked: view.order === 'desc',
                  onSelect: () => void setView({ order: 'desc' }),
                },
              ]}
            />
            {live?.actions}
            {current === 'credentials' && onCreateSecret && (
              <Button variant='outline' onClick={onCreateSecret}>
                Create secret
              </Button>
            )}
          </ControlBar>
        </div>
        <div className={styles.groups}>
          {live ? (
            live.content
          ) : current === 'apps' ? (
            <>
              <AppGroup
                title='Connected'
                empty={
                  term || apps.some((app) => app.connected)
                    ? 'No matching apps'
                    : 'No connected apps yet'
                }
                apps={visibleApps.filter((app) => app.connected)}
                onNavigate={navigate}
              />
              <AppGroup
                title='Available'
                empty={
                  term || apps.some((app) => !app.connected)
                    ? 'No matching apps'
                    : apps.length
                      ? 'Every app is connected'
                      : 'No apps yet'
                }
                apps={visibleApps.filter((app) => !app.connected)}
                onNavigate={navigate}
              />
            </>
          ) : (
            (['shared', 'personal'] as const).map((group) => (
              <CredentialGroup
                key={group}
                title={group === 'shared' ? 'Shared' : 'Personal'}
                empty={term ? 'No matching credentials' : `No ${group} credentials yet`}
                links={credentialLinks.filter((item) => item.scope === group)}
                onNavigate={navigate}
              />
            ))
          )}
        </div>
      </div>
    </>
  )
}
