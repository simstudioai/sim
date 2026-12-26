'use client'

import { GetStarted } from '@/app/o/[organizationId]/home/components/get-started/get-started'
import { HomeRecents } from '@/app/o/[organizationId]/home/components/home-recents'
import {
  type HomeWidgetChoices,
  HomeWidgets,
} from '@/app/o/[organizationId]/home/components/home-widgets'
import {
  ChromeMostVisited,
  DesktopRecentlyVisited,
} from '@/app/o/[organizationId]/home/components/most-visited'
import { useOptionalOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'

interface HomeSectionsProps {
  /** Workspace Home lists its workspace's chats in Recents. */
  workspaceId?: string
  /** The widgets this view shows; none outside an organization. */
  widgets?: HomeWidgetChoices
  /** The Chrome new tab: its extension's origins for Most visited, and chats open in place. */
  newTab?: { origins: readonly string[]; onOpenChat: (chatId: string) => void }
}

/**
 * Everything under Home's composer, the same on organization Home, workspace Home and the Chrome
 * new tab, as a browser's new tab page: Get started while its steps are open, Recents, the sites
 * the viewer visits (Chrome's most visited on the new tab, the built-in browser's in the desktop
 * app, nothing on the web) and the widgets. Each section reads on its own and shows once it has
 * something, so none holds up the composer.
 */
export function HomeSections({ workspaceId, widgets, newTab }: HomeSectionsProps) {
  const organization = useOptionalOrganizationContext()
  // Rows and labels carry an 8px inset; pulling the column out lands their ink on the composer's edge.
  return (
    <div className='-mx-2 mt-8 flex flex-col gap-8'>
      {organization && <GetStarted />}
      <HomeRecents workspaceId={workspaceId} onOpenChat={newTab?.onOpenChat} />
      {newTab ? <ChromeMostVisited origins={newTab.origins} /> : <DesktopRecentlyVisited />}
      {widgets && <HomeWidgets choices={widgets} />}
    </div>
  )
}
