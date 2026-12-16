import { resourceParam } from '@/lib/mothership/chat/search-params'
import { organizationRoutes } from '@/lib/navigation/paths'

/** Preserve the selected resource when a new conversation receives its default chat URL. */
export function chatUrl(organizationId: string, chatId: string): string {
  const routes = organizationRoutes(organizationId)
  const current = new URLSearchParams(window.location.search)
  const carried = new URLSearchParams()
  const resource = current.get(resourceParam.key)
  if (resource) carried.set(resourceParam.key, resource)
  const search = carried.toString()
  return `${routes.chat(chatId)}${search ? `?${search}` : ''}`
}
