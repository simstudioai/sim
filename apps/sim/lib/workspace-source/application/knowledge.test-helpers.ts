/**
 * Real PostgreSQL (and local-disk storage) coverage for knowledge bases as workspace source: a
 * `knowledge/<key>/` folder creates, updates and deletes a knowledge base and its documents
 * through the knowledge use cases, with documents travelling as blobs in rounds. Every check runs
 * in its own workspace and reads the stored rows directly, so "nothing was written" means the rows
 * are unchanged. Each piece writes its report to `WORKSPACE_SOURCE_KNOWLEDGE_<TOPIC>_REPORT_PATH`.
 */

import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  document,
  knowledgeBase,
  member,
  organization,
  outboxEvent,
  permissionGroup,
  user,
  userStats,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { resetUploadsSetupMock, setUploadDirServer } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { compareStrings } from '@sim/utils/string'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, vi } from 'vitest'
import { uploadKnowledgeDocument } from '@/lib/knowledge/application/documents'
import { KNOWLEDGE_DOCUMENT_PROCESSING_OUTBOX_EVENT } from '@/lib/knowledge/documents/processing-events'
import type {
  ApplyWorkspaceSourceInput,
  ApplyWorkspaceSourceResult,
} from '@/lib/workspace-source/application/apply-workspace-source'
import {
  blobManifest,
  sourceChecks,
  sourceRunner,
  sourceWorkspaces,
} from '@/lib/workspace-source/application/workspace-source.test-helpers'

/** Local object storage the suite's uploads land in, under a temp directory. */
let storageRoot = ''

/** Fixture user who owns every workspace and the organization. */
export const ownerId = generateId()

/** Fixture user with write access to every workspace and member role in the organization. */
export const memberId = generateId()

/** Organization the owner owns and the member belongs to; workspaces join it only when asked. */
export const organizationId = generateId()

/** Session principal for the owner. */
export const owner = createSessionPrincipal({ userId: ownerId, sessionId: generateId() })

const workspaces = sourceWorkspaces()

/**
 * Source of a knowledge base named `name`; `extra` is spliced in after the name as more properties.
 */
export function declaration(name: string, extra = ''): string {
  return `// @sim-sdk 1
import { defineKnowledgeBase } from '@sim/workflow-sdk/workspace'

export default defineKnowledgeBase({
  name: '${name}',${extra}
})
`
}

/** A source directory: text files, and documents by path. */
export interface Directory {
  files: Record<string, string>
  docs: Record<string, Buffer>
}

/** The `Policies` knowledge base with a Markdown and a text document. */
export const POLICIES: Directory = {
  files: { 'knowledge/policies/knowledge.ts': declaration('Policies') },
  docs: {
    'knowledge/policies/docs/refunds.md': Buffer.from('# Refunds\nWithin 30 days.\n'),
    'knowledge/policies/docs/shipping.txt': Buffer.from('Ships in two days.\n'),
  },
}

type Carry = 'all' | 'none' | readonly string[]

/** The blob manifest a directory sends, staging the bytes of the paths `carry` names. */
export function blobs(dir: Directory, carry: Carry) {
  return blobManifest(
    dir.docs,
    (path) => carry === 'all' || (carry !== 'none' && carry.includes(path))
  )
}

type ApplyOptions = Partial<Omit<ApplyWorkspaceSourceInput, 'workspaceId' | 'files' | 'blobs'>> & {
  principal?: Principal
  carry?: Carry
  /** Return before the indexing the apply's uploads started has finished. */
  unsettled?: boolean
}

const runner = sourceRunner(['knowledge-base'], owner)

/**
 * Applies `dir`, then waits for the indexing its uploads started after answering, so the next
 * read sees settled documents and nothing runs on past the check.
 */
export async function apply(workspaceId: string, dir: Directory, options: ApplyOptions = {}) {
  const { carry = 'all', unsettled = false, ...input } = options
  try {
    return await runner.apply(workspaceId, { files: dir.files, blobs: blobs(dir, carry), ...input })
  } finally {
    if (!unsettled) await indexed(workspaceId)
  }
}

/** Waits until no processing event for a knowledge base of the workspace is queued or running. */
export async function indexed(workspaceId: string) {
  await vi.waitFor(
    async () => {
      const inFlight = await db
        .select({ id: outboxEvent.id })
        .from(outboxEvent)
        .innerJoin(
          knowledgeBase,
          eq(knowledgeBase.id, sql`${outboxEvent.payload}->>'knowledgeBaseId'`)
        )
        .where(
          and(
            eq(outboxEvent.eventType, KNOWLEDGE_DOCUMENT_PROCESSING_OUTBOX_EVENT),
            inArray(outboxEvent.status, ['pending', 'processing']),
            eq(knowledgeBase.workspaceId, workspaceId)
          )
        )
      expect(inFlight).toEqual([])
    },
    { timeout: 10_000, interval: 25 }
  )
}

/** Reads the workspace's knowledge base source as the owner. */
export function get(workspaceId: string) {
  return runner.get(workspaceId)
}

/** The directory an apply leaves behind: its reprinted files over the ones it sent. */
export function reprinted(dir: Directory, result: ApplyWorkspaceSourceResult): Directory {
  return { files: { ...dir.files, ...result.files }, docs: dir.docs }
}

/** The plan's (or applied list's) entries as `action kind:key` strings. */
export function actions(result: ApplyWorkspaceSourceResult, list: 'plan' | 'applied' = 'plan') {
  return result[list].map(({ kind, key, action }) => `${action} ${kind}:${key}`)
}

/** The workspace's live knowledge bases, ordered by id. */
export async function knowledgeBases(workspaceId: string) {
  return db
    .select()
    .from(knowledgeBase)
    .where(and(eq(knowledgeBase.workspaceId, workspaceId), isNull(knowledgeBase.deletedAt)))
    .orderBy(knowledgeBase.id)
}

/** The workspace's live knowledge base named `name`; throws when none exists. */
export async function knowledgeBaseNamed(workspaceId: string, name: string) {
  const found = (await knowledgeBases(workspaceId)).find((row) => row.name === name)
  if (!found) throw new Error(`No knowledge base named ${name}`)
  return found
}

/** Live documents of a knowledge base: what "nothing was written" compares. */
export async function docs(knowledgeBaseId: string) {
  const rows = await db
    .select({
      id: document.id,
      filename: document.filename,
      fileSize: document.fileSize,
      connectorId: document.connectorId,
      processingStatus: document.processingStatus,
    })
    .from(document)
    .where(and(eq(document.knowledgeBaseId, knowledgeBaseId), isNull(document.deletedAt)))
  return rows.sort((a, b) => compareStrings(a.filename, b.filename))
}

/** `dir` with one document's bytes replaced or added. */
export function withDoc(dir: Directory, path: string, text: string): Directory {
  return { ...dir, docs: { ...dir.docs, [path]: Buffer.from(text) } }
}

/** Path of the `Policies` declaration file. */
export const POLICIES_FILE = 'knowledge/policies/knowledge.ts'

/** Path of the `Policies` refunds document. */
export const REFUNDS = 'knowledge/policies/docs/refunds.md'

/** Makes the `failOn`-th call of `uploadKnowledgeDocument` fail, as storage might. */
export function failUpload(failOn: number) {
  const upload = uploadKnowledgeDocument.execute
  let calls = 0
  return vi.spyOn(uploadKnowledgeDocument, 'execute').mockImplementation(async (args) => {
    calls += 1
    if (calls === failOn) throw new Error('storage unavailable')
    return upload.call(uploadKnowledgeDocument, args)
  })
}

/** Filenames of the knowledge base's live documents, sorted. */
export async function filenames(knowledgeBaseId: string) {
  return (await docs(knowledgeBaseId)).map((doc) => doc.filename)
}

/** Every live knowledge base's settings and documents: what "nothing was written" compares. */
export async function snapshot(workspaceId: string) {
  const rows = await knowledgeBases(workspaceId)
  return Promise.all(
    rows.map(async (row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      chunkingConfig: row.chunkingConfig,
      docs: await docs(row.id),
    }))
  )
}

/** Makes a document read as one uploaded before its bytes' hash was recorded. */
export async function forgetFileHash(documentId: string) {
  await db.update(document).set({ fileSha256: null }).where(eq(document.id, documentId))
}

/**
 * Creates a workspace the owner owns and the member can write to, inside the organization when
 * `organizationId` is given; cleaned up on teardown.
 */
export async function newWorkspace(options: { organizationId?: string } = {}): Promise<string> {
  return workspaces.create({
    name: 'Knowledge source',
    ownerId,
    members: [{ userId: memberId, permission: 'write' }],
    ...(options.organizationId
      ? { organizationId: options.organizationId, organizationMode: true }
      : {}),
  })
}

/** Applies `dir` into a fresh workspace and reads it back, as `get` would. */
export async function setUp(dir: Directory = POLICIES) {
  const workspaceId = await newWorkspace()
  const created = await apply(workspaceId, dir)
  expect(created.failed).toBeUndefined()
  const read = await get(workspaceId)
  return { workspaceId, read, dir: { files: read.files, docs: dir.docs } }
}

/**
 * Registers the suite's local upload storage, its fixture users and organization, and the cleanup of
 * its workspaces, and returns the piece's named checks, reported to `reportEnv` or
 * `test-results/<defaultFile>`.
 */
export function knowledgeSuite(reportEnv: string, defaultFile: string) {
  const { check, writeReport } = sourceChecks(reportEnv, defaultFile)
  beforeAll(async () => {
    storageRoot = mkdtempSync(join(tmpdir(), 'knowledge-source-'))
    setUploadDirServer(storageRoot)
    const now = new Date()
    await db.insert(user).values(
      [ownerId, memberId].map((id) => ({
        id,
        name: 'Knowledge source fixture',
        email: `${id}@knowledge-source.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db
      .insert(userStats)
      .values([ownerId, memberId].map((userId) => ({ id: generateId(), userId })))
    await db.insert(organization).values({
      id: organizationId,
      name: 'Knowledge source',
      slug: organizationId,
      createdAt: now,
    })
    await db.insert(member).values([
      { id: generateId(), organizationId, userId: ownerId, role: 'owner', createdAt: now },
      { id: generateId(), organizationId, userId: memberId, role: 'member', createdAt: now },
    ])
  })
  afterAll(async () => {
    await writeReport()
    resetUploadsSetupMock()
    await workspaces.cleanup()
    await db.delete(permissionGroup).where(eq(permissionGroup.organizationId, organizationId))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, [ownerId, memberId]))
    if (storageRoot) await rm(storageRoot, { recursive: true, force: true })
  })
  return check
}
