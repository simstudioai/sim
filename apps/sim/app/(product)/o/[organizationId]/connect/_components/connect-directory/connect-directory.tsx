'use client'

import { type ReactNode, useState, useTransition } from 'react'
import { Button } from '@sim/emcn/button'
import { Menu } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { DestinationTabs } from '@sim/emcn-platform/destination-tabs'
import { usePathname, useRouter } from 'next/navigation'
import { type Nullable, useQueryStates } from 'nuqs'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import { FilterMenu, type FilterScope } from '@/app/(product)/_components/filter-menu/filter-menu'
import { DirectoryBack } from '@/app/(product)/_components/resource-directory/resource-directory'
import type {
  AppSummary,
  ConnectData,
  ConnectTab,
  IntegrationResource,
} from '@/app/(product)/_lib/integrations/connect-model'
import {
  CONNECT_TABS,
  connectPageParams,
  serializeConnect,
  serializeConnectPage,
} from '@/app/(product)/_lib/integrations/connect-navigation'
import { clearCredentialView } from '@/app/(product)/_lib/integrations/credential-navigation'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { compareText } from '@/app/(product)/_lib/shared/time'
import styles from '@/app/(product)/o/[organizationId]/connect/_components/connect-directory/connect-directory.module.css'
import { ManualCredentialDetail } from '@/app/(product)/o/[organizationId]/connect/_components/manual-credential-detail/manual-credential-detail'
import { ResourceDetails } from '@/app/(product)/o/[organizationId]/connect/_components/resource-details/resource-details'
import { ResourceEditor } from '@/app/(product)/o/[organizationId]/connect/_components/resource-editor/resource-editor'
import {
  AppGroup,
  ResourceGroup,
} from '@/app/(product)/o/[organizationId]/connect/_components/resource-list/resource-list'

interface ResourceLibrary {
  data: ConnectData
  save: (resource: IntegrationResource) => void
  remove: (id: string) => void
  leave: (id: string) => void
}

/** A tab whose rows live data supplies, such as a workspace's skills or MCP servers. */
export interface LiveTab {
  /** Create and import, ending the control bar. */
  actions: ReactNode
  content: ReactNode
}

interface ConnectDirectoryProps {
  /**
   * The directory's page heading. A resource opened in place replaces the directory and this heading
   * in the same render, so the two never disagree about which view the URL shows.
   */
  heading?: ReactNode
  apps: readonly AppSummary[]
  credentials?: readonly AppSummary[]
  library?: ResourceLibrary
  skills?: LiveTab
  mcps?: LiveTab
  /** Opens the dialog that creates a workspace secret, the Credentials tab's Create on live data. */
  onCreateSecret?: () => void
  /** The choice every tab lists within, such as the workspace whose credentials and skills it shows. */
  scope?: FilterScope
}

const RESOURCE_KIND = { skills: 'skill', mcps: 'mcp', credentials: 'credential' } as const
const NOUN = { skills: 'skills', mcps: 'MCPs', credentials: 'credentials' } as const
const CREATE_LABEL = {
  skills: 'Create skill',
  mcps: 'Connect MCP',
  credentials: 'Create credential',
} as const

/** The same directory receives authorized live summaries or server-gated example data. */
export function ConnectDirectory({
  heading,
  apps,
  credentials = [],
  library,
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
  const [isOpening, startOpening] = useTransition()
  const [creating, setCreating] = useState<IntegrationResource['kind'] | null>(null)
  const tabs = library
    ? CONNECT_TABS
    : CONNECT_TABS.filter(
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
  const resources = (library?.data.resources ?? [])
    .filter(
      (resource) =>
        current !== 'apps' &&
        resource.kind === RESOURCE_KIND[current] &&
        (view.scope === 'all' || resource.scope === view.scope) &&
        `${resource.name} ${resource.description} ${resource.owner.name}`
          .toLowerCase()
          .includes(term)
    )
    .sort(compare)
  const credentialLinks = credentials
    .filter(
      (item) =>
        (view.scope === 'all' || item.scope === view.scope) &&
        `${item.name} ${item.description}`.toLowerCase().includes(term)
    )
    .sort(compare)
    .map((app) => ({ ...app, href: serializeConnect(app.href, { ...view, resource: null }) }))
  const editing = isOpening
    ? undefined
    : library?.data.resources.find((resource) => resource.id === view.resource)
  const live = library
    ? undefined
    : current === 'skills'
      ? skills
      : current === 'mcps'
        ? mcps
        : undefined

  function open(resource: IntegrationResource) {
    startOpening(async () => {
      await setView({})
      await setView(
        { ...clearCredentialView, resource: resource.id, resourceTab: null },
        { history: 'push', scroll: false }
      )
    })
  }

  async function navigate(href: string) {
    // Await pending filters without adding another shallow navigation before the route change.
    await setView({})
    router.push(href)
  }

  if (editing?.kind === 'credential' && library)
    return (
      <>
        <DirectoryBack
          href={linkTo({ ...clearCredentialView, resource: null })}
          onNavigate={(event) => {
            event.preventDefault()
            void setView(
              { ...clearCredentialView, resource: null },
              { history: 'push', scroll: false }
            )
          }}
        />
        <ManualCredentialDetail
          key={editing.id}
          resource={editing}
          data={library.data}
          appName={apps.find((app) => app.id === editing.appId)?.name}
          onSave={library.save}
          onRemove={() => {
            library.remove(editing.id)
            void setView({ ...clearCredentialView, resource: null })
          }}
          onLeave={() => {
            library.leave(editing.id)
            void setView({ ...clearCredentialView, resource: null })
          }}
        />
      </>
    )

  if (
    library &&
    (current === 'skills' || current === 'mcps') &&
    (view.resource === 'new' || (editing && editing.kind !== 'credential'))
  ) {
    const resource = editing?.kind !== 'credential' ? editing : undefined
    const kind = resource?.kind ?? (current === 'skills' ? 'skill' : 'mcp')
    const close = () =>
      void setView({ resource: null, resourceTab: null }, { history: 'push', scroll: false })
    return (
      <ResourceDetails
        key={resource?.id ?? `new-${kind}`}
        kind={kind}
        resource={resource}
        data={library.data}
        backHref={linkTo({ resource: null, resourceTab: null })}
        onBack={close}
        onSave={(next) => {
          library.save(next)
          if (!resource) void setView({ resource: next.id }, { history: 'replace', scroll: false })
        }}
        onDelete={library.remove}
      />
    )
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
                label={`Search ${current}`}
                placeholder={`Search ${current === 'mcps' ? 'MCPs' : current}…`}
                value={view.q}
                onValueChange={(q) => void setView({ q })}
              />
            }
          >
            {(current === 'apps' || !live || scope) && (
              <FilterMenu
                label={`Filter ${current === 'apps' ? 'apps' : NOUN[current]}`}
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
              label='Sort integrations'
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
            {current === 'credentials' && !library && onCreateSecret && (
              <Button variant='outline' onClick={onCreateSecret}>
                Create secret
              </Button>
            )}
            {current !== 'apps' && library && (
              <Button
                variant='outline'
                onClick={() => {
                  if (current === 'credentials') setCreating('credential')
                  else
                    void setView(
                      { resource: 'new', resourceTab: null },
                      { history: 'push', scroll: false }
                    )
                }}
              >
                {CREATE_LABEL[current]}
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
            <>
              {(['shared', 'personal'] as const).map((scope) => (
                <ResourceGroup
                  key={scope}
                  title={scope === 'shared' ? 'Shared' : 'Personal'}
                  empty={term ? `No matching ${NOUN[current]}` : `No ${scope} ${NOUN[current]} yet`}
                  resources={resources.filter((resource) => resource.scope === scope)}
                  links={
                    current === 'credentials'
                      ? credentialLinks.filter((item) => item.scope === scope)
                      : []
                  }
                  order={view.order}
                  onNavigate={navigate}
                  onOpen={open}
                  resourceHref={(resource) =>
                    linkTo({ ...clearCredentialView, resource: resource.id, resourceTab: null })
                  }
                />
              ))}
            </>
          )}
        </div>
        {creating === 'credential' && library && (
          <ResourceEditor
            kind='credential'
            data={library.data}
            apps={apps}
            onClose={() => setCreating(null)}
            onSave={library.save}
          />
        )}
      </div>
    </>
  )
}
