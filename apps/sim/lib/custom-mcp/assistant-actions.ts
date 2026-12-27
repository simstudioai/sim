import { db } from '@sim/db'
import type { AssistantActionBinding } from '@sim/db/schema'
import { requireReviewableSize } from '@/lib/assistant-actions/binding'
import { loadAssistantToolPermissions } from '@/lib/assistant-actions/tool-permissions'
import type { AssistantToolPermissionScope } from '@/lib/assistant-actions/types'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { parseCustomMcpToolId } from '@/lib/credential-groups/managed-mcp-connectors'
import { listUsableCustomMcpAccounts } from '@/lib/custom-mcp/account'
import {
  customMcpArgumentsHash,
  type CustomMcpCallBinding,
  decideCustomMcpTool,
} from '@/lib/custom-mcp/call'
import { loadCustomMcpToolSettings } from '@/lib/custom-mcp/tool-settings'
import type { DbOrTx } from '@/lib/db/types'
import { validateToolArguments } from '@/lib/mcp/application/execute-tool'

/** What the approval card can show; a call with more could not be reviewed in full. */
const MAX_ARGUMENTS = 256
const MAX_ARGUMENT_NAME_CHARS = 256

export async function requireCustomMcpCredentialId(
  { organizationId, userId }: Pick<AssistantToolPermissionScope, 'organizationId' | 'userId'>,
  toolId: string
) {
  const sourceId = parseCustomMcpToolId(toolId)?.sourceId
  const [account] = sourceId
    ? await listUsableCustomMcpAccounts(organizationId, userId, sourceId)
    : []
  if (!account)
    throw new OrchestrationError(
      'forbidden',
      'This source is not connected to your account, or an admin turned it off.'
    )
  return account.credentialId
}

/**
 * Whether the person's settings allow this call, ask first, or refuse it, from the tools their
 * account had when last listed. Running it checks again against the server's tools at that moment.
 */
export async function resolveCustomMcpActionPolicy(
  scope: AssistantToolPermissionScope,
  { toolId, args }: { toolId: string; args: Record<string, unknown> },
  executor: DbOrTx = db
): Promise<{ binding: AssistantActionBinding; policy: 'allow' | 'ask' }> {
  requireReviewableSize(args)
  const names = Object.keys(args)
  if (names.length > MAX_ARGUMENTS || names.some((name) => name.length > MAX_ARGUMENT_NAME_CHARS))
    throw new OrchestrationError('validation', 'This call has too many or too long argument names.')
  const settings = await loadCustomMcpToolSettings(scope, executor)
  const tool = settings?.tools.find((entry) => entry.toolId === toolId)
  if (!settings?.account.active || !tool)
    throw new OrchestrationError(
      'forbidden',
      'This tool is not available to your account. Search for the tools it can use.'
    )
  const { decision, current } = tool
  const permissions = await loadAssistantToolPermissions(scope, executor)
  const { binding, policy } = decideCustomMcpTool({
    connection: { credentialId: scope.credentialId, ...settings.connection },
    tool: decision,
    current,
    override: permissions.overrides[toolId],
    approvalRequired: !settings.canAutoApprove,
    args,
  })
  validateToolArguments({ inputSchema: { type: 'object', ...current.inputSchema } }, args)
  const { credentialId, serverId, oauthConfigVersion, grantedAt, definitionHash } = binding
  return {
    binding: {
      credentialId,
      operationVersion: binding.toolRevision,
      effect: binding.effect,
      customMcp: { serverId, oauthConfigVersion, grantedAt, definitionHash },
    },
    policy,
  }
}

/** The approval an admitted call was given, from its record and the arguments it runs with. */
export function approvedCustomMcpBinding(
  { credentialId, effect, operationVersion, customMcp }: AssistantActionBinding,
  toolName: string,
  args: Record<string, unknown>
): CustomMcpCallBinding {
  if (!customMcp) throw new Error('A custom source call was admitted without its binding')
  return {
    ...customMcp,
    credentialId,
    effect,
    toolName,
    toolRevision: operationVersion,
    argumentsHash: customMcpArgumentsHash(args),
  }
}
