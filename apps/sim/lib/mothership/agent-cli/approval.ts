import { isRecordLike } from '@sim/utils/object'
import { resolveEmbeddedCliCommand, type V2OperationName } from 'sim/embed'
import { AgentCliRequest } from '@/lib/mothership/generated/agent-cli'
import { TOOL_CATALOG } from '@/lib/mothership/generated/tool-catalog-v1'

/**
 * The v2 operations a `sim_cli` command must hold for the user's decision: promoting or
 * rolling back a deployed version, deploying or undeploying a workflow as an API, chat or
 * MCP tool, deleting a workflow MCP server, running, resuming or cancelling a workflow
 * run, and executing an integration tool. Undeploy is gated with deploy, and rollback with
 * activating a version, because each pair runs the same use case.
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
])

/** Saving how Search uses a source changes it for the whole organization; the rest only reads. */
export function serviceActionRequiresApproval(name: string, input: unknown): boolean {
  return name === 'search_sources' && isRecordLike(input) && input.action === 'custom_save'
}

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
      serviceActionRequiresApproval(invocation.name, invocation.input)
    )
  if (invocation.kind !== 'cli') return false
  const command = resolveEmbeddedCliCommand(invocation.argv)
  if (command === undefined) return true
  return command?.operations.some((operation) => APPROVAL_GATED_OPERATIONS.has(operation)) === true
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
