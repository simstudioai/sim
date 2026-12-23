'use client'

import type { ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { organizationRoutes } from '@/lib/navigation/paths'
import type { OrganizationSurfaceContext } from '@/lib/organizations/surface'
import { HomeRecents } from '@/app/o/[organizationId]/home/components/home-recents'
import {
  CustomizeHomeMenu,
  HomeWidgets,
  useHomeWidgetChoices,
} from '@/app/o/[organizationId]/home/components/home-widgets'
import { serializeOrganizationHome } from '@/app/o/[organizationId]/home/search-params'
import {
  OrganizationProvider,
  useOrganizationContext,
} from '@/app/o/[organizationId]/providers/organization-provider'

interface OrganizationScopeProps {
  context: OrganizationSurfaceContext
  children: ReactNode
}

/**
 * The organization's context for one part of workspace Home, with no connection of its own: the
 * workspace already listens for chat events, so this only lends org Home's parts their reads.
 */
function OrganizationScope({ context, children }: OrganizationScopeProps) {
  return (
    <OrganizationProvider context={context} connect={false}>
      {children}
    </OrganizationProvider>
  )
}

function Sections() {
  const router = useRouter()
  const { organization } = useOrganizationContext()
  const choices = useHomeWidgetChoices(true)
  const searchOrganization = (query: string) =>
    router.push(
      serializeOrganizationHome(organizationRoutes(organization.id).home, {
        mode: 'search',
        q: query,
      })
    )
  return (
    <>
      <HomeRecents onSearch={searchOrganization} />
      <HomeWidgets choices={choices} />
    </>
  )
}

function CustomizeMenu() {
  return <CustomizeHomeMenu choices={useHomeWidgetChoices(true)} />
}

interface OrganizationHomeSectionsProps {
  context: OrganizationSurfaceContext
}

/** Org Home's Recents and widgets under workspace Home's composer, for the organization's members. */
export function OrganizationHomeSections({ context }: OrganizationHomeSectionsProps) {
  return (
    <OrganizationScope context={context}>
      <Sections />
    </OrganizationScope>
  )
}

/** Customize Home beside workspace Home's greeting, over the same widgets. */
export function OrganizationHomeCustomize({ context }: OrganizationHomeSectionsProps) {
  return (
    <OrganizationScope context={context}>
      <CustomizeMenu />
    </OrganizationScope>
  )
}
