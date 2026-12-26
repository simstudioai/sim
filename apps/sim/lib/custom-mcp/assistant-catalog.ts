import { createLogger } from '@sim/logger'
import { ASSISTANT_TOOL_DESCRIPTION_MAX_CHARS } from '@/lib/assistant-actions/limits'
import { loadAssistantToolPermissions } from '@/lib/assistant-actions/tool-permissions'
import { getSafeErrorDiagnostics } from '@/lib/core/errors/diagnostics'
import { parseCustomMcpToolId } from '@/lib/credential-groups/managed-mcp-connectors'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import { listUsableCustomMcpAccounts } from '@/lib/custom-mcp/account'
import { createCustomMcpConnection } from '@/lib/custom-mcp/connection'
import { customMcpSourceKey, resolveCustomMcpToolPolicy } from '@/lib/custom-mcp/tool-policy'
import { loadCustomMcpToolSettings } from '@/lib/custom-mcp/tool-settings'
import type { ToolSchema } from '@/lib/mothership/chat/payload'
import { isOrganizationCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'

const logger = createLogger('CustomMcpAssistantCatalog')

/** One turn often searches for tools several times; a list this recent is used as it is. */
const LIST_REUSE_MS = 60_000
/** Shared by every source, so a slow server cannot hold up the search for tools. */
const LIST_WAIT_MS = 3_000
/** A listing nobody waits for still finishes, so a sign-in it is renewing is not cut off. */
const LIST_TIMEOUT_MS = 30_000

interface AssistantCustomMcpToolsInput {
  organizationId: string
  userId: string
  /** Only the source this tool belongs to. */
  toolId?: string
}

/**
 * The tools of custom sources the person may use in Assistant, as their own account lists them.
 * A server that does not answer in time is offered with the tools it had last.
 */
export async function listAssistantCustomMcpTools({
  organizationId,
  userId,
  toolId,
}: AssistantCustomMcpToolsInput): Promise<ToolSchema[]> {
  const sourceId = toolId === undefined ? undefined : parseCustomMcpToolId(toolId)?.sourceId
  if (toolId !== undefined && !sourceId) return []
  const accounts = await listUsableCustomMcpAccounts(organizationId, userId, sourceId)
  if (accounts.length === 0) return []
  const [available, withheld] = await Promise.all([
    isScopedCredentialGroupsAvailable({ kind: 'organization', organizationId }),
    isOrganizationCapabilityWithheld(organizationId, userId, 'integrations.manage'),
  ])
  if (!available || withheld) return []

  const wait = AbortSignal.timeout(LIST_WAIT_MS)
  const timedOut = new Promise<never>((_, reject) => {
    if (wait.aborted) reject(wait.reason)
    wait.addEventListener('abort', () => reject(wait.reason), { once: true })
  })
  timedOut.catch(() => {})
  const listed = await Promise.all(
    accounts.map(async ({ credentialId, sourceId, sourceName, toolsRefreshedAt }) => {
      if (!toolsRefreshedAt || Date.now() - toolsRefreshedAt.getTime() > LIST_REUSE_MS) {
        const connection = createCustomMcpConnection({
          organizationId,
          userId,
          credentialId,
          signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
          signInChanged: () => new Error('The connection changed while its tools were listed'),
        })
        try {
          const refreshed = connection.refreshTools()
          /** Not awaited: a server that does not answer may not close either. */
          void refreshed
            .catch(() => {})
            .then(() => connection.close())
            .catch(() => {})
          await Promise.race([refreshed, timedOut])
        } catch (error) {
          logger.warn('Custom source tools could not be listed; offering the last list', {
            sourceId,
            error: getSafeErrorDiagnostics(error),
          })
        }
      }
      const scope = { organizationId, userId, credentialId }
      const [settings, permissions] = await Promise.all([
        loadCustomMcpToolSettings(scope),
        loadAssistantToolPermissions(scope),
      ])
      if (!settings?.account.active) return []
      return settings.tools.flatMap(({ toolId, decision, current }): ToolSchema[] =>
        resolveCustomMcpToolPolicy(decision, current, permissions.overrides[toolId]) === 'block'
          ? []
          : [
              {
                name: toolId,
                service: customMcpSourceKey(sourceId),
                serviceName: sourceName,
                description: `${sourceName} - ${(current.description ?? decision.name).slice(0, ASSISTANT_TOOL_DESCRIPTION_MAX_CHARS)}`,
                input_schema: current.inputSchema,
                ...(current.outputSchema ? { output_schema: current.outputSchema } : {}),
                assistant: { effect: decision.effect, version: decision.revision },
              },
            ]
      )
    })
  )
  return listed.flat()
}
