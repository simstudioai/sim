import { resolveEmbeddedCliCommand, type V2OperationName } from 'sim/embed'
import { AgentCliRequest } from '@/lib/mothership/generated/agent-cli'
import { TOOL_CATALOG } from '@/lib/mothership/generated/tool-catalog-v1'

/** The `organizations search` commands an organization chat runs on its organization. */
const ORGANIZATION_SEARCH_GROUPS = ['integrations', 'custom-sources']

/** Changes to Search for a whole organization. Each is asked about every time. */
const ORGANIZATION_SEARCH_CHANGES = [
  'updateSearchIntegration',
  'createCustomSearchSource',
  'updateCustomSearchSource',
  'deleteCustomSearchSource',
  'enableCustomSearchSource',
  'disableCustomSearchSource',
  'updateCustomSearchSourceTools',
  'saveCustomSearchSourceSetup',
  'deleteCustomSearchSourceSetup',
] as const satisfies readonly V2OperationName[]

/** Changes whose whole content is in one value, which a file would keep from whoever approves. */
const SHOWN_IN_FULL: ReadonlySet<V2OperationName> = new Set<V2OperationName>([
  'updateCustomSearchSourceTools',
  'saveCustomSearchSourceSetup',
])

/** Why an organization Search change is refused in a turn that cannot ask anyone. */
export const SEARCH_CHANGE_NEEDS_APPROVAL =
  'This changes Search for the whole organization, so a person must approve it, and nobody can be asked here. Tell them to run it themselves with the Sim CLI or in Settings.'

/** Whether a service call is `search sources approve`, the older way to change an integration. */
export function changesSearchIntegration({ name, input }: { name: string; input: object }) {
  return name === 'search_sources' && 'action' in input && input.action === 'approve'
}

export interface OrganizationSearchCommand {
  /** A person must have approved it, which only a turn that can ask allows. */
  changes: boolean
  /** Its values are written in the command, never read from a file. */
  shownInFull: boolean
}

/**
 * The v2 operations a `sim_cli` command must hold for the user's decision: promoting or
 * rolling back a deployed version, deploying or undeploying a workflow as an API, chat or
 * MCP tool, deleting a workflow MCP server, running, resuming or cancelling a workflow
 * run, executing an integration tool, and changing an organization's Search sources. Undeploy
 * is gated with deploy, and rollback with activating a version, because each pair runs the
 * same use case.
 */
const APPROVAL_GATED_OPERATIONS: ReadonlySet<V2OperationName> = new Set<V2OperationName>([
  'activateWorkflowVersion',
  'rollbackWorkflow',
  'deployWorkflow',
  'undeployWorkflow',
  'replaceWorkflowChatDeployment',
  'deleteWorkflowChatDeployment',
  'deployWorkflowMcpTool',
  'undeployWorkflowMcpTool',
  'deleteWorkflowMcpServer',
  'executeWorkflow',
  'resumeWorkflow',
  'cancelWorkflowRun',
  'executeTool',
  ...ORGANIZATION_SEARCH_CHANGES,
])

/**
 * Whether a `sim_cli` call must be held for the user's decision. Its argv is resolved by
 * the CLI's own parser, so the answer is about the command that would run, and a `--yes`
 * in that argv answers only the CLI's prompt, never this one. Argv the parser cannot
 * follow is held; a malformed request is not, because `executeSimCli` refuses it.
 */
export function cliRequestRequiresApproval(request: unknown): boolean {
  const parsed = AgentCliRequest.safeParse(request)
  if (!parsed.success) return false
  const { invocation } = parsed.data
  if (invocation.kind === 'service')
    return (
      TOOL_CATALOG[invocation.name]?.requiresApproval === true ||
      changesSearchIntegration(invocation)
    )
  if (invocation.kind !== 'cli') return false
  const command = resolveEmbeddedCliCommand(invocation.argv)
  if (command === undefined) return true
  return command?.operations.some((operation) => APPROVAL_GATED_OPERATIONS.has(operation)) === true
}

/**
 * How a `sim_cli` call works on an organization's Search, or undefined when it does not.
 * Help and a usage error call nothing, so they need no workspace to be answered.
 */
export function cliOrganizationSearchCommand(
  request: AgentCliRequest
): OrganizationSearchCommand | undefined {
  if (request.invocation.kind !== 'cli') return undefined
  const command = resolveEmbeddedCliCommand(request.invocation.argv)
  if (command === null)
    return request.workspaceId ? undefined : { changes: false, shownInFull: false }
  const [domain, area, group = ''] = command?.path ?? []
  if (!command || domain !== 'organizations' || area !== 'search') return undefined
  if (!ORGANIZATION_SEARCH_GROUPS.includes(group)) return undefined
  const gated: readonly V2OperationName[] = ORGANIZATION_SEARCH_CHANGES
  return {
    changes: command.operations.some((operation) => gated.includes(operation)),
    shownInFull: command.operations.some((operation) => SHOWN_IN_FULL.has(operation)),
  }
}

/**
 * The tool name (`cli_workflows_deploy`) of the command a `sim_cli` call would run, as the
 * CLI's parser resolves it. The row's own name is the worker's reading of the same argv;
 * an always-allow saved under that name covers the call only when the two agree, so a
 * row named for one command, or for no command at all, never carries another's consent.
 */
export function cliCommandToolName(request: unknown): string | undefined {
  const parsed = AgentCliRequest.safeParse(request)
  if (!parsed.success || parsed.data.invocation.kind !== 'cli') return undefined
  const command = resolveEmbeddedCliCommand(parsed.data.invocation.argv)
  return command ? `cli_${command.path.join('_').replace(/-/g, '_')}` : undefined
}
