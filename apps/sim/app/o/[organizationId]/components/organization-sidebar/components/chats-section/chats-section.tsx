'use client'

import { useRef, useState } from 'react'
import {
  Button,
  chipContentIconClass,
  chipVariants,
  cn,
  OverflowText,
  RowActions,
  rowActionsGroupClass,
  Tooltip,
} from '@sim/emcn'
import { MoreHorizontal, Search, Task, X } from '@sim/emcn/icons'
import { CHAT_SEARCH_QUERY_MAX_LENGTH } from '@/lib/api/contracts/mothership-chats'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  CHAT_SEARCH_RESULT_SELECTOR,
  ChatSearchResults,
} from '@/app/o/[organizationId]/components/organization-sidebar/components/chats-section/chat-search-results'
import type { OrganizationChat } from '@/app/o/[organizationId]/components/organization-sidebar/hooks'
import { useOrganizationChatActions } from '@/app/o/[organizationId]/components/organization-sidebar/hooks/use-organization-chat-actions'
import { chatStatusIndicator } from '@/app/workspace/[workspaceId]/components/chat-status-indicator'
import { SectionPlaceholder } from '@/app/workspace/[workspaceId]/components/section-placeholder'
import {
  ChatNavigationLink,
  CollapsedChatFlyoutItem,
  CollapsedSidebarMenu,
  SidebarSection,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/components'
import { SidebarRenameRow } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-rename-row'
import { SidebarRowAction } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-row-actions'
import { ContextMenu } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/workflow-list/components/context-menu/context-menu'
import { DeleteModal } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/workflow-list/components/delete-modal/delete-modal'
import {
  SIDEBAR_ITEM_GAP_CLASS,
  SIDEBAR_SECTION_GAP_CLASS,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/constants'
import { useDebounce } from '@/hooks/use-debounce'

interface ChatRowProps {
  chat: OrganizationChat
  isCurrentRoute: boolean
  isSelected: boolean
  isMenuOpen: boolean
  onSelectChat: (chatId: string, shiftKey: boolean) => void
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
      <OverflowText label={chat.name} className='flex-1 text-[var(--text-body)]' />
      <RowActions
        open={isMenuOpen}
        indicator={chatStatusIndicator({
          isActive: chat.isActive,
          isUnread: chat.isUnread && !isCurrentRoute,
          isPinned: chat.isPinned,
        })}
      >
        <SidebarRowAction
          aria-label='Chat options'
          onPointerDown={onMorePointerDown}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            onMoreClick(e, chat.id)
          }}
        >
          <MoreHorizontal className='size-[14px] text-[var(--text-icon)]' />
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
  isCollapsed: boolean
  pathname: string | null
}

export function ChatsSection({
  organizationId,
  chats,
  isLoading,
  isFailed,
  onRetry,
  isCollapsed,
  pathname,
}: ChatsSectionProps) {
  const searchToggleRef = useRef<HTMLButtonElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const actions = useOrganizationChatActions({ organizationId, chats })
  const { menu, hover, rename, selectedChat, selectedChats, menuOpenChatId } = actions
  /**
   * Local, not URL, state: the sidebar stays mounted across every organization page, and opening
   * a result navigates, which would drop a query param and close the search mid-browse.
   */
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const debouncedQuery = useDebounce(searchQuery, SEARCH_DEBOUNCE_MS)
  const isSearching = isSearchOpen && searchQuery.trim().length > 0
  const saveRename = () => {
    void rename.saveRename()
  }
  const closeSearch = () => {
    setIsSearchOpen(false)
    setSearchQuery('')
  }
  const dismissSearch = () => {
    closeSearch()
    searchToggleRef.current?.focus()
  }
  const focusFirstResult = () => {
    resultsRef.current?.querySelector<HTMLElement>(CHAT_SEARCH_RESULT_SELECTOR)?.focus()
  }

  return (
    <>
      <SidebarSection
        title='Chats'
        railCollapsed={isCollapsed}
        className={cn(SIDEBAR_SECTION_GAP_CLASS, 'chats-section shrink-0')}
        action={
          isCollapsed
            ? undefined
            : ({ expanded, expand }) => (
                <Tooltip.Root>
                  <Tooltip.Trigger asChild>
                    <Button
                      ref={searchToggleRef}
                      aria-label='Search chats'
                      aria-pressed={isSearchOpen && expanded}
                      variant='quiet'
                      size='icon'
                      onMouseDown={(event) => {
                        if (isSearchOpen) event.preventDefault()
                      }}
                      onClick={() => {
                        if (isSearchOpen && expanded) closeSearch()
                        else {
                          expand()
                          setIsSearchOpen(true)
                        }
                      }}
                    >
                      <Search className='size-[14px]' />
                    </Button>
                  </Tooltip.Trigger>
                  <Tooltip.Content>
                    <p>Search chats</p>
                  </Tooltip.Content>
                </Tooltip.Root>
              )
        }
      >
        {isCollapsed ? (
          <div className='px-2'>
            <CollapsedSidebarMenu
              icon={<Task className='size-[16px] shrink-0 text-[var(--text-icon)]' />}
              hover={hover}
              ariaLabel='Chats'
              isEditing={rename.editingId !== null}
            >
              {isLoading ? null : chats.length === 0 ? (
                <SectionPlaceholder noun='chats' failed={isFailed} onRetry={onRetry} inMenu />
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
                    editValue={rename.value}
                    inputRef={rename.inputRef}
                    isRenaming={rename.isSaving}
                    onEditValueChange={rename.setValue}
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
            {isSearchOpen && (
              <SidebarRenameRow
                ref={searchInputRef}
                autoFocus
                maxLength={CHAT_SEARCH_QUERY_MAX_LENGTH}
                placeholder='Search chats'
                aria-label='Search chats'
                leadingAdornment={<Search className={chipContentIconClass} />}
                trailingAdornment={
                  <SidebarRowAction
                    aria-label='Close search'
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={dismissSearch}
                  >
                    <X className='size-[14px] text-[var(--text-icon)]' />
                  </SidebarRowAction>
                }
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                onBlur={() => {
                  if (!searchQuery.trim()) closeSearch()
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    dismissSearch()
                  } else if (event.key === 'ArrowDown' || event.key === 'Enter') {
                    event.preventDefault()
                    focusFirstResult()
                  }
                }}
              />
            )}
            {isSearching && (
              <div ref={resultsRef}>
                <ChatSearchResults
                  organizationId={organizationId}
                  /* Blank while typing, so Enter never lands on a match for an earlier query. */
                  query={searchQuery === debouncedQuery ? debouncedQuery : ''}
                  pathname={pathname}
                  onFocusInput={() => searchInputRef.current?.focus()}
                />
              </div>
            )}
            {!isSearching && !isLoading && (
              <>
                {chats.length === 0 && (
                  <SectionPlaceholder noun='chats' failed={isFailed} onRetry={onRetry} />
                )}
                {chats.map((chat) =>
                  rename.editingId === chat.id ? (
                    <SidebarRenameRow
                      key={chat.id}
                      ref={rename.inputRef}
                      aria-label={`Rename chat ${chat.name}`}
                      value={rename.value}
                      onChange={(event) => rename.setValue(event.target.value)}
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
      </SidebarSection>
      <ContextMenu
        isOpen={menu.isOpen}
        position={menu.position}
        menuRef={menu.menuRef}
        onClose={menu.closeMenu}
        onOpenInNewTab={actions.openInNewTab}
        onCopyLink={selectedChat ? actions.copyLink : undefined}
        onRename={actions.startRename}
        renameInputRef={rename.inputRef}
        onTogglePin={actions.togglePin}
        onMarkAsRead={actions.markRead}
        onMarkAsUnread={actions.markUnread}
        showOpenInNewTab={Boolean(selectedChat)}
        showRename={Boolean(selectedChat)}
        showPin={Boolean(selectedChat)}
        isPinned={Boolean(selectedChat?.isPinned)}
        showMarkAsRead={Boolean(selectedChat?.isUnread)}
        showMarkAsUnread={Boolean(selectedChat) && !selectedChat?.isUnread}
        onDelete={actions.startDelete}
        showDelete={actions.selectedCount > 0}
        selectedCount={actions.selectedCount}
        showDuplicate={false}
      />
      <DeleteModal
        isOpen={actions.chatsToDelete.length > 0}
        onClose={actions.cancelDelete}
        onConfirm={actions.confirmDelete}
        isDeleting={actions.isDeleting}
        itemType='task'
        itemName={actions.chatsToDelete.map((chat) => chat.name)}
      />
    </>
  )
}
