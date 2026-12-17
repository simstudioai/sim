import { getBYOKKey } from '@/lib/api-key/byok'
import { isWorkspaceOnEnterprisePlan } from '@/lib/billing/core/subscription'
import { isHosted } from '@/lib/core/config/env-flags'

/**
 * The workspace's Anthropic key for its Chat requests, on hosted Sim's Enterprise plan. Enterprise
 * credential failures must not silently send customer content on a hosted key.
 *
 * Never on self-hosted Sim, where the operator chooses Chat's models and hosts on the Mothership: a
 * key saved for workflow blocks would move a Bedrock-only Chat to Anthropic's API.
 */
export async function resolveEnterpriseByokKey(
  workspaceId: string | undefined
): Promise<string | null> {
  if (!isHosted || !workspaceId || !(await isWorkspaceOnEnterprisePlan(workspaceId))) return null
  const byok = await getBYOKKey(workspaceId, 'anthropic')
  return byok?.apiKey ?? null
}
