import { getChatPasswordContract } from '@/lib/api/contracts/chats'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  chatDeploymentOperations,
  revealChatDeploymentPassword,
} from '@/lib/chat-deployments/application'
import { createInternalChatDeploymentErrorPolicy } from '@/app/api/chat/error-policy'

export const dynamic = 'force-dynamic'

/**
 * Reveals a chat deployment's current password to a workspace admin. Every
 * reveal is audited by the use case; the error body stays deliberately opaque
 * because the decryption log names the reason for operators.
 */
export const GET = defineInternalJsonRoute({
  contract: getChatPasswordContract,
  auth: internalSessionAuth,
  operation: chatDeploymentOperations.revealPassword,
  rateLimit: internalRateLimits.none({
    reason: 'Authenticated workspace UI password reveals retain their existing admission policy.',
  }),
  errorPolicy: createInternalChatDeploymentErrorPolicy('Failed to reveal chat password'),
  mapInput: ({ params }) => ({ chatDeploymentId: params.id }),
  useCase: revealChatDeploymentPassword,
  responseHeaders: () => ({ 'Cache-Control': 'private, no-store' }),
})
