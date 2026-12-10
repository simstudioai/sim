/** Real Function file exports, ZIP extraction, durable provenance, and KB indexing. */

import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as audit from '@sim/audit'
import { db } from '@sim/db'
import { auditLog, knowledgeBase, organization, outboxEvent, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import JSZip from 'jszip'
import { afterAll, beforeAll, expect, vi } from 'vitest'
import { fileManageDecompressBodySchema } from '@/lib/api/contracts/tools/file'
import { executeFileManageOperation } from '@/lib/internal/file/operations'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { uploadExecutionFile } from '@/lib/uploads/contexts/execution/file-manager'
import type { WorkspaceFileSecretProvenance } from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { createWorkspaceFileDelegatedPrincipal } from '@/lib/workspace-files/application/delegated-principal'
import type { UserFile } from '@/executor/types'

const fixtures: ReturnType<typeof createKnowledgeAclFixtureIds>[] = []

/** Outbox event ids a test created; teardown deletes them. */
export const trackedEventIds: string[] = []

const fixtureAuditCounts = new Map<string, number>()

let restoreAuditObservation: (() => void) | undefined

/** Text in the archived report, used to find it in search and extraction results. */
export const REPORT_TEXT =
  'Orion archive import retains verified source bytes through every durable surface.'

/** The CSV packed into the default archive; its description cell is `REPORT_TEXT`. */
export const REPORT_CSV = `name,description\nOrion,${REPORT_TEXT}\n`

/**
 * Non-live secret value a test encrypts as a resolved secret to check provenance carries through.
 */
export const FIXTURE_SECRET = 'fixture-resolved-secret-not-a-live-key'

/**
 * Seeds a knowledge ACL fixture tracked for teardown; returns its ids plus a fresh workflow and
 * execution id.
 */
export async function seed() {
  const ids = createKnowledgeAclFixtureIds()
  fixtures.push(ids)
  fixtureAuditCounts.set(ids.workspaceId, 0)
  await seedKnowledgeAclFixture(ids)
  return { ...ids, workflowId: generateId(), executionId: generateId() }
}

/** Ids of one seeded fixture. */
export type Fixture = Awaited<ReturnType<typeof seed>>

/**
 * Uploads a ZIP holding `report.csv` with `content` as Alice's execution file, optionally with
 * secret provenance.
 */
export async function uploadArchive(
  ids: Fixture,
  provenance?: WorkspaceFileSecretProvenance,
  content = REPORT_CSV
) {
  const zip = new JSZip()
  zip.file('report.csv', content)
  return uploadExecutionFile(
    ids,
    await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    'report.zip',
    'application/zip',
    ids.aliceId,
    provenance
  )
}

/** Decompresses `archive` into the workspace as the executor acting for Alice in `executionId`. */
export async function decompress(ids: Fixture, archive: UserFile, executionId = ids.executionId) {
  return executeFileManageOperation(
    fileManageDecompressBodySchema.parse({
      operation: 'decompress',
      workspaceId: ids.workspaceId,
      fileInput: archive,
    }),
    {
      principal: createWorkspaceFileDelegatedPrincipal({
        serviceId: 'executor',
        subjectUserId: ids.aliceId,
        workspaceId: ids.workspaceId,
        delegationId: generateId(),
        executionId,
      }),
      workspaceId: ids.workspaceId,
      attributedUserId: ids.aliceId,
      fileAccessUserId: ids.aliceId,
      workflowId: ids.workflowId,
      executionId,
      headers: new Headers(),
      requestId: generateId(),
    }
  )
}

/**
 * Registers a piece's local upload storage, its audit observation and the cleanup of every fixture
 * it seeded, then restores the sandbox environment its `vi.hoisted` setup replaced. Takes that
 * hoisted state, since a piece's mocks read it before this module loads.
 */
export function provenanceSuite(
  fixtureStorage: { root: string },
  sandboxEnvironment: ReadonlyArray<readonly [string, string | undefined]>
) {
  beforeAll(() => {
    fixtureStorage.root = mkdtempSync(path.join(tmpdir(), 'sim-execution-archive-provenance-'))
    const observe = (entry: audit.AuditLogParams) => {
      if (!entry.workspaceId) return
      const count = fixtureAuditCounts.get(entry.workspaceId)
      if (count !== undefined) fixtureAuditCounts.set(entry.workspaceId, count + 1)
    }
    const recordAudit = audit.recordAudit
    const recordAuditBatch = audit.recordAuditBatch
    const observation = vi.spyOn(audit, 'recordAudit').mockImplementation((entry) => {
      observe(entry)
      recordAudit(entry)
    })
    const batchObservation = vi.spyOn(audit, 'recordAuditBatch').mockImplementation((entries) => {
      for (const entry of entries) observe(entry)
      recordAuditBatch(entries)
    })
    restoreAuditObservation = () => {
      observation.mockRestore()
      batchObservation.mockRestore()
    }
  })
  afterAll(async () => {
    try {
      /** Drain actual asynchronous inserts before deleting fixture ownership rows. */
      for (const [workspaceId, expected] of fixtureAuditCounts) {
        await vi.waitFor(async () =>
          expect(
            await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId))
          ).toHaveLength(expected)
        )
      }
    } finally {
      restoreAuditObservation?.()
      try {
        if (trackedEventIds.length) {
          await db.delete(outboxEvent).where(inArray(outboxEvent.id, trackedEventIds))
        }
        for (const ids of fixtures) {
          await db.delete(auditLog).where(eq(auditLog.workspaceId, ids.workspaceId))
          await db.delete(knowledgeBase).where(eq(knowledgeBase.id, ids.knowledgeBaseId))
          await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
          await db.delete(organization).where(eq(organization.id, ids.organizationId))
          await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
        }
        await rm(fixtureStorage.root, { recursive: true, force: true })
      } finally {
        for (const [key, value] of sandboxEnvironment) {
          if (value === undefined) Reflect.deleteProperty(process.env, key)
          else process.env[key] = value
        }
        await db.$client.end()
      }
    }
  })
}
