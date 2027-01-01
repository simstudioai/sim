'use client'

import type { OrganizationSurfaceContext } from '@/lib/organizations/surface'
import { HomeSections } from '@/app/o/[organizationId]/home/components/home-sections'
import {
  CustomizeHomeMenu,
  useHomeWidgetChoices,
} from '@/app/o/[organizationId]/home/components/home-widgets'
import { OrganizationProvider } from '@/app/o/[organizationId]/providers/organization-provider'

interface SectionsProps {
  workspaceId: string
}

function OrganizationSections({ workspaceId }: SectionsProps) {
  return <HomeSections workspaceId={workspaceId} widgets={useHomeWidgetChoices(true)} />
}

function CustomizeMenu() {
  return <CustomizeHomeMenu choices={useHomeWidgetChoices(true)} />
}

interface WorkspaceHomeSectionsProps extends SectionsProps {
  context: OrganizationSurfaceContext
}

/**
 * Home's sections under workspace Home's composer for the organization's members: Recents with
 * the workspace's chats, and widgets. Both organization parts of workspace Home share the
 * workspace's connection (`inheritSocket`), which already listens for chat events.
 */
export function WorkspaceHomeSections({ context, workspaceId }: WorkspaceHomeSectionsProps) {
  return (
    <OrganizationProvider context={context} inheritSocket>
      <OrganizationSections workspaceId={workspaceId} />
    </OrganizationProvider>
  )
}

interface OrganizationHomeCustomizeProps {
  context: OrganizationSurfaceContext
}

/** Customize Home beside workspace Home's greeting, over the same widgets. */
export function OrganizationHomeCustomize({ context }: OrganizationHomeCustomizeProps) {
  return (
    <OrganizationProvider context={context} inheritSocket>
      <CustomizeMenu />
    </OrganizationProvider>
  )
}
