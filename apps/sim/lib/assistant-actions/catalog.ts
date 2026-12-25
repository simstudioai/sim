import { assistantSearchSourceForProvider } from '@/lib/assistant-actions/providers'
import { getBlockVisibility } from '@/lib/core/config/block-visibility'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { findCredentialGroupProviderFromProviderId } from '@/lib/credential-groups/providers'
import type { DbOrTx } from '@/lib/db/types'
import { projectIntegrationToolsForViewer } from '@/lib/integrations/tool-projection'
import { requiresScopedRetrieval } from '@/lib/knowledge/live/policy-schema'
import { livePolicyFor, loadLiveSearchPolicies } from '@/lib/knowledge/live/policy-store'
import { requireUsableSearchSource, type SearchViewer } from '@/lib/knowledge/search/source-access'
import { projectAssistantConnectedAccountTool } from '@/lib/mothership/assistant/connected-account-tool'
import { isAssistantIntegrationTool } from '@/lib/mothership/assistant/tool-policy'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'

/** Settings and execution expose the same administrator-authorized, personal-account operations. */
export async function loadAssistantIntegrationTools(
  scope: { organizationId: string; userId: string },
  executor?: DbOrTx
) {
  const [visibility, config] = await Promise.all([
    getBlockVisibility({ userId: scope.userId, orgId: scope.organizationId }, executor),
    getUserPermissionConfigForOrganization(scope.organizationId, scope.userId, executor),
  ])
  const tools = projectIntegrationToolsForViewer(visibility, config)
    .tools.map((entry) => ({
      ...entry,
      config: projectAssistantConnectedAccountTool(entry.config),
    }))
    .filter(({ config: tool }) => isAssistantIntegrationTool(tool) && tool.oauth)
  const providers = [
    ...new Set(
      tools.flatMap(({ config: tool }) => {
        const provider =
          tool.oauth && findCredentialGroupProviderFromProviderId(tool.oauth.provider)
        return provider ? [provider] : []
      })
    ),
  ]
  return { tools, config, providers }
}

/** Direct operations cannot bypass who may use a Search source, or its administrator-defined content boundary. */
async function requireAssistantProviderAccess(
  organizationId: string,
  viewer: SearchViewer,
  providerId: string
) {
  const source = assistantSearchSourceForProvider(providerId)
  if (!source) return
  await requireUsableSearchSource(organizationId, viewer, source)
  const policies = await loadLiveSearchPolicies({ organizationId })
  if (requiresScopedRetrieval(source, livePolicyFor(policies, source)))
    throw new OrchestrationError(
      'forbidden',
      'This organization restricts content access for this app. Use search_workspace and read_document within that scope.'
    )
}

/** Whether a person may use one tool through their own account: its provider, then the tool itself. */
export async function requireAssistantToolAccess(
  { organizationId, userId, grants }: SearchViewer & { organizationId: string },
  providerId: string,
  toolId: string
) {
  const [visibility, config] = await Promise.all([
    getBlockVisibility({ userId, orgId: organizationId }),
    getUserPermissionConfigForOrganization(organizationId, grants ? userId : null),
    requireAssistantProviderAccess(organizationId, { userId, grants }, providerId),
  ])
  const { tools } = projectIntegrationToolsForViewer(visibility, config)
  if (!tools.some((tool) => tool.toolId === toolId))
    throw new OrchestrationError('forbidden', 'This integration operation is unavailable.')
}
