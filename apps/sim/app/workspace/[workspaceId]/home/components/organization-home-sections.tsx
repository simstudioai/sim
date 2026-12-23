'use client'

import type { ReactNode } from 'react'
import type { OrganizationSurfaceContext } from '@/lib/organizations/surface'
import { HomeSections } from '@/app/o/[organizationId]/home/components/home-sections'
import {
  CustomizeHomeMenu,
  useHomeWidgetChoices,
} from '@/app/o/[organizationId]/home/components/home-widgets'
import { OrganizationProvider } from '@/app/o/[organizationId]/providers/organization-provider'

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
 * Home's sections under workspace Home's composer for the organization's members: its Get started,
 * Recents with the workspace's chats, and widgets.
 */
export function WorkspaceHomeSections({ context, workspaceId }: WorkspaceHomeSectionsProps) {
  return (
    <OrganizationScope context={context}>
      <OrganizationSections workspaceId={workspaceId} />
    </OrganizationScope>
  )
}

interface OrganizationHomeCustomizeProps {
  context: OrganizationSurfaceContext
}

/** Customize Home beside workspace Home's greeting, over the same widgets. */
export function OrganizationHomeCustomize({ context }: OrganizationHomeCustomizeProps) {
  return (
    <OrganizationScope context={context}>
      <CustomizeMenu />
    </OrganizationScope>
  )
}
