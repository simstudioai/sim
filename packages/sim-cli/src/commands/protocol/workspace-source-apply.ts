import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { compareStrings } from '@sim/utils/string'
import { SOURCE_LOCK_FILE } from '@sim/workflow-code/limits'
import {
  APPLY_ORDER,
  isFileKind,
  KIND_DIRS,
  parseResourceAddress,
  parseWorkspaceBase,
  resourceAddress,
  type WorkspaceKind,
} from '@sim/workspace-code'
import { declaredKeys, isBlobPath, KIND_LAYOUTS } from '@sim/workspace-code/kinds/registry'
import { workflowFolder } from '@sim/workspace-code/kinds/workflow'
import { kindOfPath, WORKSPACE_BASE_FILE } from '@sim/workspace-code/layout'
import {
  type PromotionRecord,
  parsePromotionRecord,
  promotionRecord,
  promotionRecordPath,
  promotionSubmission,
} from '@sim/workspace-code/promote'
import { serverResourceChanges } from '@sim/workspace-code/status'
import type { Command } from 'commander'
import { publishSummary } from '#sim-cli/output/github-actions'
import { printError } from '#sim-cli/output/io'
import type { NextStep } from '#sim-cli/output/next-step'
import { setSoftExitCode } from '../../embed-context'
import { SOURCE_HELD_EXIT_CODE, SOURCE_PARTIAL_EXIT_CODE } from '../../exit-codes'
import type {
  ApplyWorkspaceSourceBody,
  ApplyWorkspaceSourceResponse,
  GetWorkflowDeploymentResponse,
  GetWorkspaceSourceResponse,
} from '../../generated/v2-api'
import { isRequestCancelled, SimApiError } from '../../http/client'
import { sanitize } from '../../output/render'
import { apiCommand, type OperationClient } from '../../runtime/called-operations'
import { liveDeploymentStatus } from '../../runtime/deployment-live'
import { collectRepeated } from '../../runtime/options'
import { simInvocation } from '../../runtime/run-next'
import { searchTasks } from '../search'
import { type DeployedUrl, deployedUrlsText, lockBlockNames, namedUrls } from './deployed-urls'
import { gitProvenance } from './git-provenance'
import { CliUsageError, SourceDirError } from './local-errors'
import { printProtocolResult } from './result'
import {
  absoluteDirOption,
  directoryWorkspace,
  isMissing,
  orphanedCodeFiles,
  readSourceJson,
  readSourceText,
  readWritten,
  recordedStats,
  updateSourceDir,
  type Written,
  withSourceDirLock,
  writtenFiles,
  writtenRecord,
} from './source-dir'
import { sourceExitCodesHelp } from './source-exit-codes'
import { printRewrites, rewrites, rewritesText } from './source-rewrites'
import { destructiveChanges } from './source-status'
import { cachedCatalog } from './source-tree'
import {
  createdText,
  errorBullets,
  findingsOutput,
  markdownCell,
  printRefusal,
  refusedExitCode,
  SUMMARY_ROWS,
  shellWord,
  summaryFileFlag,
  summaryFileOption,
  summaryMarker,
  verboseFlag,
  writeMode,
} from './source-ui'
import { runSourceWrite, type SourceWriteFlow } from './source-write'
import {
  removedWorkflowRecords,
  unrecordedFoldersWarning,
  workflowFolderRecords,
} from './stored-edges'
import { printSideEffects, readRunInput } from './workflow-run-follow'
import { lockTriggerId, type NamedTestRun, type RunRequest, runTests } from './workflow-test-runs'
import {
  appliedBlobDigests,
  assertBlobsFetched,
  baseBlobDigests,
  blobsToStage,
  stageBlobs,
} from './workspace-source-blobs'
import {
  assertRequestFits,
  assertWorkspaceDir,
  assertWorkspacePaths,
  kindFolders,
  ONLY_KINDS_HELP,
  parseKinds,
  readWorkspaceDir,
  toolOfCodeFile,
  type WorkspaceSubmission,
} from './workspace-source-dir'

type ApplyData = ApplyWorkspaceSourceResponse['data']
type Change = ApplyData['plan'][number]

interface ApplyOptions {
  dir: string
  verbose?: boolean
  dry?: boolean
  yes?: boolean
  allowDelete?: boolean
  deleteTargetOnly?: boolean
  only?: string
  to?: string
  summaryFile?: string
  /** Each `--run <key>[=<input>]`, as written. */
  run?: string[]
}

const SYMBOLS: Record<Change['action'], string> = {
  create: '+',
  update: '~',
  adopt: '=',
  delete: '-',
  noop: ' ',
}

/**
 * The exit status of an apply that stopped part-way: a server failure (`E_APPLY_FAILED`) is 8,
 * since applying again continues; a write refused part-way exits as a commit refused for the
 * same finding would (a resource changed or deleted since the plan 5, locked 6, too large 7,
 * else 1), since applying again would only refuse again.
 */
function failedExitCode(failed: NonNullable<ApplyData['failed']>): number {
  return failed.code === 'E_APPLY_FAILED'
    ? SOURCE_PARTIAL_EXIT_CODE
    : refusedExitCode([{ code: failed.code, severity: 'error' }])
}

/**
 * The exit status of a dry run with errors, as the apply would exit: one that holds changes back
 * and refuses nothing else writes the rest, so it exits `SOURCE_HELD_EXIT_CODE` as that apply
 * does, unless every change it would write is held (1, nothing written).
 */
function previewExitCode(data: ApplyData): number {
  if (data.refuses === true) return refusedExitCode(data.diagnostics)
  const writesSome = data.plan.some((change) => change.action !== 'noop' && !change.held)
  return writesSome ? SOURCE_HELD_EXIT_CODE : 1
}

/** What an apply that wrote did, for the plan reprinted after it stopped part-way. */
type PlanOutcome = Pick<ApplyData, 'applied' | 'failed'>

const sameChange = (a: Pick<Change, 'kind' | 'key'>, b: Pick<Change, 'kind' | 'key'>) =>
  a.kind === b.kind && a.key === b.key

/** Whether `change`, which the plan writes, was written: not held back, and in `applied`. */
function wasWritten(change: Change, outcome: PlanOutcome): boolean {
  return outcome.applied.some((written) => sameChange(written, change))
}

/** The changes a stopped apply planned to write and did not, as `kind:key`. */
function notWritten(data: ApplyData): string[] {
  return data.plan
    .filter((change) => change.action !== 'noop' && !change.held && !wasWritten(change, data))
    .map((change) => `${change.kind}:${change.key}`)
}

/** How an apply left one planned change: held back, written, the one that failed, or not attempted. */
function changeOutcome(
  change: Change,
  outcome: PlanOutcome
): 'held back' | 'written' | 'failed, not written' | 'not written' {
  if (change.held) return 'held back'
  if (wasWritten(change, outcome)) return 'written'
  return outcome.failed && sameChange(outcome.failed, change)
    ? 'failed, not written'
    : 'not written'
}

/** {@link changeOutcome} as a plan line's suffix; a held change says so on its own. */
function outcomeText(change: Change, outcome: PlanOutcome): string {
  return change.held ? '' : ` — ${changeOutcome(change, outcome)}`
}

/**
 * The plan as a person reads it: per kind, the counts, then each change with what it touches. A
 * resource the apply leaves alone that the server changed, deleted or moved since the directory
 * was read (`diagnostics` say which) counts as that, never as unchanged, and is listed with `!`.
 * With `outcome` (an apply that stopped part-way), each change says whether it was written.
 */
function printPlan(
  plan: Change[],
  diagnostics: ApplyData['diagnostics'],
  outcome?: PlanOutcome
): void {
  const drifted = new Map<string, string>(
    serverResourceChanges(diagnostics)
      .filter((change) => change.server !== 'added')
      .map((change) => [`${change.kind}:${change.key}`, change.server])
  )
  const driftOf = (change: Change) =>
    change.action === 'noop' ? drifted.get(`${change.kind}:${change.key}`) : undefined
  const addressesOf = (code: string) =>
    new Set(
      diagnostics
        .filter((finding) => finding.code === code)
        .map((finding) => `${finding.kind}:${finding.key}`)
    )
  const stale = addressesOf('E_APPLY_STALE')
  const deleteRefused = addressesOf('E_APPLY_DELETE_NOT_ALLOWED')
  const refusedDelete = (change: Change) =>
    change.action === 'noop' && deleteRefused.has(`${change.kind}:${change.key}`)
  for (const kind of APPLY_ORDER) {
    const changes = plan.filter((change) => change.kind === kind)
    if (changes.length === 0) continue
    const counts = new Map<string, number>()
    for (const change of changes) {
      const drift = driftOf(change)
      const label = drift
        ? `${drift} on the server`
        : refusedDelete(change)
          ? 'delete refused'
          : change.action === 'noop'
            ? 'unchanged'
            : change.action
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
    printError(
      `${KIND_DIRS[kind]}: ${[...counts].map(([label, count]) => `${count} ${label}`).join(', ')}`
    )
    for (const change of changes) {
      const drift = driftOf(change)
      if (drift) {
        const fate = stale.has(`${change.kind}:${change.key}`)
          ? 'your edit is refused as stale'
          : 'kept as the server has it'
        printError(`  ! ${change.key} (${drift} on the server; ${fate})`)
        continue
      }
      if (refusedDelete(change)) {
        printError(`  - ${change.key} — refused, needs --allow-delete`)
        continue
      }
      if (change.action === 'noop') continue
      const fields =
        change.fields && change.fields.length > 0 ? ` (${change.fields.join(', ')})` : ''
      const lost = Object.entries(change.destructive?.counts ?? {})
      const loses =
        lost.length > 0
          ? ` — deletes ${lost.map(([what, count]) => `${count} ${what}`).join(', ')}`
          : ''
      const held = change.held ? ' — held back (see its error)' : ''
      const status = outcome ? outcomeText(change, outcome) : ''
      printError(`  ${SYMBOLS[change.action]} ${change.key}${fields}${loses}${held}${status}`)
    }
  }
  const destructive = destructiveChanges(plan)
  if (destructive > 0) {
    printError(
      `${destructive} change(s) delete data that applying an older directory (a reverted commit) does not bring back: a deleted resource stays deleted, and its rows, documents, run history and webhook URLs are gone.`
    )
  }
}

/**
 * The binary paths an apply refusal names as not staged, when those are its only errors: the CLI
 * stages them and applies once more. `null` for any other refusal.
 */
function missingBlobPaths(error: unknown): string[] | null {
  if (!(error instanceof SimApiError) || !isRecordLike(error.details)) return null
  const { diagnostics } = error.details
  if (!Array.isArray(diagnostics)) return null
  const errors = diagnostics.filter(
    (finding): finding is { code: string; file?: string } =>
      isRecordLike(finding) && finding.severity === 'error' && typeof finding.code === 'string'
  )
  if (errors.length === 0 || errors.some((finding) => finding.code !== 'E_BLOB_MISSING')) {
    return null
  }
  return errors.flatMap((finding) => (typeof finding.file === 'string' ? [finding.file] : []))
}

/** A workflow folder's lock, as an apply answer names it. */
const WORKFLOW_LOCK_PATH = new RegExp(
  `^${KIND_DIRS.workflow}/([^/]+)/${SOURCE_LOCK_FILE.replaceAll('.', '\\.')}$`
)

/**
 * The function files of each workflow the apply wrote that its new lock no longer names, as a
 * single-workflow apply prunes them: named by the lock the folder held (so the CLI wrote them)
 * and not written now. A file the person added and no lock named is kept, and so is every file of
 * a folder whose new lock does not read as one: without it nothing tells a dropped file from a
 * kept one.
 */
async function orphanedWorkflowFiles(
  dir: string,
  files: Record<string, string>,
  recorded: Written['digests']
) {
  const filesByFolder = new Map<string, string[]>()
  for (const path of Object.keys(files)) {
    if (!path.startsWith(`${KIND_DIRS.workflow}/`)) continue
    const folder = path.split('/', 2).join('/')
    const inFolder = filesByFolder.get(folder)
    const file = path.slice(folder.length + 1)
    if (inFolder) inFolder.push(file)
    else filesByFolder.set(folder, [file])
  }
  const orphaned: string[] = []
  for (const [path, text] of Object.entries(files)) {
    const match = WORKFLOW_LOCK_PATH.exec(path)
    if (!match) continue
    const folder = `${KIND_DIRS.workflow}/${match[1]}`
    const written = filesByFolder.get(folder) ?? []
    let next: unknown = null
    try {
      next = JSON.parse(text)
    } catch {}
    if (!isRecordLike(next) || !isRecordLike(next.blocks)) continue
    const previous = await readSourceJson(dir, path)
    const inFolder = Object.fromEntries(
      Object.entries(recorded).flatMap(([recordedPath, sha]) =>
        recordedPath.startsWith(`${folder}/`) ? [[recordedPath.slice(folder.length + 1), sha]] : []
      )
    )
    orphaned.push(
      ...orphanedCodeFiles(previous, next, written, inFolder).map((file) => `${folder}/${file}`)
    )
  }
  return orphaned
}

/** Whether `path` under `dir` is gone from disk. */
async function goneFromDisk(dir: string, path: string): Promise<boolean> {
  try {
    await lstat(join(dir, path))
    return false
  } catch (error) {
    return isMissing(error)
  }
}

/**
 * The recorded paths whose resource an apply deleted: of a submitted kind, gone from disk, and no
 * longer in the base the apply returned (a blob the base no longer lists; a text file whose
 * resource it no longer records, or for a root-file kind no resource of that kind). A delete the
 * apply held or that failed leaves the resource in the base, so its record stays and a later
 * apply can still send it.
 */
async function deletedRecordedPaths(
  dir: string,
  recorded: Written['digests'],
  kinds: readonly WorkspaceKind[],
  returned: unknown
): Promise<string[]> {
  const base = parseWorkspaceBase(returned).base
  if (!base) return []
  const addresses = new Set(Object.keys(base.resources))
  const kindsHeld = new Set(
    [...addresses].flatMap((address) => parseResourceAddress(address)?.kind ?? [])
  )
  const blobs = baseBlobDigests(returned, kinds)
  const candidates = Object.keys(recorded).filter((path) => {
    const kind = kindOfPath(path)
    if (kind === null || !kinds.includes(kind)) return false
    if (isBlobPath(path)) return !blobs.has(path)
    if (isFileKind(kind)) return !kindsHeld.has(kind)
    const [key] = KIND_LAYOUTS[kind].group([path]).groups.keys()
    return key !== undefined && !addresses.has(`${kind}:${key}`)
  })
  const gone = await Promise.all(candidates.map((path) => goneFromDisk(dir, path)))
  return candidates.filter((_, index) => gone[index])
}

/**
 * The text files the directory sent for a resource the apply reprinted that the reprint no longer
 * holds, such as a tool whose code the server keeps as `stored()` (a credential in it), reprinted
 * without `tools/<key>.js` ({@link saveApplied} keeps that one on disk). Workflow folders keep
 * files no lock named, so their function files are pruned by lock instead
 * ({@link orphanedWorkflowFiles}); blobs are never reprinted.
 */
function droppedResourceFiles(
  sent: Readonly<Record<string, string>>,
  reprinted: Readonly<Record<string, string>>
): string[] {
  const byResource = (paths: readonly string[]) => {
    const resources = new Map<string, string[]>()
    for (const path of paths) {
      const kind = kindOfPath(path)
      if (kind === null || kind === 'workflow' || isBlobPath(path)) continue
      for (const [key, files] of KIND_LAYOUTS[kind].group([path]).groups) {
        const address = `${kind}:${key}`
        resources.set(address, [...(resources.get(address) ?? []), ...files])
      }
    }
    return resources
  }
  const sentByResource = byResource(Object.keys(sent))
  return [...byResource(Object.keys(reprinted)).keys()].flatMap((address) =>
    (sentByResource.get(address) ?? []).filter((path) => !Object.hasOwn(reprinted, path))
  )
}

/**
 * Saves what an apply stored back into the directory: the reprinted files, the next base, and
 * their digests in `.sim/written.json` (`written` is what it held), beside the digests of the
 * blobs the server now holds. The function files a written workflow no longer uses, and the files
 * a reprinted resource no longer has, are removed from disk and the record; the record also drops
 * the files of resources the apply deleted ({@link deletedRecordedPaths}). A tool's code file the
 * reprint no longer names is the person's only copy of that code, so like a workflow's function
 * file it stays on disk, leaves the record, and is named in a warning; no apply sends it again.
 * `records` are the stored-edges records of the workflows it reprinted.
 */
async function saveApplied(
  dir: string,
  data: ApplyData,
  submission: WorkspaceSubmission,
  written: Written,
  records: ReadonlyArray<readonly [string, string]>
): Promise<void> {
  assertWorkspacePaths(Object.keys(data.files))
  const toolCode: Array<{ path: string; declaration: string }> = []
  const orphaned = await orphanedWorkflowFiles(dir, data.files, written.digests)
  for (const path of droppedResourceFiles(submission.files, data.files)) {
    const tool = toolOfCodeFile(path)
    if (tool) toolCode.push({ path, declaration: tool.declaration })
    else orphaned.push(path)
  }
  const kept = { ...written.digests, ...appliedBlobDigests(submission, data.base) }
  const deleted = await deletedRecordedPaths(dir, written.digests, submission.kinds, data.base)
  for (const path of [...orphaned, ...deleted, ...toolCode.map(({ path }) => path)]) {
    delete kept[path]
  }
  const record = writtenRecord(
    data.files,
    kept,
    new Map([...recordedStats(written), ...submission.hashed])
  )
  await updateSourceDir(dir, {
    write: [
      ...Object.entries(data.files),
      [WORKSPACE_BASE_FILE, `${JSON.stringify(data.base, null, 2)}\n`],
      ...writtenFiles(record),
      ...records,
    ],
    remove: [...orphaned, ...removedWorkflowRecords(deleted)],
  })
  for (const { path, declaration } of toolCode) {
    printError(
      `warning: ${path} is no longer named by ${declaration} (its code is now kept as stored() or printed inline), so it was left on disk as written and no apply sends it: delete it, or name it again with codeFile(). Never commit one that holds a credential.`
    )
  }
}

/** The workflow a directory's base belongs to (a workflow source directory), or `null`. */
function baseWorkflowOf(base: unknown): string | null {
  return isRecordLike(base) && typeof base.workflowId === 'string' ? base.workflowId : null
}

/** The workspace a directory's base was read from, or `null` when it has none. */
function baseWorkspaceOf(base: unknown): string | null {
  return isRecordLike(base) && typeof base.workspaceId === 'string' ? base.workspaceId : null
}

/** A promotion's submission, with what it needs to record the target once applied. */
interface Promotion {
  submission: WorkspaceSubmission
  /** The directory's own text files, before the target's records replaced its workflows'. */
  files: Record<string, string>
  /** The record the last promotion to this target left, if any. */
  record: PromotionRecord | undefined
  /** The target workspace. */
  target: string
  /** What the target deleted since the last promotion that the directory declares (addresses). */
  deletedInTarget: string[]
  /** What only the target holds: undeclared, and no promotion from the directory left it there. */
  targetOnly: string[]
}

/**
 * The submission that promotes `submission` (read for the target, so every workflow folder is
 * whole) to `target`: the target's get supplies its base and each workflow's lock and base, so
 * its resources are bound by key and updated in place, and the target's promotion record (what
 * the last promotion from this directory left there) is the base each resource it holds compares
 * with. Refuses a target the directory was read from, which a plain apply serves.
 */
async function promoted(
  client: OperationClient<'getWorkspaceSource'>,
  dir: string,
  submission: WorkspaceSubmission,
  target: string,
  deleteTargetOnly: boolean
): Promise<Promotion> {
  if (baseWorkspaceOf(submission.base) === target) {
    throw new SourceDirError(`${dir} was read from workspace ${target}; apply it without --to.`, {
      code: 'SOURCE_PROMOTE_SAME_WORKSPACE',
    })
  }
  const recordPath = promotionRecordPath(target)
  const record = recordPath
    ? parsePromotionRecord(await readSourceJson(dir, recordPath), target)
    : undefined
  const { data } = await client.request<GetWorkspaceSourceResponse>('getWorkspaceSource', {
    params: { workspaceId: target },
    query: { kinds: submission.kinds.join(',') },
  })
  const targetBase = parseWorkspaceBase(data.base).base
  if (!targetBase) {
    throw new SourceDirError(`Workspace ${target} answered with a base this CLI cannot read.`)
  }
  const composed = promotionSubmission({
    files: submission.files,
    blobPaths: submission.blobs.map((blob) => blob.path),
    kinds: submission.kinds,
    target: { files: data.files, base: targetBase },
    record,
    deleteTargetOnly,
  })
  return {
    submission: { ...submission, files: composed.files, base: composed.base },
    files: submission.files,
    record,
    target,
    deletedInTarget: composed.deletedInTarget,
    targetOnly: composed.targetOnly,
  }
}

/**
 * Saves what a promotion applied to `target` as its promotion record in the directory, the base
 * the next promotion there compares with. Nothing else in the directory changes.
 */
async function savePromotion(
  dir: string,
  target: string,
  promotion: Promotion,
  data: ApplyData
): Promise<void> {
  const path = promotionRecordPath(target)
  const base = parseWorkspaceBase(data.base).base
  if (!path || !base) return
  const record = promotionRecord({
    workspaceId: target,
    previous: promotion.record,
    kinds: promotion.submission.kinds,
    files: promotion.files,
    submission: {
      files: promotion.submission.files,
      base: parseWorkspaceBase(promotion.submission.base).base ?? base,
      targetOnly: promotion.targetOnly,
    },
    applied: { base, files: data.files, plan: data.plan },
  })
  await updateSourceDir(dir, { write: [[path, `${JSON.stringify(record, null, 2)}\n`]] })
}

type Finding = ApplyData['diagnostics'][number]

/** `tables/leads`, or `secrets.ts KEY` for a root file's entry: how a promotion finding names one. */
function resourceWhere(kind: WorkspaceKind, key: string): string {
  return isFileKind(kind) ? `${KIND_DIRS[kind]} ${key}` : `${KIND_DIRS[kind]}/${key}`
}

/**
 * The hint a promotion to `target` gives a refusal the server words for an apply to the
 * directory's own workspace ("get it into a fresh directory"), which a promotion cannot follow.
 */
function promotionHint(code: string, target: string, targetOnly: boolean): string | undefined {
  const record = promotionRecordPath(target) ?? '.sim/targets/<workspaceId>.json'
  if (code === 'E_APPLY_STALE') {
    return `Workspace ${target} changed this resource since the last promotion from this directory. Carry that change into the directory (\`sim workspaces source get --workspace ${target} --dir <fresh dir>\` prints it), or undo it in ${target}, then promote again. Don't delete ${record} to get past this: the next promotion would then overwrite every change made in ${target} since, rows its workflows wrote included.`
  }
  if (code === 'W_SERVER_CHANGED') {
    return `Workspace ${target} changed this resource since the last promotion from this directory, and this promotion keeps that change. To carry it into the directory, \`sim workspaces source get --workspace ${target} --dir <fresh dir>\` prints it.`
  }
  if (code === 'E_APPLY_DELETE_NOT_ALLOWED') {
    return `This directory no longer declares it. Pass --allow-delete to delete it in ${target} too: that deletes only what this directory dropped, and resources only ${target} holds are kept. Or restore it to keep it.`
  }
  if (code === 'W_UNDECLARED' && targetOnly) {
    return `Only workspace ${target} holds it: this directory does not declare it and no promotion from it left it there, so the promotion keeps it, with or without --allow-delete. To delete it there, add --delete-target-only beside --allow-delete; to manage it from this directory, declare it here.`
  }
  if (code === 'E_APPLY_NO_BASE') {
    return `Workspace ${target} holds this resource, but no promotion from this directory recorded it. Rename the declaration, or rename or delete the resource in ${target}, then promote again.`
  }
  return undefined
}

/** `finding` with the hint `promotion` gives its code, when it gives one. */
function withPromotionHint<F extends { hint?: string; kind?: unknown; key?: unknown }>(
  finding: F,
  code: string,
  promotion: Promotion
): F {
  const targetOnly = promotion.targetOnly.includes(`${finding.kind}:${finding.key}`)
  const hint = promotionHint(code, promotion.target, targetOnly)
  return hint === undefined ? finding : { ...finding, hint }
}

/**
 * The server's findings as a promotion reports them: refusals carry the promotion's hint, and the
 * server's `W_SERVER_DELETED` for a resource the promotion warns about itself
 * (`W_PROMOTE_TARGET_DELETED`) is left out.
 */
function promotionDiagnostics(diagnostics: readonly Finding[], promotion: Promotion): Finding[] {
  const warned = new Set(promotion.deletedInTarget)
  return diagnostics.flatMap((finding) =>
    finding.code === 'W_SERVER_DELETED' && warned.has(`${finding.kind}:${finding.key}`)
      ? []
      : [withPromotionHint(finding, finding.code, promotion)]
  )
}

/**
 * The warnings only a promotion knows to give: each declared resource the target deleted since the
 * last promotion (kept deleted), and each resource only the target holds that
 * `--delete-target-only` deletes there (of an apply that stopped part-way, each it deleted). One
 * it keeps is the server's `W_UNDECLARED`, with the promotion's hint.
 */
function promotionWarnings(
  promotion: Promotion,
  outcome: Pick<ApplyData, 'plan' | 'applied' | 'failed'>
): Finding[] {
  const { target } = promotion
  const deleted = promotion.deletedInTarget.flatMap((address): Finding[] => {
    const parsed = parseResourceAddress(address)
    if (!parsed) return []
    return [
      {
        code: 'W_PROMOTE_TARGET_DELETED',
        severity: 'warning',
        message: `${resourceWhere(parsed.kind, parsed.key)} was deleted in workspace ${target} since the last promotion; this promotion keeps it deleted there.`,
        hint: `To create it in ${target} again, remove its entry from ${promotionRecordPath(target) ?? 'the promotion record'}, then promote again.`,
        kind: parsed.kind,
        key: parsed.key,
      },
    ]
  })
  const onlyInTarget = new Set(promotion.targetOnly)
  const targetOnly = outcome.plan
    .filter(
      (change) =>
        change.action === 'delete' &&
        onlyInTarget.has(`${change.kind}:${change.key}`) &&
        (!outcome.failed || wasWritten(change, outcome))
    )
    .map(
      (change): Finding => ({
        code: 'W_PROMOTE_DELETES_TARGET_ONLY',
        severity: 'warning',
        message: `${resourceWhere(change.kind, change.key)} is only in workspace ${target}, not in this directory, so --delete-target-only deletes it there.`,
        hint: 'Promote without --delete-target-only to keep it, or declare it in this directory.',
        kind: change.kind,
        key: change.key,
      })
    )
  return [...deleted, ...targetOnly]
}

/**
 * `refusal` with its findings as a promotion reports them (see {@link promotionDiagnostics}): a
 * new error, the caller's left as it was.
 */
function rehinted(refusal: unknown, promotion: Promotion): unknown {
  if (!(refusal instanceof SimApiError) || !isRecordLike(refusal.details)) return refusal
  const { diagnostics } = refusal.details
  if (!Array.isArray(diagnostics)) return refusal
  const details = {
    ...refusal.details,
    diagnostics: diagnostics.map((finding) =>
      isRecordLike(finding) && typeof finding.code === 'string'
        ? withPromotionHint(finding, finding.code, promotion)
        : finding
    ),
  }
  const copy = new SimApiError(
    refusal.message,
    refusal.status,
    refusal.code,
    details,
    refusal.exitCode,
    refusal.requestId
  )
  copy.retryAfterMs = refusal.retryAfterMs
  return copy
}

/**
 * `sim workspaces source apply --dir <dir>`: applies a directory `workspaces source get` wrote.
 * On a terminal it shows the plan and asks; anywhere else it needs `--yes`. Binary files are
 * staged first, by hash (only those the server does not hold staged for this caller, so an
 * interrupted upload resumes), then one apply names them: the server plans once and writes
 * nothing when a blob it needs is missing.
 */
export function attachWorkspaceSourceApply(source: Command): void {
  const [command, connect] = apiCommand(source, 'apply', [
    'applyWorkspaceSource',
    'findMissingWorkspaceSourceBlobs',
    'stageWorkspaceSourceBlobs',
    'getWorkspaceSource',
    'getSourceCatalog',
    'getWorkflowDeployment',
    'executeWorkflow',
  ])
  absoluteDirOption(command)
  verboseFlag(command)
  summaryFileOption(command)
  searchTasks(command, [
    'promote dev to prod',
    'copy every workflow from a dev workspace into a prod workspace (--to)',
    'save bulk edits to every workflow',
  ])
  command
    .option('--dir <dir>', 'Workspace source directory written by `workspaces source get`', '.')
    .option('--dry', 'Plan and check without writing anything')
    .option('-y, --yes', 'Apply without asking for confirmation')
    .option(
      '--allow-delete',
      "Delete resources, columns and data the directory no longer declares (with --to, only what it deleted since the last promotion: the target's own resources are kept)"
    )
    .option(
      '--delete-target-only',
      "With --to and --allow-delete, also delete the target's resources this directory never declared and no promotion from it left there (prod-only tables and their rows, skills made in prod). Without it a promotion keeps them, naming each with a warning"
    )
    .option('--only <kinds>', `Apply only these kinds (${ONLY_KINDS_HELP})`)
    .option(
      '--to <workspaceId>',
      "Promote the directory to another workspace (dev to prod): its resources bind by key to that workspace's own and are updated in place. Only .sim/targets/<workspaceId>.json changes, the record the next promotion compares with: a resource changed there since is kept, or refused as stale (exit 5) when the directory changed it too"
    )
    .option(
      '--run <key[.trigger]=input>',
      "After the apply, dry-run workflows/<key>/'s saved draft with this input (JSON or @file, as `sim workflows run --dry --input` takes it; `--run <key>` alone: no input). In a workflow with several triggers, name the one the run enters through after a period (its const, block key or id): `--run 'orders.shopWebhook={…}'`. Repeat it to test more workflows, or more triggers of one. deployments/ is applied only after every run completed, and only when every draft it publishes was test-run; a run that does not complete exits 1 and leaves the applied drafts in place. Sandboxed code (Python, shell, imports) really runs in it, network requests included, and is listed in runs[].sideEffects.unchecked",
      collectRepeated
    )
    .allowExcessArguments(false)
    .description('Apply a workspace source directory')
    .addHelpText('after', sourceExitCodesHelp('workspaces source apply'))
    .action(async (options: ApplyOptions, invoked: Command) => {
      const sim = simInvocation(invoked)
      assertTargetOnlyDeletable(options)
      const mode = writeMode(options)
      const only = parseKinds(options.only)
      const parsedRuns = parseRuns(options.run)
      assertRunnable(options, parsedRuns, only)
      await assertRunKeys(options.dir, parsedRuns)
      const runs = await readRunInputs(parsedRuns)
      const { client, profile } = connect()
      const readFrom = baseWorkspaceOf(await readSourceJson(options.dir, WORKSPACE_BASE_FILE))
      const workspaceId =
        options.to ??
        client.requireWorkspace(
          directoryWorkspace(
            options.dir,
            readFrom,
            profile,
            (from, named, setting) =>
              `Run it without ${setting} to apply it to ${from}, or promote it with --to ${named}: its resources bind by key to that workspace's own, and the directory stays bound to ${from}.`
          ) ?? undefined
        )
      const provenance = await gitProvenance(options.dir)
      /** The apply request of `submission` (as `kinds` limit it). */
      const applyBody = (
        submission: WorkspaceSubmission,
        kinds: readonly WorkspaceKind[] | undefined
      ): ApplyWorkspaceSourceBody => ({
        files: submission.files,
        kinds: submission.kinds,
        blobs: submission.blobs,
        ...(submission.base ? { base: submission.base } : {}),
        options: {
          ...(options.allowDelete ? { allowDelete: true } : {}),
          ...(kinds ? { only: [...kinds] } : {}),
        },
        provenance: { client: 'cli', ...provenance },
      })
      const post = async (
        submission: WorkspaceSubmission,
        dry: boolean,
        kinds: readonly WorkspaceKind[] | undefined
      ) => {
        const body = applyBody(submission, kinds)
        assertRequestFits(body)
        const response = await client.request<ApplyWorkspaceSourceResponse>(
          'applyWorkspaceSource',
          {
            params: { workspaceId },
            ...(dry ? { query: { dry: true } } : {}),
            body,
            retryRateLimited: true,
          }
        )
        return response.data
      }
      /** Uploads what the server lacks of `paths`; nothing is applied if this fails. */
      const stage = async (submission: WorkspaceSubmission, paths: ReadonlySet<string>) => {
        let staged: { count: number; bytes: number }
        try {
          staged = await stageBlobs(client, workspaceId, options.dir, submission.blobs, paths)
        } catch (error) {
          return printRefusal(error, profile.output, { verbose: options.verbose === true })
        }
        if (staged.count > 0) {
          printError(`Uploaded ${staged.count} binary file(s), ${staged.bytes} bytes.`)
        }
      }
      /**
       * Sends the directory (as `kinds` limit it). A commit the server refuses only for blobs that
       * are not staged (the CLI's guess from the base missed one) stages those and is sent once more.
       */
      let promotion: Promotion | null = null
      const send = async (
        submission: WorkspaceSubmission,
        dry: boolean,
        kinds: readonly WorkspaceKind[] | undefined = only
      ): Promise<ApplyData> => {
        let refusal: unknown
        try {
          return await post(submission, dry, kinds)
        } catch (error) {
          refusal = error
        }
        const missing = dry ? null : missingBlobPaths(refusal)
        if (missing && missing.length > 0) {
          await stage(submission, new Set(missing))
          try {
            return await post(submission, dry, kinds)
          } catch (error) {
            refusal = error
          }
        }
        return printRefusal(promotion ? rehinted(refusal, promotion) : refusal, profile.output, {
          ...(dry ? {} : { ifAnswerLost: answerLostHint(options.dir, sim) }),
          verbose: options.verbose === true,
        })
      }

      await withSourceDirLock(
        options.dir,
        async () => {
          const written = await readWritten(options.dir)
          const read = await readWorkspaceDir(options.dir, only, workspaceId, written)
          // The read already walked the kind folders: only a read that found none, or a workflow
          // directory's base, needs the full check (which refuses with the reason).
          if (read.kinds.length === 0 || baseWorkflowOf(read.base) !== null) {
            await assertWorkspaceDir(options.dir, 'apply')
          }
          assertBlobsFetched(options.dir, read, written.digests)
          promotion = options.to
            ? await promoted(
                client,
                options.dir,
                read,
                options.to,
                options.deleteTargetOnly === true
              )
            : null
          const submission = promotion?.submission ?? read
          // With --run, a managed deployments/ (its deploys, and the undeploys of files removed
          // from it) waits for the test runs: the first write leaves it out, and a second applies
          // it once every run completed (the drafts the runs tested, vouched for by the workflow
          // folders' bases the first write saved). The first write is previewed whole, --yes too,
          // so what deployments/ refuses (a folder rename its file still names) writes nothing.
          const gated = runs.length > 0 && submission.kinds.includes('deployment')
          const deferred = new Set(
            gated ? (declaredKeys('deployment', submission.files) ?? []) : []
          )
          const firstWrite = gated ? withoutDeployments(submission) : submission
          /**
           * The first write declares no deployment file, so the server warns that each deferred
           * deployment's workflow changed with none to deploy it (`warnDeployedDraftChanges`): the
           * second write decides those.
           */
          const withoutDeferredWarnings = (data: ApplyData): ApplyData => ({
            ...data,
            diagnostics: data.diagnostics.filter(
              (finding) =>
                finding.code !== 'W_DEPLOYED_DRAFT_CHANGED' || !deferred.has(finding.key ?? '')
            ),
          })
          /** `data` as this apply reports it: a promotion's own wording and warnings added. */
          const reported = (data: ApplyData): ApplyData =>
            promotion
              ? {
                  ...data,
                  diagnostics: [
                    ...promotionWarnings(promotion, data),
                    ...promotionDiagnostics(data.diagnostics, promotion),
                  ],
                }
              : data
          // The apply repeats findings the preview already showed: each is printed once.
          const findings = findingsOutput(profile.output, options.verbose, options.dir)
          const notSent = notSentFindings(submission.ignored)
          findings.print(notSent)
          /** The lines each saved write's reprint changed in the files it sent (`rewrites`). */
          let rewrote: Record<string, string[]> | undefined
          /** Prints `data` as the result, with the findings about files the CLI did not send. */
          const report = (
            data: ApplyData,
            next?: NextStep,
            { workflows, urls }: WrittenWorkflows = { workflows: [], urls: [] },
            tested: readonly WorkflowTestRun[] = []
          ) => {
            const diagnostics = [...notSent, ...data.diagnostics]
            publishSummary(
              () => planMarkdown({ ...data, diagnostics }, options.to ?? workspaceId),
              { file: options.summaryFile, marker: summaryMarker(options.dir) }
            )
            // Before the result, so its errors, warnings and next stay the last lines printed.
            if (!findings.machine) {
              for (const run of tested) {
                if (run.sideEffects) printSideEffects(run.sideEffects, undefined, run.workflowId)
              }
            }
            const result = {
              ...summarize({ ...data, diagnostics }),
              // The changes the printed plan lists, for a machine result, which prints no plan:
              // an unchanged resource only counts, and its drift is a finding.
              ...(findings.machine
                ? { plan: data.plan.filter((change) => change.action !== 'noop') }
                : {}),
              ...(workflows.length > 0 ? { workflows } : {}),
              ...(urls.length > 0 ? { urls } : {}),
              ...(tested.length > 0 ? { runs: tested } : {}),
              ...(rewrote ? { rewrote } : {}),
              ...(next ? { next } : {}),
            }
            if (rewrote && !findings.machine) printRewrites(rewrote)
            printProtocolResult(
              profile.output,
              { ...result, ...findings.result(diagnostics) },
              {
                created: createdText(result.created),
                ...(workflows.length > 0 ? { workflows: writtenWorkflowsText(workflows) } : {}),
                ...(urls.length > 0 ? { urls: workflowUrlsText(urls) } : {}),
                ...(tested.length > 0 ? { runs: testRunsText(tested) } : {}),
                ...(rewrote ? { rewrote: rewritesText(rewrote) } : {}),
              }
            )
          }
          /**
           * The write of `commit` after a preview of the whole submission, saved into the
           * directory against `held`, its `.sim/written.json`. A commit of part of the submission
           * is sent as only its own kinds.
           */
          const writeFlow = (
            commit: WorkspaceSubmission,
            held: Written
          ): SourceWriteFlow<ApplyData> => {
            const commitKinds = commit === submission ? only : commit.kinds
            return {
              mode,
              previewWrite: gated && commit === firstWrite,
              preview: async () => reported(await send(submission, true)),
              show: (preview) => {
                // A machine result carries the plan, so `2>&1` stays one document; a person asked
                // to confirm still reads it.
                if (!findings.machine || mode === 'ask')
                  printPlan(preview.plan, preview.diagnostics)
                findings.print(preview.diagnostics)
              },
              refuses: (preview) => preview.refuses === true,
              previewExitCode,
              // Without a preview, stage the blobs the base does not hold as they are; a request too
              // large to send stages nothing.
              beforeCommit: (preview) => {
                assertRequestFits(applyBody(commit, commitKinds))
                return stage(commit, preview ? new Set(preview.needBlobs) : blobsToStage(commit))
              },
              commit: async () => {
                const sent = reported(await send(commit, false, commitKinds))
                if (commit !== firstWrite) {
                  // The deployments write: the first write already printed its workflows' findings,
                  // which mergedApply drops from the result too.
                  findings.print(sent.diagnostics.filter((finding) => finding.kind !== 'workflow'))
                  return sent
                }
                const answer = gated ? withoutDeferredWarnings(sent) : sent
                findings.print(answer.diagnostics)
                return answer
              },
              save: async (answer) => {
                // A promotion leaves the directory bound to the workspace it was read from, and
                // records what it left in the target for the next promotion to compare with.
                if (promotion) {
                  await savePromotion(options.dir, promotion.target, promotion, answer)
                  return
                }
                const workspaceCatalog = cachedCatalog(workspaceId)
                const { records, unrecorded } = workspaceCatalog
                  ? await workflowFolderRecords(client, workspaceId, workspaceCatalog, answer.files)
                  : { records: [], unrecorded: [] }
                await saveApplied(options.dir, answer, commit, held, records)
                rewrote = { ...rewrote, ...rewrites(commit.files, answer.files) }
                const unrecordedWarning = unrecordedFoldersWarning(unrecorded)
                if (unrecordedWarning) printError(unrecordedWarning)
              },
              report,
              question: `Apply these changes to workspace ${workspaceId}?`,
              command: applyCommand(options, sim),
              interrupt: {
                verb: 'apply',
                dir: options.dir,
                noun: 'workspace',
                ifAnswerLost: answerLostHint(options.dir, sim),
              },
            }
          }
          /**
           * Prints how a written apply ended (its plan, what it held back, where it stopped) and
           * sets its exit status. Returns whether it wrote every change it planned.
           */
          const settle = (data: ApplyData): boolean => {
            if (data.failed) {
              printError('The apply stopped part-way; each planned change:')
              printPlan(data.plan, data.diagnostics, data)
            } else if (mode === 'write' && !findings.machine) printPlan(data.plan, data.diagnostics)
            const held = data.plan.filter((change) => change.held)
            if (held.length > 0) {
              printError(
                `Held back, not written: ${held.map((change) => `${change.kind} ${change.key}`).join(', ')}. Fix what each one's error names, then apply again.`
              )
              // Written in part is not the same outcome as nothing written: a script must tell them apart.
              setSoftExitCode(data.applied.length > 0 ? SOURCE_HELD_EXIT_CODE : 1)
            }
            if (data.failed) {
              printError(
                `Stopped at ${data.failed.kind} ${data.failed.key}: ${data.failed.message}`
              )
              setSoftExitCode(failedExitCode(data.failed))
            }
            return !data.failed && held.length === 0
          }
          const tested: WorkflowTestRun[] = []
          /** Prints `data` as the result with its workflows' deployments and the test runs. */
          const finish = async (data: ApplyData, next?: NextStep) =>
            report(
              data,
              next,
              await writtenWorkflows(
                client,
                data,
                promotion ? undefined : (path) => readSourceText(options.dir, path)
              ),
              tested
            )

          const data = await runSourceWrite<ApplyData>(writeFlow(firstWrite, written))
          if (!data) return
          const complete = settle(data)
          if (runs.length === 0) return finish(data)
          if (!complete) {
            printError(
              `Not test-run${gated ? ', and deployments/ not applied' : ''}: the apply did not write every change.`
            )
            return finish(data)
          }
          /** Runs a step after the write; a failure prints the write's result data: it stands. */
          const afterWrite = async <T>(step: () => Promise<T>): Promise<T> => {
            try {
              return await step()
            } catch (error) {
              await finish(data)
              throw error
            }
          }
          /** What the deployments write sends: the workflows the first write saved, and deployments/. */
          const readDeploymentWrite = async () => {
            const saved = await readWritten(options.dir)
            const read = await readWorkspaceDir(
              options.dir,
              ['workflow', 'deployment'],
              workspaceId,
              saved
            )
            return { saved, read }
          }
          // Read before the runs, so the deploys publish only what they tested.
          const before = gated ? await afterWrite(readDeploymentWrite) : null
          const retry = await afterWrite(() =>
            testRuns(client, options.dir, workspaceId, data, runs, tested)
          )
          const failedRuns = tested.filter((run) => run.status !== 'completed')
          if (failedRuns.length > 0) {
            // A run the server refused before it started has no id: its fix is the --run input,
            // or the trigger its refusal named, which the next command already enters through; a run
            // only rate limited needs waiting instead.
            const rateLimited = failedRuns.every((run) => run.rateLimited)
            const refused = failedRuns.some((run) => run.runId === null && !run.rateLimited)
            const next = {
              command: `${applyCommand({ ...options, run: retry.runs }, sim)} --yes`,
              reason: rateLimited
                ? 'runs the tests again once the rate limit allows'
                : retry.rewritten
                  ? 'applies again and tests each workflow through the trigger its --run names'
                  : refused
                    ? 'applies again and tests it with your fixed --run input'
                    : 'applies your fix and tests it again',
            }
            await finish(data, next)
            const why = failedRuns
              .map(
                (run) =>
                  `the test run of ${testRunName(run)} ${String(run.status)}: ${String(run.error).replace(/[.!?]$/, '')}`
              )
              .join('; ')
            throw new SimApiError(
              `The apply was written into ${options.dir}, but ${why}.${gated ? ' deployments/ was not applied.' : ''} ${rateLimited ? 'Wait a minute' : `Fix the ${refused ? 'source or the refused --run input' : 'source'}`}, then run \`${next.command}\`.`,
              0
            )
          }
          if (!before) return finish(data)
          const untested = await afterWrite(async () =>
            untestedPublishes(await send(before.read, true, before.read.kinds), tested)
          )
          if (untested.length > 0) {
            const next = {
              command: `${applyCommand(options, sim)}${untested.map((key) => ` --run ${shellWord(key)}`).join('')} --yes`,
              reason: `tests every draft deployments/ publishes, then deploys them; give a run its input with ${untested.map((key) => `--run ${key}='{…}'`).join(' ')}`,
            }
            await finish(data, next)
            throw new SimApiError(
              `The apply was written into ${options.dir} and every test run completed, but ${KIND_DIRS.deployment}/ would also publish the untested draft of ${untested.map((key) => `${workflowFolder(key)}/`).join(', ')}, so ${KIND_DIRS.deployment}/ was not applied. Test each with --run, then run \`${next.command}\`.`,
              0
            )
          }
          const deployed = await afterWrite(async () => {
            const after = (await readDeploymentWrite()).read
            const tested = before.read.files
            assertUnchangedSinceRuns(options.dir, [
              // The read ahead of the runs against what the first write saved (else read); its
              // pruned workflow folders were never sent whole, so only its own paths count.
              ...changedPaths({ ...submission.files, ...data.files }, tested, Object.keys(tested)),
              ...changedPaths(tested, after.files, [
                ...Object.keys(tested),
                ...Object.keys(after.files),
              ]),
            ])
            return runSourceWrite<ApplyData>({
              ...writeFlow(before.read, before.saved),
              mode: 'write',
            })
          })
          if (!deployed) return
          const merged = mergedApply(data, deployed)
          // Judged against the whole apply: held deployments after written workflows are a
          // partial write, not nothing written.
          settle({ ...merged, plan: deployed.plan.filter(isDeployment) })
          await finish(merged)
        },
        { readOnly: mode === 'dry' || mode === 'plan' }
      )
    })
}

/**
 * One `--run`: the workflow folder's key, and the run as `sim workflows source apply --run`
 * takes it: `raw` is `[<trigger>=]<input>`, without the key.
 */
interface WorkspaceRun {
  key: string
  request: RunRequest
}

/** A run's `--run` value as a workspace apply writes it for `key`. */
function workspaceRunFlag(key: string, run: Pick<RunRequest, 'raw' | 'trigger'>): string {
  if (run.trigger !== undefined) return `${key}.${run.raw}`
  return run.raw === '' ? key : `${key}=${run.raw}`
}

/**
 * `--run <key>[.<trigger>][=<input>]`: a workflow key holds no period, so the first one ends the
 * key and starts the trigger (its const, block key or id). Each workflow once per trigger.
 */
function parseRuns(values: readonly string[] | undefined): WorkspaceRun[] {
  const runs = (values ?? []).map(parseRunValue)
  const names = runs.map(runName)
  const repeated = names.find((name, index) => names.indexOf(name) !== index)
  if (repeated !== undefined) {
    throw new CliUsageError(
      `--run names ${repeated} twice: test each workflow once per trigger in an apply.`
    )
  }
  return runs
}

/** One `--run <key>[.<trigger>][=<input>]` value, as {@link parseRuns} reads it. */
function parseRunValue(value: string): WorkspaceRun {
  const at = value.indexOf('=')
  const head = at === -1 ? value : value.slice(0, at)
  const input = at === -1 ? undefined : value.slice(at + 1)
  const dot = head.indexOf('.')
  const key = dot === -1 ? head : head.slice(0, dot)
  const trigger = dot === -1 ? undefined : head.slice(dot + 1)
  if (key.length === 0) {
    throw new CliUsageError(
      `--run ${value} names no workflow: write --run <key>='{…}', where <key> is its folder under ${KIND_DIRS.workflow}/.`
    )
  }
  if (trigger === '') {
    throw new CliUsageError(
      `--run ${value} names no trigger after the period: write --run ${key}.<trigger>='{…}', where <trigger> is its const, block key or id.`
    )
  }
  if (trigger === undefined) {
    return { key, request: input === undefined ? { raw: '' } : { raw: input, input } }
  }
  const raw = input === undefined ? trigger : `${trigger}=${input}`
  return { key, request: input === undefined ? { raw, trigger } : { raw, trigger, input } }
}

/** A run as `--run` names it: its key, and its trigger after a period when it names one. */
function runName({ key, request }: WorkspaceRun): string {
  return request.trigger === undefined ? key : `${key}.${request.trigger}`
}

/**
 * Refuses `--run` beside `--dry` (nothing is written to test), `--to` (a promotion writes another
 * workspace than the one the directory tests in) and an `--only` without workflows.
 */
function assertRunnable(
  options: ApplyOptions,
  runs: readonly WorkspaceRun[],
  only: readonly WorkspaceKind[] | undefined
): void {
  if (runs.length === 0) return
  if (options.dry) {
    throw new CliUsageError(
      '--run test-runs what the apply writes, and --dry writes nothing: drop one of them.'
    )
  }
  if (options.to) {
    throw new CliUsageError(
      '--run tests the workflows of the workspace this directory was read from, and --to promotes to another one: test with an apply to this workspace, then promote without --run.'
    )
  }
  if (only && !only.includes('workflow')) {
    throw new CliUsageError(
      `--run tests the workflows this apply writes: add ${KIND_DIRS.workflow} to --only, or drop --run.`
    )
  }
}

/** Refuses a `--run` key with no `workflows/<key>/` folder in `dir`, naming the keys it has. */
async function assertRunKeys(dir: string, runs: readonly WorkspaceRun[]): Promise<void> {
  if (runs.length === 0) return
  const { paths } = await kindFolders(dir, ['workflow'])
  const keys = [...KIND_LAYOUTS.workflow.group(paths).groups.keys()].sort(compareStrings)
  const unknown = runs.filter((run) => !keys.includes(run.key)).map((run) => run.key)
  if (unknown.length === 0) return
  const listed =
    keys.length > 0 ? `Its workflow keys: ${keys.join(', ')}.` : 'It holds no workflows.'
  // An input with no key (`--run '{…}'`, `--run @input.json`) reads as a key that names nothing.
  if (unknown.some((key) => /^\s*[[{@]/.test(key))) {
    throw new CliUsageError(
      `--run takes <key>='{…}', where <key> is the workflow's folder under ${KIND_DIRS.workflow}/ in ${dir}. ${listed}`
    )
  }
  throw new CliUsageError(
    `--run ${unknown.join(', ')}: no such folder under ${KIND_DIRS.workflow}/ in ${dir}. ${listed}`
  )
}

/**
 * Each `--run` input read as `--input` reads it (JSON, or `@file`) and checked to parse, so a bad
 * one is refused before anything is written rather than after the apply.
 */
async function readRunInputs(runs: readonly WorkspaceRun[]): Promise<WorkspaceRun[]> {
  return Promise.all(
    runs.map(async (run) => {
      const { input } = run.request
      if (input === undefined) return run
      return {
        ...run,
        request: {
          ...run.request,
          input: await readRunInput(input, `--run ${runName(run)}: its input is not JSON.`),
        },
      }
    })
  )
}

/**
 * The workflow keys whose draft the deployments write `preview` would publish (a deployment
 * created: a first deploy, or `live: 'draft'` taking a differing draft live) without a completed test run: `--run` deploys
 * only drafts it tested, so these hold the whole deployments write back.
 */
function untestedPublishes(preview: ApplyData, tested: readonly WorkflowTestRun[]): string[] {
  const testedKeys = new Set(
    tested.filter((run) => run.status === 'completed').map((run) => run.workflow)
  )
  return preview.plan
    .filter(
      (change) =>
        isDeployment(change) &&
        !testedKeys.has(change.key) &&
        (change.action === 'create' ||
          (change.fields ?? []).some((field) => field === 'deploy' || field === 'live version'))
    )
    .map((change) => change.key)
    .sort(compareStrings)
}

/** The `paths` whose text in `actual` is not the text in `expected`. */
function changedPaths(
  expected: Readonly<Record<string, string>>,
  actual: Readonly<Record<string, string>>,
  paths: readonly string[]
): string[] {
  return paths.filter((path) => expected[path] !== actual[path])
}

/**
 * Refuses the deployments write of a `--run` apply when a workflow or deployment file it sends
 * `changed` since the apply read it: deploying then would publish a draft, or settings, no run
 * tested.
 */
function assertUnchangedSinceRuns(dir: string, changed: readonly string[]): void {
  if (changed.length === 0) return
  throw new SourceDirError(
    `The apply was written and every test run completed, but ${[...new Set(changed)].sort(compareStrings).join(', ')} changed in ${dir} since the apply read it, so ${KIND_DIRS.deployment}/ was not applied: apply again to test and deploy what is there now.`
  )
}

const isDeployment = (change: Pick<Change, 'kind'>) => change.kind === 'deployment'

/** `submission` without its deployment files: an apply of every other kind it sends. */
function withoutDeployments(submission: WorkspaceSubmission): WorkspaceSubmission {
  return {
    ...submission,
    kinds: submission.kinds.filter((kind) => kind !== 'deployment'),
    files: Object.fromEntries(
      Object.entries(submission.files).filter(([path]) => kindOfPath(path) !== 'deployment')
    ),
  }
}

/**
 * The first write of a `--run` apply and the deployments written after its runs, as one apply:
 * the second's deployment changes and findings added to the first's. The second write sends the
 * workflows only so their bases vouch for the drafts it deploys; the first already wrote them, so
 * its findings on them repeat the first's.
 */
function mergedApply(first: ApplyData, deployed: ApplyData): ApplyData {
  // The write whose id support looks up: the deployments write's when its `E_APPLY_FAILED` hint
  // names it (it failed part-way), else the first's.
  const applyId = deployed.failed ? deployed.applyId : first.applyId
  return {
    ...deployed,
    plan: [...first.plan, ...deployed.plan.filter(isDeployment)],
    applied: [...first.applied, ...deployed.applied.filter(isDeployment)],
    files: { ...first.files, ...deployed.files },
    diagnostics: [
      ...first.diagnostics,
      ...deployed.diagnostics.filter((finding) => finding.kind !== 'workflow'),
    ],
    ...(applyId ? { applyId } : {}),
  }
}

/** A `--run` test run in an apply's result: the workflow's key and id, then the run. */
type WorkflowTestRun = NamedTestRun & { workflow: string; workflowId: string }

/** A test run as `--run` named it: `ingest`, or `ingest.hook` through a trigger. */
function testRunName(run: WorkflowTestRun): string {
  return run.trigger === undefined ? run.workflow : `${run.workflow}.${run.trigger}`
}

/** The test runs as one display line: `ingest completed; score.hook failed: …`. */
function testRunsText(tested: readonly WorkflowTestRun[]): string {
  return tested
    .map((run) =>
      run.status === 'completed'
        ? `${testRunName(run)} completed`
        : `${testRunName(run)} ${String(run.status)}: ${String(run.error)}`
    )
    .join('; ')
}

/**
 * Dry-runs each `--run` workflow's saved draft, one at a time and through the trigger it names
 * (found in the lock the apply saved), as `sim workflows source apply --run` does, adding each
 * result to `tested`; a run that does not complete has its failing block mapped to file:line in its
 * `workflows/<key>/` folder, and its `error` says why. A key the written base binds to no workflow
 * is refused before any run. Returns each `--run` value a next command repeats, in order: a refused
 * run's names the trigger its refusal listed, and is dropped when another `--run` already names
 * that trigger (by its const, block key or id), so the next command keeps the input typed for it;
 * and whether a refusal rewrote any run.
 */
async function testRuns(
  client: OperationClient<'executeWorkflow'>,
  dir: string,
  workspaceId: string,
  data: ApplyData,
  runs: readonly WorkspaceRun[],
  tested: WorkflowTestRun[]
): Promise<{ runs: string[]; rewritten: boolean }> {
  const base = parseWorkspaceBase(data.base).base
  const targets = runs.map((run) => ({
    ...run,
    workflowId: base?.resources[resourceAddress('workflow', run.key)]?.id,
  }))
  const unbound = targets.filter((target) => !target.workflowId).map((target) => target.key)
  if (unbound.length > 0) {
    throw new SourceDirError(
      `The apply was written, but ${WORKSPACE_BASE_FILE} binds no workflow to ${unbound.map((key) => `${workflowFolder(key)}/`).join(', ')}, so nothing was test-run: check that each holds a workflow.ts, then apply again.`
    )
  }
  const locks = new Map<string, string | null>()
  for (const { key } of targets) {
    if (!locks.has(key)) {
      locks.set(key, await readSourceText(dir, `${workflowFolder(key)}/${SOURCE_LOCK_FILE}`))
    }
  }
  // parseRuns compares names as written; the saved lock tells a const from its block key or id.
  const triggerEntry = (key: string, trigger: string | undefined) =>
    `${key}\0${trigger === undefined ? '' : lockTriggerId(locks.get(key), trigger)}`
  const entered = new Map<string, WorkspaceRun>()
  for (const target of targets) {
    if (target.request.trigger === undefined) continue
    const entry = triggerEntry(target.key, target.request.trigger)
    const earlier = entered.get(entry)
    if (earlier) {
      throw new SourceDirError(
        `The apply was written, but --run names ${runName(earlier)} and ${runName(target)}, one trigger of ${workflowFolder(target.key)}/, so nothing was test-run: keep one of them, then apply again.`
      )
    }
    entered.set(entry, target)
  }
  const next = new Map<string, { value: string; rewritten: boolean }>()
  let anyRewritten = false
  for (const { key, request, workflowId } of targets) {
    if (!workflowId) continue
    const [outcome] = await runTests(client, {
      dir: join(dir, workflowFolder(key)),
      workflowId,
      workspaceId,
      lock: locks.get(key),
      runs: [request],
      flag: (run) => workspaceRunFlag(key, run),
    })
    tested.push({
      workflow: key,
      workflowId,
      ...outcome.run,
      ...(outcome.failure !== undefined ? { error: outcome.failure } : {}),
    })
    const rewritten = outcome.next !== workspaceRunFlag(key, request)
    anyRewritten ||= rewritten
    const entry = triggerEntry(key, parseRunValue(outcome.next).request.trigger)
    const kept = next.get(entry)
    if (!kept || (kept.rewritten && !rewritten)) next.set(entry, { value: outcome.next, rewritten })
  }
  return {
    runs: [...next.values()].map((run) => run.value),
    rewritten: anyRewritten,
  }
}

/**
 * The plan of a dry run or apply to `workspaceId` as the Markdown a GitHub Actions step summary
 * shows: each change and how it went, then each error.
 */
function planMarkdown(data: ApplyData, workspaceId: string): string {
  const summary = summarize(data)
  const [created, updated, deleted] = data.dry
    ? ['to create', 'to update', 'to delete']
    : ['created', 'updated', 'deleted']
  const changes = data.plan.filter((change) => change.action !== 'noop')
  const rows = changes.slice(0, SUMMARY_ROWS).map((change) => {
    const fields = change.fields?.length ? ` (${markdownCell(change.fields.join(', '))})` : ''
    const fate = data.dry && !change.held ? 'planned' : changeOutcome(change, data)
    return `| ${SYMBOLS[change.action]} | ${markdownCell(resourceWhere(change.kind, change.key))}${fields} | ${change.action} | ${fate} |`
  })
  const errors = data.diagnostics.filter((finding) => finding.severity === 'error')
  const lines = [
    `### Sim workspace ${data.dry ? 'plan' : 'apply'}: ${markdownCell(workspaceId)}`,
    '',
    `${summary.created.length} ${created}, ${summary.updated} ${updated}, ${summary.deleted} ${deleted}, ${summary.unchanged} unchanged; ${summary.errors} error(s), ${summary.warnings} warning(s).`,
    ...(rows.length > 0
      ? [
          '',
          '| | Resource | Change | Outcome |',
          '|---|---|---|---|',
          ...rows,
          ...(changes.length > rows.length ? [`\n…and ${changes.length - rows.length} more.`] : []),
        ]
      : []),
    ...(errors.length > 0 ? ['', '**Errors**', '', ...errorBullets(errors)] : []),
  ]
  return lines.join('\n')
}

/** A webhook URL of a workflow an apply deployed, named by the workflow's key and the block's. */
interface WorkflowUrl extends DeployedUrl {
  workflow: string
}

/**
 * A workflow a written apply created, updated, deployed or undeployed, and what is live for it,
 * as a single-workflow apply reports it: the id an agent would otherwise read out of
 * `.sim/base.json`, the live version, whether the draft has diverged from it (the deployment
 * status's `needsRedeployment`: false while a deploy activates, and when nothing is deployed),
 * and `live`, which says what serves.
 */
interface WrittenWorkflow {
  key: string
  workflowId: string
  /** The live version, or null when nothing is deployed. */
  deployedVersion: number | null
  needsRedeployment: boolean
  live: string
}

interface WrittenWorkflows {
  workflows: WrittenWorkflow[]
  urls: WorkflowUrl[]
}

/** Deployment reads one apply runs at once. */
const DEPLOYMENT_READ_CONCURRENCY = 8

/** The URLs as one display line: `lead-intake: leadin (hook) https://…; …`. */
function workflowUrlsText(urls: readonly WorkflowUrl[]): string {
  const byWorkflow = new Map<string, DeployedUrl[]>()
  for (const { workflow, ...url } of urls) {
    byWorkflow.set(workflow, [...(byWorkflow.get(workflow) ?? []), url])
  }
  return [...byWorkflow]
    .map(([workflow, each]) => `${workflow}: ${deployedUrlsText(each)}`)
    .join('; ')
}

/** The workflows as one display line: `lead-intake <id>: version 3, matches the draft; …`. */
function writtenWorkflowsText(workflows: readonly WrittenWorkflow[]): string {
  return workflows.map(({ key, workflowId, live }) => `${key} ${workflowId}: ${live}`).join('; ')
}

/**
 * Each {@link WrittenWorkflow}, read from its deployment in the workspace the apply wrote (a
 * promotion's are the target's), and the webhook URLs of each one it deployed (a
 * `deployments/<key>.ts` it created or updated), which are new URLs for a promotion. Each block is
 * named as the workflow's reprinted lock names it, or, when the apply did not reprint the workflow
 * (it wrote only the deployment), as `savedLock` reads it from the directory (none for a
 * promotion, whose directory holds the source workspace's block ids). A failed read is reported
 * and leaves that workflow out: the apply itself stands.
 */
async function writtenWorkflows(
  client: OperationClient<'getWorkflowDeployment'>,
  data: ApplyData,
  savedLock?: (path: string) => Promise<string | null>
): Promise<WrittenWorkflows> {
  if (data.dry) return { workflows: [], urls: [] }
  const base = parseWorkspaceBase(data.base).base
  // A deleted deployment leaves its workflow, which then reports `not deployed`.
  const written = data.applied.filter(
    (change) =>
      change.kind === 'deployment' || (change.kind === 'workflow' && change.action !== 'delete')
  )
  const keys = [...new Set(written.map((change) => change.key))]
  const deployedKeys = new Set(
    written
      .filter((change) => change.kind === 'deployment' && change.action !== 'delete')
      .map((change) => change.key)
  )
  const createdKeys = new Set(
    written
      .filter((change) => change.kind === 'workflow' && change.action === 'create')
      .map((change) => change.key)
  )
  const read = await mapWithConcurrency(keys, DEPLOYMENT_READ_CONCURRENCY, async (key) => {
    const workflowId = base?.resources[resourceAddress('workflow', key)]?.id
    if (!workflowId) return null
    // A workflow this apply created is deployed only by a deployments/ change of the same apply.
    if (createdKeys.has(key) && !deployedKeys.has(key)) {
      const workflow: WrittenWorkflow = {
        key,
        workflowId,
        deployedVersion: null,
        needsRedeployment: false,
        live: 'not deployed',
      }
      return { workflow, urls: [] }
    }
    const status = await client
      .request<GetWorkflowDeploymentResponse>('getWorkflowDeployment', { params: { workflowId } })
      .then(
        (response) => response.data,
        (error: unknown) => {
          if (isRequestCancelled(error)) throw error
          printError(
            `The apply was written, but the deployment of ${sanitize(key)} could not be read (${sanitize(getErrorMessage(error))}): \`sim workflows deployment status ${sanitize(workflowId)}\` shows it.`
          )
          return null
        }
      )
    if (!status) return null
    const workflow: WrittenWorkflow = {
      key,
      workflowId,
      deployedVersion: status.activeDeployment?.version ?? null,
      needsRedeployment: status.needsRedeployment,
      live: liveDeploymentStatus(status, workflowId).live,
    }
    if (!deployedKeys.has(key)) return { workflow, urls: [] }
    const lockPath = `${workflowFolder(key)}/${SOURCE_LOCK_FILE}`
    const lock = data.files[lockPath] ?? (await savedLock?.(lockPath)) ?? null
    const urls = namedUrls(status.webhooks, lockBlockNames(lock)).map((url) => ({
      workflow: key,
      ...url,
    }))
    return { workflow, urls }
  })
  const found = read.filter((entry) => entry !== null)
  return {
    workflows: found.map((entry) => entry.workflow),
    urls: found.flatMap((entry) => entry.urls),
  }
}

/**
 * This apply as a command, without `--yes` or `--dry`: what a plan run or a failed test run
 * names next. `sim` carries the server options the caller typed.
 */
function applyCommand(options: ApplyOptions, sim: string): string {
  return [
    `${sim} workspaces source apply --dir ${shellWord(options.dir)}`,
    ...(options.only ? [`--only ${shellWord(options.only)}`] : []),
    ...(options.to ? [`--to ${shellWord(options.to)}`] : []),
    ...(options.allowDelete ? ['--allow-delete'] : []),
    ...(options.deleteTargetOnly ? ['--delete-target-only'] : []),
    ...(options.run ?? []).map((run) => `--run ${shellWord(run)}`),
    ...(options.summaryFile ? [summaryFileFlag(options.summaryFile).trimStart()] : []),
  ].join(' ')
}

/**
 * Refuses `--delete-target-only` without `--to` (only a promotion has a target of its own) or
 * without `--allow-delete` (the server deletes nothing without it): the flag never stands in for
 * consent to the directory's own deletes.
 */
function assertTargetOnlyDeletable(options: ApplyOptions): void {
  if (!options.deleteTargetOnly) return
  if (!options.to) {
    throw new CliUsageError(
      "--delete-target-only deletes a promotion target's own resources: it needs --to <workspaceId>."
    )
  }
  if (!options.allowDelete) {
    throw new CliUsageError(
      '--delete-target-only needs --allow-delete beside it: add it, and the promotion also deletes what this directory deleted since the last promotion.'
    )
  }
}

/**
 * A `W_PATH_NOT_SENT` warning for each file under a kind folder the CLI does not send: a hidden
 * name, or a character no workspace path holds.
 */
function notSentFindings(paths: readonly string[]): ApplyData['diagnostics'] {
  return paths.map((path) => ({
    code: 'W_PATH_NOT_SENT' as const,
    severity: 'warning' as const,
    message: `${path} is not sent: a hidden name, or a character no workspace path holds. The apply writes and deletes nothing for it.`,
    hint: 'Rename it to send it, or move it out of the kind folder.',
    file: path,
  }))
}

/**
 * The next step for an apply write whose answer never came back (a timeout, a dropped connection,
 * an interrupt): it may or may not have been written.
 */
function answerLostHint(dir: string, sim: string): string {
  return `It may have been written. Run \`${sim} workspaces source apply --dir ${shellWord(dir)} --dry\`: no changes, or only the workflows you edited refused as stale (exit 5), means it may have been, or someone else changed those resources. Run \`${sim} workspaces source get --dir <fresh dir>\` and compare it with ${dir}: if it holds your edits, \`${sim} workspaces source get --dir ${shellWord(dir)} --force\` brings this directory up to date; if not, reapply your edits in the fresh directory. Any other outcome means it was not written: apply again.`
}

/**
 * The result line: what a dry run would write, or what an apply wrote (not what it planned).
 * `created` lists each resource created, with its id once written.
 */
function summarize(data: ApplyData) {
  const changes = data.dry ? data.plan : data.applied
  const count = (action: Change['action']) =>
    changes.filter((change) => change.action === action).length
  return {
    workspaceId: data.workspaceId,
    dry: data.dry,
    applied: data.applied.length,
    created: changes
      .filter((change) => change.action === 'create' && !change.held)
      .map(({ kind, key, id }) => ({ kind, key, ...(id !== undefined ? { id } : {}) })),
    updated: count('update') + count('adopt'),
    deleted: count('delete'),
    destructive: destructiveChanges(changes),
    unchanged: data.plan.filter((change) => change.action === 'noop').length,
    held: data.plan.filter((change) => change.held).length,
    ...(data.failed
      ? { failed: `${data.failed.kind}:${data.failed.key}`, notWritten: notWritten(data) }
      : {}),
    ...(data.applyId ? { applyId: data.applyId } : {}),
    errors: data.diagnostics.filter((finding) => finding.severity === 'error').length,
    warnings: data.diagnostics.filter((finding) => finding.severity === 'warning').length,
  }
}
