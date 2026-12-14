/**
 * What a source directory is: one workflow's, a whole workspace's, or a workflow folder of a
 * workspace directory, and which workspace a command on it acts on.
 */

import { basename, dirname, resolve, sep } from 'node:path'
import { toRecord } from '@sim/utils/object'
import { SOURCE_BASE_FILE, SOURCE_ENTRY_FILE } from '@sim/workflow-code/limits'
import { KIND_DIRS } from '@sim/workspace-code'
import type { Command } from 'commander'
import { explicitWorkspaceSetting, type ResolvedProfile } from '../../../config/index'
import { embedStore } from '../../../embed-context'
import { SourceDirError } from '../local-errors'
import { readSourceJson, readSourceText } from './files'
import { SOURCE_STARTER_FILE } from './layout'

/**
 * Makes `command`'s `--dir` (given or defaulted) an absolute path before its action runs, so every
 * message names the directory it read wherever the CLI ran: a wrapper that changes directory
 * first made `.` name a folder its caller never meant. An embedded run keeps its host's path.
 */
export function absoluteDirOption(command: Command): Command {
  return command.hook('preAction', (_hooked, action) => {
    const dir: unknown = action.getOptionValue('dir')
    if (typeof dir === 'string' && !embedStore.getStore()) {
      action.setOptionValue('dir', resolve(dir))
    }
  })
}

/**
 * The workspace a source command acts on for a directory read from `readFrom`: that workspace,
 * whatever the profile's default, so a directory stays bound to where it came from. A
 * `--workspace` or `SIM_WORKSPACE` naming another one is refused rather than ignored, with `next`
 * saying what to run instead (given the workspace the directory was read from, the one named, and
 * the setting that named it). A directory that records no workspace takes the resolved one (`null`
 * when none is selected).
 */
export function directoryWorkspace(
  dir: string,
  readFrom: string | null,
  profile: Pick<ResolvedProfile, 'workspaceId' | 'sources'>,
  next: (readFrom: string, named: string, setting: string) => string
): string | null {
  const named = profile.workspaceId
  if (readFrom === null) return named
  const setting = explicitWorkspaceSetting(profile)
  if (setting === null || named === null || named === readFrom) return readFrom
  throw new SourceDirError(
    `${dir} was read from workspace ${readFrom}, but ${setting} names ${named}. ${next(readFrom, named, setting)}`,
    { code: 'SOURCE_OTHER_WORKSPACE' }
  )
}

/** Which source command family a directory belongs to: one workflow's, or a whole workspace's. */
export type SourceDirKind = 'workflow' | 'workspace'

/**
 * What `dir` holds, by its `.sim/base.json` (read leniently, as an apply reads it: a base the
 * parser refuses still names what it is): a workflow base names its `workflowId`, a workspace base
 * only its `workspaceId`. Without a base, a `workflow.ts` or a starter record at the root is a
 * workflow directory (a workspace directory keeps its workflows under `workflows/<key>/`). `null`
 * for a directory that holds neither, such as a new one.
 */
async function sourceDirKind(
  dir: string
): Promise<{ kind: SourceDirKind; readFrom: string | null } | null> {
  const base = toRecord(await readSourceJson(dir, SOURCE_BASE_FILE))
  if (typeof base.workflowId === 'string') return { kind: 'workflow', readFrom: base.workflowId }
  if (typeof base.workspaceId === 'string') {
    return { kind: 'workspace', readFrom: base.workspaceId }
  }
  const starter = await readStarterWorkspace(dir)
  if (starter !== null || (await readSourceText(dir, SOURCE_ENTRY_FILE)) !== null) {
    return { kind: 'workflow', readFrom: null }
  }
  return null
}

/** The subcommands both `sim workflows source` and `sim workspaces source` have. */
const SHARED_SOURCE_COMMANDS: ReadonlySet<string> = new Set([
  'get',
  'apply',
  'check',
  'status',
  'diff',
])

/**
 * Refuses `sim <kind>s source <command>` on a directory of the other kind, whatever `--force`
 * says: a get would replace its base, so staleness could no longer be detected and its unapplied
 * edits would sit in a directory neither command reads, and any other command reads a directory
 * of its own kind only. The refusal names the commands that do act on the directory.
 */
export async function assertSourceDirKind(
  dir: string,
  kind: SourceDirKind,
  command: string
): Promise<void> {
  const held = await sourceDirKind(dir)
  if (held === null || held.kind === kind) return
  const run = `sim ${kind}s source ${command}`
  const reason =
    command === 'get' ? `so \`${run}\` would replace its base` : `which \`${run}\` does not read`
  const anotherDirectory = command === 'get' ? `, or get the ${kind} into another directory` : ''
  const message =
    held.kind === 'workspace'
      ? `${dir} is a workspace source directory${held.readFrom ? ` (workspace ${held.readFrom})` : ''}, ${reason}. Run it on one of its workflow folders (--dir ${dir}/${KIND_DIRS.workflow}/<key>)${SHARED_SOURCE_COMMANDS.has(command) ? `, or run \`sim workspaces source ${command} --dir ${dir}\`` : ''}${anotherDirectory}.`
      : `${dir} is a workflow source directory${held.readFrom ? ` (workflow ${held.readFrom})` : ''}, ${reason}. Run \`sim workflows source ${command}${command === 'get' ? ' <workflow>' : ''} --dir ${dir}\`${anotherDirectory}.`
  throw new SourceDirError(message, { code: 'SOURCE_DIR_KIND_MISMATCH' })
}

/** The workspace {@link SOURCE_STARTER_FILE} names, or `null` when the directory holds no starter. */
export async function readStarterWorkspace(dir: string): Promise<string | null> {
  const workspaceId = toRecord(await readSourceJson(dir, SOURCE_STARTER_FILE)).workspaceId
  return typeof workspaceId === 'string' ? workspaceId : null
}

/** The workspace a source directory names, and the directory whose record names it. */
export interface NamedWorkspace {
  workspaceId: string
  /** `dir` itself, or the workspace directory it is a workflow folder of. */
  dir: string
  /** Whether a starter's record names it, which an explicit workspace overrides. */
  starter: boolean
}

/**
 * The workspace `dir` names: the one its `.sim/base.json` was read from, else that of the
 * workspace directory it is a workflow folder of, else the one its starter's types were written
 * for (`null` when none). The one definition of the workspace a directory names, for a source
 * command's `--dir` ({@link recordedWorkspace}) and the directory any command runs in
 * ({@link enclosingWorkspace}). Given `within`, nothing outside it is read.
 */
async function namedWorkspace(dir: string, within?: string): Promise<NamedWorkspace | null> {
  const base = toRecord(await readSourceJson(dir, SOURCE_BASE_FILE))
  if (typeof base.workspaceId === 'string') {
    return { workspaceId: base.workspaceId, dir, starter: false }
  }
  const folder = await workspaceFolderOf(dir, within)
  if (folder) return { workspaceId: folder.workspaceId, dir: folder.root, starter: false }
  const starter = await readStarterWorkspace(dir)
  return starter === null ? null : { workspaceId: starter, dir, starter: true }
}

/**
 * The workspace `dir` records it belongs to ({@link namedWorkspace}). A starter yields to a
 * `--workspace` or `SIM_WORKSPACE`, which chooses another; a base or workspace folder does not
 * ({@link directoryWorkspace} refuses either).
 */
export async function recordedWorkspace(
  dir: string,
  profile: Pick<ResolvedProfile, 'sources'>
): Promise<string | null> {
  const named = await namedWorkspace(dir)
  if (!named || (named.starter && explicitWorkspaceSetting(profile) !== null)) return null
  return named.workspaceId
}

/**
 * The workspace the nearest directory at or above `cwd` names ({@link namedWorkspace}), which a
 * command run in `cwd` acts on unless `--workspace` or `SIM_WORKSPACE` names one; `null` when none
 * up to the root names one. Given `top`, nothing outside it is read, and a `cwd` outside it is
 * read alone: an embedded run's every read is a round trip to its caller's machine, where nothing
 * above the caller's working directory is theirs.
 */
export async function enclosingWorkspace(
  cwd: string,
  top?: string
): Promise<NamedWorkspace | null> {
  const start = resolve(cwd)
  const bound = top === undefined ? undefined : resolve(top)
  const ceiling = bound === undefined || isWithin(start, bound) ? bound : start
  for (let dir = start; ; dir = dirname(dir)) {
    // One whose records cannot be read (a symbolic link, no permission) names none: a directory
    // above the one a command runs in, such as a linked `~/.sim`, must not stop the command.
    const named = await namedWorkspace(dir, ceiling).catch(() => null)
    if (named) return named
    if (dir === ceiling || dirname(dir) === dir) return null
  }
}

/** Whether `path` is `dir` or inside it (both absolute). */
function isWithin(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`)
}

/**
 * A `workflows/<key>` folder of a workspace directory: `root` holds a workspace `.sim/base.json`.
 * The workspace's `.sim/written.json` and base are the folder's records too, so a single-workflow
 * write keeps them instead of writing a record of its own the workspace commands never read.
 */
export interface WorkspaceFolder {
  root: string
  workspaceId: string
  /** The folder's key under `workflows/`. */
  key: string
}

/**
 * The workspace directory `dir` is a workflow folder of, or `null`. Given `within`, a workspace
 * directory outside it is never read and names none.
 */
export async function workspaceFolderOf(
  dir: string,
  within?: string
): Promise<WorkspaceFolder | null> {
  const folder = resolve(dir)
  if (basename(dirname(folder)) !== KIND_DIRS.workflow) return null
  const root = dirname(dirname(folder))
  if (within !== undefined && !isWithin(root, resolve(within))) return null
  const base = toRecord(await readSourceJson(root, SOURCE_BASE_FILE))
  if (typeof base.workspaceId !== 'string' || base.workflowId !== undefined) return null
  return { root, workspaceId: base.workspaceId, key: basename(folder) }
}
