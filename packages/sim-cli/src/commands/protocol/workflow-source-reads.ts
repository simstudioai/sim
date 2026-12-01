import type { Command } from 'commander'
import { setWorkingDirectoryWorkspace } from '../../context'
import { heldAction } from '../../runtime/build'
import { callsOperations } from '../../runtime/called-operations'
import { absoluteDirOption, enclosingWorkspace } from './source-dir'
import { heldWorkflowId, resolveWorkflow } from './workflow-source-get'

const DIR_FLAG = 'dir'

/** The generated `workflows source <name>` leaf with the action it holds, given `--dir`. */
function generatedLeafWithDir(
  source: Command,
  name: string,
  reads: string
): [Command, (args: unknown[]) => void | Promise<void>] {
  const leaf = source.commands.find((command) => command.name() === name)
  const previous = heldAction(leaf)
  if (!leaf || !previous) {
    throw new Error(
      `workflows source ${name} must be registered before --dir can be attached to it`
    )
  }
  leaf.option(
    `--${DIR_FLAG} <dir>`,
    `Source directory whose ${reads} to read (default: the one the command runs in)`
  )
  absoluteDirOption(leaf)
  return [leaf, previous]
}

/**
 * The `--dir` the command was given, after making it the directory the command acts in: the
 * workspace it names is the one read, as for a command run inside it.
 */
async function actInDirectory(command: Command): Promise<string | undefined> {
  const dir: unknown = command.getOptionValue(DIR_FLAG)
  if (typeof dir !== 'string') return undefined
  const named = await enclosingWorkspace(dir)
  if (named) setWorkingDirectoryWorkspace(command, named)
  return dir
}

/**
 * Teaches the generated `workflows source resources` and `catalog` leaves the `--dir <dir>` every
 * other `workflows source` command takes: each reads the workspace the directory names, and
 * `catalog` also the block types placed in the workflow the directory holds. `catalog
 * --workflow-id` takes a workflow's exact name as well as its id, as `get` does. Commander offers
 * no way to read the action a leaf holds, so it is captured and delegated to, as `get` does.
 */
export function attachWorkflowSourceReads(source: Command): void {
  const [resources, readResources] = generatedLeafWithDir(source, 'resources', 'workspace')
  resources.action(async (_options: unknown, command: Command): Promise<void> => {
    await actInDirectory(command)
    await readResources(command.processedArgs)
  })

  const [catalog, readCatalog] = generatedLeafWithDir(source, 'catalog', 'workspace and workflow')
  const connectCatalog = callsOperations(catalog, ['getSourceCatalog', 'listWorkflows'])
  catalog.action(async (_options: unknown, command: Command): Promise<void> => {
    const dir = await actInDirectory(command)
    const workflow: unknown = command.getOptionValue('workflowId')
    if (typeof workflow === 'string') {
      command.setOptionValue('workflowId', await resolveWorkflow(connectCatalog().client, workflow))
    } else if (dir !== undefined) {
      const held = await heldWorkflowId(dir)
      if (held !== null) command.setOptionValue('workflowId', held)
    }
    await readCatalog(command.processedArgs)
  })
}
