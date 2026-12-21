import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { ConversationMode } from '@/lib/mothership/chat/intent'
import { requireOrganizationBuildPermission } from '@/lib/mothership/chat/organization-chats'
import { isPlanModeEnabled } from '@/lib/mothership/feature-flags'

/**
 * The conversation modes a member may open now, as `authorizeOrganizationChat` decides it:
 * Assistant chats always, agent chats with Build, plan chats with Build and Plan mode. A read
 * that shows a person their chats' content filters by these so it never surfaces a chat whose
 * open would be denied.
 */
export async function openableConversationModes(
  context: Parameters<typeof requireOrganizationBuildPermission>[0]
): Promise<{ organization: ConversationMode[]; workspace: ConversationMode[] }> {
  const [canBuild, planEnabled] = await Promise.all([
    requireOrganizationBuildPermission(context).then(
      () => true,
      (error: unknown) => {
        if (error instanceof OrchestrationError && error.code === 'forbidden') return false
        throw error
      }
    ),
    isPlanModeEnabled(context.userId),
  ])
  return {
    organization: [
      'assistant',
      ...(canBuild ? (['agent'] as const) : []),
      ...(canBuild && planEnabled ? (['plan'] as const) : []),
    ],
    workspace: ['agent', ...(planEnabled ? (['plan'] as const) : [])],
  }
}
