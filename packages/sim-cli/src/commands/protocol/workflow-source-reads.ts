import { posix } from 'node:path'
import type { Command } from 'commander'
import { profileFrom, setWorkingDirectoryWorkspace } from '../../context'
import { embedStore } from '../../embed-context'
import { SimApiError } from '../../http/client'
import { heldAction } from '../../runtime/build'
import { callsOperations } from '../../runtime/called-operations'
import { absoluteDirOption, directoryWorkspace, enclosingWorkspace } from './source-dir'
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
  leaf.option(`--${DIR_FLAG} <dir>`, `Source directory whose ${reads} to read`, '.')
  absoluteDirOption(leaf)
  return [leaf, previous]
}

/**
 * Makes `--dir` the directory the command acts in, as if run inside it: the workspace it (or a
 * directory above it) names is the one read, and none when it names none. A `--workspace` or
 * `SIM_WORKSPACE` naming another one than its record is refused, as the directory's other
 * commands refuse it ({@link directoryWorkspace}). An embedded run resolves it against its
 * caller's working directory, never the host's, and looks no higher. Returns the directory.
 */
async function actInDirectory(command: Command): Promise<string> {
  const given = String(command.getOptionValue(DIR_FLAG))
  const embedded = embedStore.getStore()
  const top = embedded ? (embedded.workingDirectory ?? '/') : undefined
  if (top !== undefined && !posix.isAbsolute(top)) {
    throw new SimApiError('The caller working directory must be absolute.', 0)
  }
  const dir = top === undefined ? given : posix.resolve(top, given)
  const named = await enclosingWorkspace(dir, top)
  setWorkingDirectoryWorkspace(command, named)
  if (named && !named.starter) {
    directoryWorkspace(
      dir,
      named.workspaceId,
      profileFrom(command),
      (_from, _named, setting) => `Drop ${setting}, or pass --dir naming a directory of it.`
    )
  }
  return dir
}

/**
 * Teaches the generated `workflows source resources` and `catalog` leaves the `--dir <dir>` every
 * other `workflows source` command takes: each reads the workspace the directory names, and
 * `catalog` also the block types placed in the workflow the directory holds. `catalog
 * --workflow` takes a workflow's exact name as well as its id, as `get` does. Commander offers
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
    const workflow: unknown = command.getOptionValue('workflow')
    if (typeof workflow === 'string') {
      // Keeps the source, so `--workflow-id` still warns that it was renamed.
      command.setOptionValueWithSource(
        'workflow',
        await resolveWorkflow(connectCatalog().client, workflow),
        command.getOptionValueSource('workflow')
      )
    } else {
      const held = await heldWorkflowId(dir)
      if (held !== null) command.setOptionValue('workflow', held)
    }
    await readCatalog(command.processedArgs)
  })
}
