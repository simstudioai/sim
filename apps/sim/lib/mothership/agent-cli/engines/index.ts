import { getUserFacingErrorMessage } from '@/lib/core/errors/database-query-error'
import { workflowDepsCommand } from '@/lib/mothership/agent-cli/engines/deps'
import { docsSearchCommand } from '@/lib/mothership/agent-cli/engines/docs-search'
import { fileReadCommand } from '@/lib/mothership/agent-cli/engines/file-read'
import { fileViewCommand } from '@/lib/mothership/agent-cli/engines/file-view'
import { workflowLintCommand } from '@/lib/mothership/agent-cli/engines/lint'
import { logsQueryCommand } from '@/lib/mothership/agent-cli/engines/query'
import { universalGrepCommand } from '@/lib/mothership/agent-cli/engines/universal-grep'
import { workflowApiCommand } from '@/lib/mothership/agent-cli/engines/workflow-api'
import { workflowInputsCommand } from '@/lib/mothership/agent-cli/engines/workflow-inputs'
import { workflowToolsCommand } from '@/lib/mothership/agent-cli/engines/workflow-tools'
import {
  type AgentCliEngine,
  agentCliFail,
  type AgentCliFlags,
  type AgentCliResult,
  type AgentCliRuntime,
} from '@/lib/mothership/agent-cli/types'

/**
 * Every sim-executed augmentation engine, keyed by the worker's canonical command name.
 * The worker's registry (grammar/augmentations.ts) and this map must agree exactly —
 * the worker's augmentation-drift check reads these keys. Worker-answered commands
 * (blocks tips, outputs get, integrations list) never reach this map.
 */
export const AUGMENTATION_ENGINES: Readonly<Record<string, AgentCliEngine>> = {
  'files read': fileReadCommand,
  'files view': fileViewCommand,
  'docs search': docsSearchCommand,
  grep: universalGrepCommand,
  'logs query': logsQueryCommand,
  'workflows deps': workflowDepsCommand,
  'workflows lint': workflowLintCommand,
  'workflows api': workflowApiCommand,
  'workflows inputs': workflowInputsCommand,
  'workflows tools': workflowToolsCommand,
}

export type WorkspaceFreeEngine = NonNullable<AgentCliEngine['withoutWorkspace']>

/**
 * The engine an organization chat may run without naming a workspace, if `name` is one; like
 * {@link runEngine}, it yields a failed result instead of throwing.
 */
export function workspaceFreeEngine(name: string): WorkspaceFreeEngine | undefined {
  const engine = Object.hasOwn(AUGMENTATION_ENGINES, name) ? AUGMENTATION_ENGINES[name] : undefined
  const run = engine?.withoutWorkspace
  return run && ((positionals, flags, caller) => settle(() => run(positionals, flags, caller)))
}

/** A throw becomes a failed result whose stderr never carries a database query. */
async function settle(run: () => Promise<AgentCliResult>): Promise<AgentCliResult> {
  try {
    return await run()
  } catch (error) {
    return agentCliFail(getUserFacingErrorMessage(error))
  }
}

/**
 * Runs one engine by the worker's name; an engine that throws yields a failed result, never a
 * throw. Its stderr reaches the model, so a database failure never carries its query there.
 */
export async function runEngine(
  name: string,
  positionals: string[],
  runtime: AgentCliRuntime,
  flags: AgentCliFlags
): Promise<AgentCliResult> {
  const engine = AUGMENTATION_ENGINES[name]
  if (!engine) return agentCliFail(`No engine for agent command "${name}".`)
  return settle(() => engine.execute(positionals, runtime, flags))
}
