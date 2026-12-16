import { listDesktopTrayChatsContract } from '@/lib/api/contracts/mothership-chats'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalOrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { listDesktopTrayChats } from '@/lib/mothership/chat/application/desktop-tray-chats'

/**
 * Serves desktop shells older than the organization-surface tray, whose Recent chats menu reads
 * this path. Delete it once `MIN_DESKTOP_VERSION` reaches that release.
 */
export const GET = defineInternalJsonRoute({
  contract: listDesktopTrayChatsContract,
  auth: internalSessionAuth,
  operation: listDesktopTrayChats.operation,
  rateLimit: internalRateLimits.none({
    reason: 'Read by the desktop tray on menu open and a slow refresh, as the chat list it mirrors',
  }),
  errorPolicy: internalOrganizationErrorPolicy,
  mapInput: () => ({}),
  useCase: listDesktopTrayChats,
  present: (chats) => ({ success: true as const, chats }),
})
