'use client'

import { type ComponentProps, memo, useEffect, useRef, useState } from 'react'
import { Chip, cn, scrollFadeAttributes, scrollFadeClass, useScrollEdges } from '@sim/emcn'
import { PanelLeft, Search } from '@sim/emcn/icons'
import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import { DOCS_URL, SLACK_COMMUNITY_URL } from '@/lib/help-links'
import { organizationRoutes } from '@/lib/navigation/paths'
import { captureEvent } from '@/lib/posthog/client'
import {
  ChatsSection,
  OrganizationFooter,
  OrganizationHeader,
  WorkspacesSection,
} from '@/app/o/[organizationId]/components/organization-sidebar/components'
import { useOrganizationChats } from '@/app/o/[organizationId]/components/organization-sidebar/hooks'
import { buildOrganizationNavItems } from '@/app/o/[organizationId]/components/organization-sidebar/navigation'
import {
  canUseOrganizationChats,
  canUseOrganizationHome,
} from '@/app/o/[organizationId]/home/home-redirect'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { OrganizationSettingsSidebar } from '@/app/o/[organizationId]/settings/organization-settings-sidebar'
import { useSidebarChrome } from '@/app/workspace/[workspaceId]/components/workspace-chrome'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import { createCommands, formatCommandShortcut } from '@/app/workspace/[workspaceId]/utils/commands'
import {
  HelpModal,
  isNavItemActive,
  NavItemContextMenu,
  SidebarEdge,
  SidebarNavChip,
  SidebarTooltip,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/components'
import {
  SIDEBAR_EDGE_PAD_ABOVE_CLASS,
  SIDEBAR_EDGE_PAD_BELOW_CLASS,
  SIDEBAR_EDGE_ROW_INSET_CLASS,
  SIDEBAR_ITEM_GAP_CLASS,
  SIDEBAR_SECTION_GAP_CLASS,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/constants'
import {
  isSidebarBackgroundClick,
  isSidebarSelectionEscape,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/utils'
import { useContextMenu } from '@/hooks/use-context-menu'
import { usePostHog } from '@/hooks/use-posthog'
import { useFolderStore } from '@/stores/folders/store'
import { useSearchModalStore } from '@/stores/modals/search/store'

const loadOrganizationSearchResults = () =>
  import('@/app/o/[organizationId]/components/organization-sidebar/organization-search-results').then(
    (mod) => mod.OrganizationSearchResults
  )

/**
 * The palette (cmdk plus the connector registry its source labels read) only renders while open,
 * so it stays out of every organization page's first load and is fetched once the sidebar mounts.
 */
const OrganizationSearchResults = dynamic(loadOrganizationSearchResults, { ssr: false })

interface OrganizationChatsProps extends Omit<
  ComponentProps<typeof ChatsSection>,
  'chats' | 'isLoading' | 'isFailed' | 'onRetry' | 'isRetrying'
> {
  organizationId: string
}

interface OrganizationSidebarProps {
  simLinksEnabled?: boolean
  peopleEnabled?: boolean
  meetingsEnabled?: boolean
}

function OrganizationChats({ organizationId, ...props }: OrganizationChatsProps) {
  const { chats, isLoading, isFailed, isFetching, refetch } = useOrganizationChats(organizationId)
  return (
    <ChatsSection
      {...props}
      organizationId={organizationId}
      chats={chats}
      isLoading={isLoading}
      isFailed={isFailed}
      onRetry={refetch}
      isRetrying={isFetching}
    />
  )
}

/**
 * The organization surface's rail: the same chrome as the workspace sidebar —
 * header row, pinned nav block, a divided scroll region of sections, and the
 * pinned footer — hosted by the same `WorkspaceChrome`, so collapse, resize, and
 * the desktop hover-peek all behave identically. Collapse and peek state come from
 * the chrome through {@link useSidebarChrome}.
 */
export const OrganizationSidebar = memo(function OrganizationSidebar({
  simLinksEnabled = false,
  peopleEnabled = false,
  meetingsEnabled = false,
}: OrganizationSidebarProps) {
  const { isCollapsed: railCollapsed, isPeeking, onToggle: toggleCollapsed } = useSidebarChrome()
  /** The peek card always renders the expanded layout, whatever the rail's state. */
  const isCollapsed = railCollapsed && !isPeeking

  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const scrollContentRef = useRef<HTMLDivElement>(null)

  const pathname = usePathname()
  const posthog = usePostHog()
  const { organization, viewer, searchAccess, mothershipAvailable, canBuild } =
    useOrganizationContext()
  const showCollapsedTooltips = isCollapsed
  const scrollEdges = useScrollEdges(scrollContainerRef, {
    contentRef: scrollContentRef,
    enabled: !isCollapsed,
  })

  const isSearchOpen = useSearchModalStore((state) => state.isOpen)
  const openSearch = useSearchModalStore((state) => state.open)
  useEffect(() => {
    void loadOrganizationSearchResults()
  }, [])
  const canSearchChats = canUseOrganizationChats({ mothershipAvailable, canBuild, searchAccess })
  const navItems = buildOrganizationNavItems(organization.id, {
    searchAvailable: searchAccess.memberScoped,
    homeAvailable: canUseOrganizationHome({ mothershipAvailable, canBuild, searchAccess }),
    simLinksEnabled,
    peopleEnabled,
    meetingsEnabled,
  })
  const settingsPath = organizationRoutes(organization.id).settings
  const isSettings = pathname === settingsPath || pathname?.startsWith(`${settingsPath}/`)

  const [isHelpModalOpen, setIsHelpModalOpen] = useState(false)
  const openHelpModal = () => setIsHelpModalOpen(true)
  const [menuHref, setMenuHref] = useState<string | null>(null)
  const {
    isOpen: isHrefMenuOpen,
    position: hrefMenuPosition,
    menuRef: hrefMenuRef,
    handleContextMenu: openHrefMenu,
    closeMenu: closeHrefMenu,
  } = useContextMenu()

  const handleHrefContextMenu = (e: React.MouseEvent, href: string) => {
    setMenuHref(href)
    openHrefMenu(e)
  }

  const handleHrefMenuClose = () => {
    closeHrefMenu()
    setMenuHref(null)
  }

  const handleOpenInNewTab = () => {
    if (menuHref) window.open(menuHref, '_blank', 'noopener,noreferrer')
  }

  const handleOpenDocs = () => {
    window.open(DOCS_URL, '_blank', 'noopener,noreferrer')
    captureEvent(posthog, 'docs_opened', { source: 'help_menu' })
  }

  const handleOpenSlackCommunity = () => {
    window.open(SLACK_COMMUNITY_URL, '_blank', 'noopener,noreferrer')
    captureEvent(posthog, 'slack_community_opened', { source: 'help_menu' })
  }

  const handleSidebarClick = (event: React.MouseEvent<HTMLElement>) => {
    if (isSidebarBackgroundClick(event)) useFolderStore.getState().clearChatSelection()
  }

  /** Escape clears a multi-selection and spends the key; otherwise it reaches the page as usual. */
  const handleSidebarKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!isSidebarSelectionEscape(event)) return
    const { selectedChats, clearChatSelection } = useFolderStore.getState()
    if (selectedChats.size < 2) return
    event.preventDefault()
    clearChatSelection()
  }

  useRegisterGlobalCommands(() =>
    createCommands([
      {
        id: 'open-search',
        handler: () => {
          const modal = useSearchModalStore.getState()
          modal.setOpen(!modal.isOpen)
        },
      },
      {
        id: 'toggle-sidebar',
        handler: () => {
          toggleCollapsed()
        },
      },
    ])
  )

  return (
    <div className='relative h-full'>
      <aside
        className='group/rail sidebar-container relative h-full overflow-hidden bg-[var(--surface-1)] [&_.group.cursor-pointer]:duration-0'
        data-collapsed={isCollapsed || undefined}
        aria-label='Organization sidebar'
        onClick={handleSidebarClick}
        onKeyDown={handleSidebarKeyDown}
      >
        <div className='flex h-full flex-col'>
          {/* The peek card already sits below the lane; reserving it again doubles the offset. */}
          {!isPeeking && (
            <div
              aria-hidden
              className='desktop-window-drag-region desktop-workspace-window-drag-region h-[var(--desktop-title-bar-height)]'
            />
          )}
          <div
            className={cn(
              'relative flex shrink-0 items-center pt-3',
              isCollapsed ? 'px-2' : SIDEBAR_EDGE_ROW_INSET_CLASS,
              !isPeeking &&
                '[[data-sim-desktop-title-bar=inset]_&]:pt-[var(--desktop-title-bar-height)]'
            )}
          >
            <OrganizationHeader
              organization={organization}
              isOrganizationAdmin={viewer.isAdmin}
              canInviteMembers={viewer.canInviteMembers}
              isCollapsed={isCollapsed}
              onExpandSidebar={toggleCollapsed}
            />
            <div
              inert={isCollapsed}
              className={cn(
                'flex h-7.5 items-center justify-end gap-0.5 overflow-hidden max-md:min-h-11 max-md:w-11',
                isCollapsed ? 'w-0 opacity-0' : 'w-16.5 [[data-sim-desktop-title-bar=inset]_&]:w-8'
              )}
            >
              <SidebarTooltip
                label='Search'
                enabled={!isCollapsed}
                shortcut={formatCommandShortcut('open-search')}
              >
                <Chip
                  leftIcon={Search}
                  aria-label='Search'
                  className='justify-center'
                  onClick={() => openSearch()}
                  tabIndex={isCollapsed ? -1 : undefined}
                />
              </SidebarTooltip>
              <SidebarTooltip
                label='Collapse sidebar'
                enabled={!isCollapsed}
                shortcut={formatCommandShortcut('toggle-sidebar')}
              >
                <Chip
                  leftIcon={PanelLeft}
                  aria-label='Collapse sidebar'
                  onClick={toggleCollapsed}
                  tabIndex={isCollapsed ? -1 : undefined}
                  className='max-md:hidden [[data-sim-desktop-title-bar=inset]_&]:hidden'
                />
              </SidebarTooltip>
            </div>
          </div>

          {isSettings ? (
            <OrganizationSettingsSidebar
              isCollapsed={isCollapsed}
              showCollapsedTooltips={showCollapsedTooltips}
            />
          ) : (
            <>
              <div
                className={cn(
                  SIDEBAR_SECTION_GAP_CLASS,
                  SIDEBAR_ITEM_GAP_CLASS,
                  SIDEBAR_EDGE_PAD_ABOVE_CLASS,
                  'flex shrink-0 flex-col px-2'
                )}
              >
                {navItems.map((item) => {
                  const active = isNavItemActive(item, pathname)
                  return (
                    <SidebarTooltip
                      key={item.id}
                      label={item.label}
                      enabled={showCollapsedTooltips}
                    >
                      <SidebarNavChip
                        item={item}
                        active={active}
                        onContextMenu={(e) => handleHrefContextMenu(e, item.href)}
                      />
                    </SidebarTooltip>
                  )
                })}
              </div>

              <div
                ref={scrollContainerRef}
                className={cn(
                  SIDEBAR_EDGE_PAD_BELOW_CLASS,
                  SIDEBAR_EDGE_PAD_ABOVE_CLASS,
                  scrollFadeClass,
                  'flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto'
                )}
                {...scrollFadeAttributes(scrollEdges)}
              >
                <div ref={scrollContentRef} className='flex flex-col'>
                  <WorkspacesSection
                    organizationId={organization.id}
                    isCollapsed={isCollapsed}
                    pathname={pathname}
                  />
                  {canSearchChats && (
                    <OrganizationChats
                      key={organization.id}
                      organizationId={organization.id}
                      isCollapsed={isCollapsed}
                      pathname={pathname}
                    />
                  )}
                </div>
              </div>
            </>
          )}
          <OrganizationFooter
            isCollapsed={isCollapsed}
            showCollapsedTooltips={showCollapsedTooltips}
            onOpenDocs={handleOpenDocs}
            onJoinSlack={handleOpenSlackCommunity}
            onContactSupport={openHelpModal}
          />

          <NavItemContextMenu
            isOpen={isHrefMenuOpen}
            position={hrefMenuPosition}
            menuRef={hrefMenuRef}
            onClose={handleHrefMenuClose}
            onOpenInNewTab={handleOpenInNewTab}
          />
        </div>
      </aside>

      {isSearchOpen && (
        <OrganizationSearchResults
          key={organization.id}
          organizationId={organization.id}
          pages={navItems}
          onOpenHelp={openHelpModal}
          canSearchChats={canSearchChats}
          canSearch={searchAccess.memberScoped}
          canSummarize={mothershipAvailable && searchAccess.memberScoped}
        />
      )}
      <HelpModal open={isHelpModalOpen} onOpenChange={setIsHelpModalOpen} />

      {/* Not on the peek card: the resize hook writes an inline `--sidebar-width` that
          out-specifies the `[data-peek]` rule, stranding the card at a stale width. */}
      {!isPeeking && <SidebarEdge collapsed={isCollapsed} onExpand={toggleCollapsed} />}
    </div>
  )
})
