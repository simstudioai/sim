/**
 * Real PostgreSQL (and local-disk storage) coverage for the rules workspace source holds across
 * every kind at once: tables, workflows, custom tools, skills, workspace files and knowledge bases
 * in one directory. Each check runs in its own workspace and reads the stored rows directly, so
 * "nothing was written" means the rows are unchanged. Each piece writes its report to
 * `WORKSPACE_SOURCE_CROSS_KIND_<TOPIC>_REPORT_PATH`.
 */

import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { db } from '@sim/db'
import {
  customTools,
  document,
  knowledgeBase,
  skill,
  user,
  userStats,
  userTableDefinitions,
  workflow,
  workspaceFiles,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { resetUploadsSetupMock, setUploadDirServer } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { compareStrings } from '@sim/utils/string'
import type { WorkspaceBaseV1, WorkspaceKind } from '@sim/workspace-code'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, expect } from 'vitest'
import type { ApplyWorkspaceSourceInput } from '@/lib/workspace-source/application/apply-workspace-source'
import {
  blobManifest,
  sourceChecks,
  sourceRunner,
  sourceWorkspaces,
} from '@/lib/workspace-source/application/workspace-source.test-helpers'

/** Local object storage the suite's uploads land in, under a temp directory. */
let storageRoot = ''

/** Fixture user who owns every workspace the suite creates. */
export const ownerId = generateId()

/** Session principal for the owner. */
export const owner = createSessionPrincipal({ userId: ownerId, sessionId: generateId() })

const workspaces = sourceWorkspaces()

/** Every workspace kind, applied and read together. */
export const KINDS: WorkspaceKind[] = [
  'table',
  'custom-tool',
  'skill',
  'knowledge-base',
  'file',
  'workflow',
]

/**
 * Text source for one resource of each text kind: a table, two workflows, a custom tool with its
 * code file, a skill, and a knowledge base.
 */
export const TEXT: Record<string, string> = {
  'tables/leads.ts': `// @sim-sdk 1
import { column, defineTable } from '@sim/workflow-sdk/workspace'

export default defineTable({
  name: 'leads',
  columns: { email: column.string({ required: true }) },
})
`,
  'workflows/ingest/workflow.ts': `// @sim-sdk 1
import { table, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Ingest', {}, () => {
  const start = trigger.start('Start', { inputFormat: { email: 'string' } })
  const save = table.insertRow('Save Lead', {
    tableId: table('leads'),
    data: { email: start.email },
  })

  start.to(save)
})
`,
  'workflows/keep/workflow.ts': `// @sim-sdk 1
import { trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Keep', {}, () => {
  trigger.start('Start', { inputFormat: {} })
})
`,
  'tools/lookup.ts': `// @sim-sdk 1
import { codeFile, defineTool } from '@sim/workflow-sdk/workspace'

export default defineTool({
  title: 'Lookup order',
  schema: {
    type: 'function',
    function: {
      name: 'lookup_order',
      parameters: { type: 'object', properties: { orderId: { type: 'string' } } },
    },
  },
  code: codeFile('./lookup.js'),
})
`,
  'tools/lookup.js': 'return { orderId }\n',
  'skills/tone.md': '---\nname: tone\ndescription: Short and warm\n---\nWrite like a person.\n',
  'knowledge/policies/knowledge.ts': `// @sim-sdk 1
import { defineKnowledgeBase } from '@sim/workflow-sdk/workspace'

export default defineKnowledgeBase({
  name: 'Policies',
})
`,
}

/** Binary files: a workspace file and a document in the `Policies` knowledge base. */
export const BLOBS: Record<string, Buffer> = {
  'files/notes.txt': Buffer.from('first notes'),
  'knowledge/policies/docs/refunds.md': Buffer.from('# Refunds\nWithin 30 days.\n'),
}

/** A workspace source directory: text files plus binary blobs by path. */
export interface Directory {
  files: Record<string, string>
  blobs: Record<string, Buffer>
}

type ApplyOptions = Partial<Omit<ApplyWorkspaceSourceInput, 'workspaceId' | 'files' | 'blobs'>> & {
  carry?: boolean
}

const runner = sourceRunner(KINDS, owner)

/**
 * Applies `dir` as the owner for every kind; blob bytes are staged and sent unless `carry` is
 * false, which sends only their hashes.
 */
export function apply(workspaceId: string, dir: Directory, options: ApplyOptions = {}) {
  const { carry = true, ...input } = options
  return runner.apply(workspaceId, {
    files: dir.files,
    blobs: blobManifest(dir.blobs, () => carry),
    ...input,
  })
}

/** Reads the workspace's source for every kind as the owner. */
export function get(workspaceId: string) {
  return runner.get(workspaceId)
}

/** The diagnostics at `severity` as sorted `code kind:key` strings. */
export function findings(
  diagnostics: ReadonlyArray<{ code: string; severity: string; kind?: string; key?: string }>,
  severity: string
) {
  return diagnostics
    .filter((finding) => finding.severity === severity)
    .map((finding) => `${finding.code} ${finding.kind}:${finding.key}`)
    .sort(compareStrings)
}

/**
 * Live rows of every kind in a workspace, each kind ordered by id: what "nothing was written"
 * compares. Without the order, rows come back in whichever index the planner picks, and that
 * choice can change between two calls once autovacuum analyzes the table.
 */
export async function snapshot(workspaceId: string) {
  const [tables, workflows, tools, skills, files, bases] = await Promise.all([
    db
      .select({ id: userTableDefinitions.id, name: userTableDefinitions.name })
      .from(userTableDefinitions)
      .where(
        and(
          eq(userTableDefinitions.workspaceId, workspaceId),
          isNull(userTableDefinitions.archivedAt)
        )
      )
      .orderBy(userTableDefinitions.id),
    db
      .select({ id: workflow.id, name: workflow.name })
      .from(workflow)
      .where(and(eq(workflow.workspaceId, workspaceId), isNull(workflow.archivedAt)))
      .orderBy(workflow.id),
    db
      .select({ id: customTools.id, title: customTools.title, code: customTools.code })
      .from(customTools)
      .where(eq(customTools.workspaceId, workspaceId))
      .orderBy(customTools.id),
    db
      .select({ id: skill.id, content: skill.content })
      .from(skill)
      .where(eq(skill.workspaceId, workspaceId))
      .orderBy(skill.id),
    db
      .select({ id: workspaceFiles.id, name: workspaceFiles.originalName })
      .from(workspaceFiles)
      .where(and(eq(workspaceFiles.workspaceId, workspaceId), isNull(workspaceFiles.deletedAt)))
      .orderBy(workspaceFiles.id),
    db
      .select({ id: knowledgeBase.id, name: knowledgeBase.name })
      .from(knowledgeBase)
      .where(and(eq(knowledgeBase.workspaceId, workspaceId), isNull(knowledgeBase.deletedAt)))
      .orderBy(knowledgeBase.id),
  ])
  const documents =
    bases.length === 0
      ? []
      : await db
          .select({ id: document.id, filename: document.filename })
          .from(document)
          .where(
            and(
              inArray(
                document.knowledgeBaseId,
                bases.map((base) => base.id)
              ),
              isNull(document.deletedAt)
            )
          )
          .orderBy(document.id)
  return { tables, workflows, tools, skills, files, bases, documents }
}

/** Creates a workspace owned by the fixture owner; cleaned up on teardown. */
export async function newWorkspace(): Promise<string> {
  return workspaces.create({ name: 'Workspace source across kinds', ownerId })
}

/**
 * A workspace holding one resource of every kind, and the directory a get writes for it: the
 * workflow folder as the CLI sends it unchanged (its base only).
 */
export async function setUp(): Promise<{
  workspaceId: string
  dir: Directory
  base: WorkspaceBaseV1
}> {
  const workspaceId = await newWorkspace()
  const created = await apply(workspaceId, { files: TEXT, blobs: BLOBS })
  expect(created.failed).toBeUndefined()
  const read = await get(workspaceId)
  const files = Object.fromEntries(
    Object.entries(read.files).filter(
      ([path]) => !path.startsWith('workflows/') || path.includes('/.sim/')
    )
  )
  return { workspaceId, dir: { files, blobs: BLOBS }, base: read.base }
}

/**
 * Registers the suite's local upload storage, its fixture owner and the cleanup of its workspaces, and returns the piece's named checks, reported to `reportEnv` or
 * `test-results/<defaultFile>`.
 */
export function crossKindSuite(reportEnv: string, defaultFile: string) {
  const { check, writeReport } = sourceChecks(reportEnv, defaultFile)
  beforeAll(async () => {
    storageRoot = mkdtempSync(join(tmpdir(), 'workspace-source-cross-kind-'))
    setUploadDirServer(storageRoot)
    const now = new Date()
    await db.insert(user).values({
      id: ownerId,
      name: 'Workspace source cross-kind fixture',
      email: `${ownerId}@workspace-source.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(userStats).values({ id: generateId(), userId: ownerId })
  })
  afterAll(async () => {
    await writeReport()
    resetUploadsSetupMock()
    await workspaces.cleanup()
    await db.delete(user).where(eq(user.id, ownerId))
    if (storageRoot) await rm(storageRoot, { recursive: true, force: true })
  })
  return check
}
