import { isDeepStrictEqual } from 'node:util'
import type { ManagedMcpToolSnapshot } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { sortObjectKeysDeep } from '@sim/utils/object'
import { loadAssistantToolPermissions } from '@/lib/assistant-actions/tool-permissions'
import type {
  AssistantToolPermissions,
  AssistantToolPermissionScope,
} from '@/lib/assistant-actions/types'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import { loadCustomMcpAccount, loadSortedCustomMcpTools } from '@/lib/custom-mcp/account'
import {
  customMcpDefinitionHash,
  customMcpToolKey,
  needsNewDecision,
  resolveCustomMcpToolPolicy,
  type SortedCustomMcpTool,
} from '@/lib/custom-mcp/tool-policy'
import { isOrganizationCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'

interface CustomMcpCall extends AssistantToolPermissionScope {
  toolName: string
  args: Record<string, unknown>
  /**
   * `setup` is an admin trying a Search setup, which may be before the source is on, and
   * `setup_call` is one call with arguments a model may have written. `unattended` is a run with
   * nobody there to answer an approval.
   */
  surface: 'search' | 'setup' | 'setup_call' | 'assistant' | 'unattended'
}

/** Everything an approval was given for. Any difference later means asking again. */
export interface CustomMcpCallBinding {
  credentialId: string
  serverId: string
  oauthConfigVersion: number | null
  grantedAt: string | null
  toolName: string
  effect: 'read' | 'write'
  toolRevision: number
  definitionHash: string
  argumentsHash: string
}

export function customMcpArgumentsHash(args: Record<string, unknown>) {
  return sha256Hex(JSON.stringify(sortObjectKeysDeep(args)))
}

interface CustomMcpToolCheck {
  connection: Pick<
    CustomMcpCallBinding,
    'credentialId' | 'serverId' | 'oauthConfigVersion' | 'grantedAt'
  >
  tool: SortedCustomMcpTool
  current: ManagedMcpToolSnapshot
  override: AssistantToolPermissions['overrides'][string] | undefined
  /** The organization does not let this person allow tools without being asked. */
  approvalRequired: boolean
  args: Record<string, unknown>
}

/** What an added tool may do for the person, and everything an approval of this call covers. */
export function decideCustomMcpTool({
  connection,
  tool,
  current,
  override,
  approvalRequired,
  args,
}: CustomMcpToolCheck): { binding: CustomMcpCallBinding; policy: 'allow' | 'ask' } {
  const saved = resolveCustomMcpToolPolicy(tool, current, override)
  if (saved === 'block') throw refuse('This tool is blocked in your account permissions.')
  return {
    binding: {
      ...connection,
      toolName: tool.name,
      effect: tool.effect,
      toolRevision: tool.revision,
      definitionHash: customMcpDefinitionHash(current),
      argumentsHash: customMcpArgumentsHash(args),
    },
    policy: saved === 'allow' && approvalRequired ? 'ask' : saved,
  }
}

const refuse = (message: string) => new OrchestrationError('forbidden', message)

async function requireUsableAccount(call: CustomMcpCall) {
  const [account, available] = await Promise.all([
    loadCustomMcpAccount(call),
    isScopedCredentialGroupsAvailable({
      kind: 'organization',
      organizationId: call.organizationId,
    }),
  ])
  if (!available) throw refuse('Organization connected accounts are unavailable.')
  if (!account) throw new OrchestrationError('not_found', 'Connected account not found')
  const settingUp = call.surface === 'setup' || call.surface === 'setup_call'
  if (settingUp ? !account.adminCanTry : !account.sourceOn)
    throw refuse('This source is not available.')
  if (!account.connected) throw refuse('Reconnect your account to use this source.')
  return account
}

/** The one decision on whether a person may make a call now, against the tools their account sees. */
async function checkCustomMcpCall(call: CustomMcpCall, tools: readonly ManagedMcpToolSnapshot[]) {
  const account = await requireUsableAccount(call)
  const current = tools.find((tool) => tool.name === call.toolName)
  if (!current) throw refuse('This tool is not available to your account.')
  const [sorted, permissions, approvalRequired] = await Promise.all([
    loadSortedCustomMcpTools(account.sourceId),
    loadAssistantToolPermissions(call),
    isOrganizationCapabilityWithheld(
      call.organizationId,
      call.userId,
      'copilot.tool_auto_approval'
    ),
  ])
  const tool = sorted.get(call.toolName)
  if (!tool || needsNewDecision(tool, current)) throw refuse('An admin has not added this tool.')

  const { binding, policy } = decideCustomMcpTool({
    connection: {
      credentialId: account.credentialId,
      serverId: account.serverId,
      oauthConfigVersion: account.oauthConfigVersion,
      grantedAt: account.grantedAt?.toISOString() ?? null,
    },
    tool,
    current,
    override: permissions.overrides[customMcpToolKey(account.sourceId, tool.name)],
    approvalRequired,
    args: call.args,
  })
  if (call.surface === 'setup_call' && policy === 'ask')
    throw refuse('You set this tool to ask first, so it cannot be called while setting up Search.')
  if (call.surface !== 'assistant' && call.surface !== 'unattended') {
    if (tool.effect !== 'read' || (call.surface === 'search' && !account.searchSetup))
      throw refuse('This tool cannot be used in Search.')
    return { binding, policy: 'allow' as const }
  }
  if (policy === 'ask' && call.surface === 'unattended')
    throw refuse('This tool needs approval, so it cannot run unattended.')
  return { binding, policy }
}

/**
 * Every call to a custom source runs through here: the server is not contacted until the account is
 * usable, and the call is checked before it is sent and again before its result is returned.
 * `approved` is the binding from an earlier `needs_approval` answer, and is refused if the
 * arguments, the tool, the connection or the admin's decision has changed since.
 */
export async function runCustomMcpCall<Result>({
  call,
  approved,
  listTools,
  send,
}: {
  call: CustomMcpCall
  /** Read from the server's own record of a person's approval, never taken from a client. */
  approved?: CustomMcpCallBinding
  /** The tools the server lists for this account now, never a saved snapshot. */
  listTools: () => Promise<ManagedMcpToolSnapshot[]>
  /** Sends exactly the arguments that were checked, on the connection they were checked for. */
  send: (args: Record<string, unknown>, binding: CustomMcpCallBinding) => Promise<Result>
}): Promise<
  | { status: 'completed'; result: Result }
  | { status: 'needs_approval'; binding: CustomMcpCallBinding }
> {
  await requireUsableAccount(call)
  const tools = await listTools()
  const { binding, policy } = await checkCustomMcpCall(call, tools)
  if (approved && !isDeepStrictEqual(approved, binding))
    throw new OrchestrationError('conflict', 'This changed after you approved it. Review it again.')
  if (policy === 'ask' && !approved) return { status: 'needs_approval', binding }

  const result = await send(call.args, binding)
  const withhold = (code: 'forbidden' | 'internal', cause?: unknown) =>
    new OrchestrationError(
      code,
      'The call ran, but your access could not be confirmed afterwards, so its result is withheld.',
      { cause }
    )
  const after = await checkCustomMcpCall(call, tools).catch((error: unknown) => {
    throw withhold(error instanceof OrchestrationError ? 'forbidden' : 'internal', error)
  })
  if (!isDeepStrictEqual(after.binding, binding) || (after.policy === 'ask' && !approved))
    throw withhold('forbidden')
  return { status: 'completed', result }
}
