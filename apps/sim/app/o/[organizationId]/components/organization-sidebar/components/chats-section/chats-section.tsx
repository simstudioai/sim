'use client'

import {
  Button,
  chipVariants,
  cn,
  MenuLoadingRow,
  OverflowText,
  RowActions,
  rowActionsGroupClass,
  Section,
} from '@sim/emcn'
import { MoreHorizontal, Plus, Task } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { requestNewMothershipChat } from '@/lib/mothership/events'
import { organizationRoutes } from '@/lib/navigation/paths'
import {
  type OrganizationChat,
  organizationChatDeleteRedirect,
} from '@/app/o/[organizationId]/components/organization-sidebar/hooks'
import { serializeOrganizationHome } from '@/app/o/[organizationId]/home/search-params'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { chatStatusIndicator } from '@/app/workspace/[workspaceId]/components/chat-status-indicator'
import { SectionPlaceholder } from '@/app/workspace/[workspaceId]/components/section-placeholder'
import {
  ChatNavigationLink,
  CollapsedChatFlyoutItem,
  CollapsedSidebarMenu,
  SidebarChatMenus,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/components'
import { SidebarRenameRow } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-rename-row'
import { SidebarRowAction } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-row-actions'
import {
  SIDEBAR_ITEM_GAP_CLASS,
  SIDEBAR_SECTION_GAP_CLASS,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/constants'
import { useSidebarChatActions } from '@/app/workspace/[workspaceId]/w/components/sidebar/hooks'
import { useSidebarSectionCollapse } from '@/hooks/use-sidebar-section-collapse'

interface ChatRowProps {
  chat: OrganizationChat
  isCurrentRoute: boolean
  isSelected: boolean
  isMenuOpen: boolean
  onSelectChat: (chatId: string, shiftKey: boolean) => void
  onRename: (chatId: string, name: string) => void
  onContextMenu: (e: React.MouseEvent, chatId: string) => void
  onMorePointerDown: () => void
  onMoreClick: (e: React.MouseEvent<HTMLButtonElement>, chatId: string) => void
}

function ChatRow({
  chat,
  isCurrentRoute,
  isSelected,
  isMenuOpen,
  onSelectChat,
  onRename,
  onContextMenu,
  onMorePointerDown,
  onMoreClick,
}: ChatRowProps) {
  return (
    <ChatNavigationLink
      href={chat.href}
      chatId={chat.id}
      isCurrentRoute={isCurrentRoute}
      className={cn(
        chipVariants({ active: isCurrentRoute || isSelected || isMenuOpen, fullWidth: true }),
        rowActionsGroupClass
      )}
      onContextMenu={(e) => onContextMenu(e, chat.id)}
      onSelectChat={onSelectChat}
    >
      <div
        className='min-w-0 flex-1'
        onDoubleClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onRename(chat.id, chat.name)
        }}
      >
        <OverflowText label={chat.name} className='block' />
      </div>
      <RowActions
        open={isMenuOpen}
        indicator={chatStatusIndicator({
          isActive: chat.isActive,
          isUnread: chat.isUnread && !isCurrentRoute,
          isPinned: chat.isPinned,
        })}
      >
        <SidebarRowAction
          aria-label={`Actions for ${chat.name}`}
          onPointerDown={onMorePointerDown}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            onMoreClick(e, chat.id)
          }}
        >
          <MoreHorizontal className='size-4 text-[var(--text-icon)]' />
        </SidebarRowAction>
      </RowActions>
    </ChatNavigationLink>
  )
}

interface ChatsSectionProps {
  organizationId: string
  chats: OrganizationChat[]
  isLoading: boolean
  isFailed: boolean
  onRetry: () => void
  isRetrying: boolean
  isCollapsed: boolean
  pathname: string | null
}

export function ChatsSection({
  organizationId,
  chats,
  isLoading,
  isFailed,
  onRetry,
  isRetrying,
  isCollapsed,
  pathname,
}: ChatsSectionProps) {
  const actions = useSidebarChatActions({
    owner: { organizationId },
    chats,
    getDeleteRedirect: (deletedChat) =>
      organizationChatDeleteRedirect(organizationId, deletedChat.href),
  })
  const { hover, rename, selectedChats, menuOpenChatId } = actions
  const collapse = useSidebarSectionCollapse(isCollapsed)('Chats')
  const router = useRouter()
  const { mothershipAvailable, canBuild } = useOrganizationContext()
  /** An open Home starts over in its own mode; anywhere else opens Home's default chat mode. */
  const startNewChat = () => {
    if (requestNewMothershipChat()) return
    router.push(
      serializeOrganizationHome(organizationRoutes(organizationId).home, {
        mode: mothershipAvailable && canBuild ? 'agent' : 'assistant',
      })
    )
  }
  const saveRename = () => {
    void rename.submitRename()
  }
  return (
    <>
      <Section
        label='Chats'
        labelClassName='sidebar-collapse-hide'
        empty={null}
        collapse={collapse}
        className={cn(SIDEBAR_SECTION_GAP_CLASS, 'chats-section shrink-0')}
        actions={
          isCollapsed ? undefined : (
            <Button
              aria-label='New chat'
              data-closes-navigation
              variant='quiet'
              size='icon-sm'
              edge='end'
              onClick={startNewChat}
            >
              <Plus className='size-4' />
            </Button>
          )
        }
      >
        {isCollapsed ? (
          <div className='px-2'>
            <CollapsedSidebarMenu
              icon={<Task className='size-4 shrink-0 text-[var(--text-icon)]' />}
              hover={hover}
              ariaLabel='Chats'
              isEditing={rename.editingId !== null}
              primaryAction={{ label: 'New chat', onSelect: startNewChat }}
            >
              {isLoading ? (
                <MenuLoadingRow />
              ) : chats.length === 0 ? (
                <SectionPlaceholder
                  noun='chats'
                  failed={isFailed}
                  onRetry={onRetry}
                  isRetrying={isRetrying}
                  inMenu
                />
              ) : (
                chats.map((chat) => (
                  <CollapsedChatFlyoutItem
                    key={chat.id}
                    chat={chat}
                    isCurrentRoute={pathname === chat.href}
                    isSelected={selectedChats.size > 1 && selectedChats.has(chat.id)}
                    onSelectChat={actions.handleChatClick}
                    isMenuOpen={menuOpenChatId === chat.id}
                    isEditing={rename.editingId === chat.id}
                    editValue={rename.editValue}
                    inputRef={rename.inputRef}
                    isRenaming={rename.isSaving}
                    onEditValueChange={rename.setEditValue}
                    onEditKeyDown={rename.handleKeyDown}
                    onEditBlur={saveRename}
                    onContextMenu={actions.onContextMenu}
                    onMorePointerDown={actions.onMorePointerDown}
                    onMoreClick={actions.onMoreClick}
                  />
                ))
              )}
            </CollapsedSidebarMenu>
          </div>
        ) : (
          <div className={cn(SIDEBAR_ITEM_GAP_CLASS, 'flex flex-col px-2')}>
            {!isLoading && (
              <>
                {chats.length === 0 && (
                  <SectionPlaceholder
                    noun='chats'
                    failed={isFailed}
                    onRetry={onRetry}
                    isRetrying={isRetrying}
                  />
                )}
                {chats.map((chat) =>
                  rename.editingId === chat.id ? (
                    <SidebarRenameRow
                      key={chat.id}
                      ref={rename.inputRef}
                      aria-label={`Rename chat ${chat.name}`}
                      value={rename.editValue}
                      onChange={(event) => rename.setEditValue(event.target.value)}
                      onKeyDown={rename.handleKeyDown}
                      onBlur={saveRename}
                      disabled={rename.isSaving}
                    />
                  ) : (
                    <ChatRow
                      key={chat.id}
                      chat={chat}
                      isCurrentRoute={pathname === chat.href}
                      isSelected={selectedChats.size > 1 && selectedChats.has(chat.id)}
                      isMenuOpen={menuOpenChatId === chat.id}
                      onSelectChat={actions.handleChatClick}
                      onRename={rename.startRename}
                      onContextMenu={actions.onContextMenu}
                      onMorePointerDown={actions.onMorePointerDown}
                      onMoreClick={actions.onMoreClick}
                    />
                  )
                )}
              </>
            )}
          </div>
        )}
      </Section>
      <SidebarChatMenus actions={actions} />
    </>
  )
}
