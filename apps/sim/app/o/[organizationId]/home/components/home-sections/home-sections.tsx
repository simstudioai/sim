'use client'

import dynamic from 'next/dynamic'
import { GetStarted } from '@/app/o/[organizationId]/home/components/get-started/get-started'
import { HomeRecents } from '@/app/o/[organizationId]/home/components/home-recents'
import type { HomeWidgetChoices } from '@/app/o/[organizationId]/home/components/home-widgets'
import {
  ChromeMostVisited,
  DesktopRecentlyVisited,
} from '@/app/o/[organizationId]/home/components/most-visited'
import { useOptionalOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'

/**
 * The widgets, loaded on demand so workspace Home outside an organization never downloads them.
 * Get started is eager: it sits above Recents, and a late chunk would push Recents down.
 */
const HomeWidgets = dynamic(
  () => import('@/app/o/[organizationId]/home/components/home-widgets').then((m) => m.HomeWidgets),
  { loading: () => null }
)

interface HomeSectionsProps {
  /** Workspace Home lists its workspace's chats in Recents. */
  workspaceId?: string
  /** The widgets this view shows; none in Assistant or outside an organization. */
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
  return (
    <>
      {organization && <GetStarted />}
      <HomeRecents workspaceId={workspaceId} onOpenChat={newTab?.onOpenChat} />
      {newTab ? <ChromeMostVisited origins={newTab.origins} /> : <DesktopRecentlyVisited />}
      {widgets && <HomeWidgets choices={widgets} />}
    </>
  )
}
