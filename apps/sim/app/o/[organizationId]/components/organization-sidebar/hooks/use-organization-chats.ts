import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import { organizationRoutes } from '@/lib/navigation/paths'
import { serializeOrganizationHome } from '@/app/o/[organizationId]/home/search-params'
import { useOrganizationMothershipChats } from '@/hooks/queries/mothership-chats'

export interface OrganizationChat {
  id: string
  name: string
  href: string
  /** A run is in progress. */
  isActive?: boolean
  /** Has a reply the viewer has not opened. */
  isUnread?: boolean
  isPinned?: boolean
}

/** Where a chat opens: Assistant chats in Search, the rest in Chat. */
export function organizationChatHref(organizationId: string, chat: { id: string; mode?: string }) {
  return chat.mode === 'assistant'
    ? organizationRoutes(organizationId).searchChat(chat.id)
    : organizationRoutes(organizationId).chat(chat.id)
}

/**
 * Where the page goes when the chat open at `href` is deleted: Home, in Assistant mode for an
 * Assistant chat.
 */
export function organizationChatDeleteRedirect(organizationId: string, href: string) {
  const routes = organizationRoutes(organizationId)
  return href.startsWith(`${routes.searchChats}/`)
    ? serializeOrganizationHome(routes.home, { mode: 'assistant' })
    : routes.home
}

/** Lists only the current member's private organization conversations. */
export function useOrganizationChats(organizationId: string, enabled = true) {
  const query = useOrganizationMothershipChats(organizationId, 'active', { enabled })
  const chats: OrganizationChat[] = (readableData(query) ?? []).map((chat) => ({
    id: chat.id,
    name: chat.name,
    href: organizationChatHref(organizationId, chat),
    isActive: chat.isActive,
    isUnread: chat.isUnread,
    isPinned: chat.isPinned,
  }))
  return {
    chats,
    isLoading: query.isPending,
    isFailed: isBlockingQueryError(query),
    isFetching: query.isFetching,
    refetch: query.refetch,
  }
}
