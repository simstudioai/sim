import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { ConversationMode } from '@/lib/mothership/chat/intent'
import { requireOrganizationBuildPermission } from '@/lib/mothership/chat/organization-chats'
import { isPlanModeEnabled } from '@/lib/mothership/feature-flags'
import { withoutExemptionListener } from '@/lib/permission-groups/exemption-use.server'

/**
 * The conversation modes a member may open now, as `authorizeOrganizationChat` decides it:
 * Assistant chats always, agent chats with Build, plan chats with Build and Plan mode. Filter
 * content reads by these so they never surface a chat the member cannot open.
 */
export async function openableConversationModes(
  context: Parameters<typeof requireOrganizationBuildPermission>[0]
): Promise<{ organization: ConversationMode[]; workspace: ConversationMode[] }> {
  const [canBuild, planEnabled] = await Promise.all([
    withoutExemptionListener(() => requireOrganizationBuildPermission(context)).then(
      () => true,
      (error: unknown) => {
        if (error instanceof OrchestrationError && error.code === 'forbidden') return false
        throw error
      }
    ),
    isPlanModeEnabled(context.userId),
  ])
  const workspace: ConversationMode[] = planEnabled ? ['agent', 'plan'] : ['agent']
  return { organization: canBuild ? ['assistant', ...workspace] : ['assistant'], workspace }
}
