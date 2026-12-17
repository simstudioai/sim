/**
 * File block reads and content use against real PostgreSQL and local storage: returning a file's
 * text to a workflow stamps it, while copying it to a new file, zipping it, or extracting an
 * archive does not.
 */
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { db } from '@sim/db'
import { auditLog, organization, user, workspace, workspaceFileLastUsed } from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import JSZip from 'jszip'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'

const fixtureStorage = vi.hoisted(() => ({ root: '' }))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return fixtureStorage.root
  },
}))

import { fileParseBodySchema } from '@/lib/api/contracts/storage-transfer'
import { fileManageBodySchema } from '@/lib/api/contracts/tools/file'
import { flushContentUse } from '@/lib/content-use/record'
import { executeFileManageOperation } from '@/lib/internal/file/operations'
import { executeFileParserOperation } from '@/lib/internal/file/parser'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { uploadWorkspaceFile } from '@/lib/uploads/contexts/workspace/file-manager'
import { createWorkspaceFileDelegatedPrincipal } from '@/lib/workspace-files/application/delegated-principal'

const ids = createKnowledgeAclFixtureIds()

async function upload(name: string, bytes: Buffer, type: string) {
  return uploadWorkspaceFile(ids.workspaceId, ids.aliceId, bytes, name, type, {
    secretProvenance: { status: 'exact', entries: [] },
  })
}

type Uploaded = Awaited<ReturnType<typeof upload>>

function reference(file: Uploaded) {
  return {
    id: file.id,
    name: file.name,
    url: file.url,
    size: file.size,
    type: file.type,
    key: file.key,
    context: 'workspace',
  }
}

/** The File block's executor-delegated call, as a workflow run makes it. */
async function runOperation(body: Record<string, unknown>) {
  const response = await executeFileManageOperation(
    fileManageBodySchema.parse({ workspaceId: ids.workspaceId, ...body }),
    {
      principal: createWorkspaceFileDelegatedPrincipal({
        serviceId: 'executor',
        subjectUserId: ids.aliceId,
        workspaceId: ids.workspaceId,
        delegationId: generateId(),
      }),
      workspaceId: ids.workspaceId,
      attributedUserId: ids.aliceId,
      fileAccessUserId: ids.aliceId,
      workflowId: generateId(),
      headers: new Headers(),
      requestId: generateId(),
    }
  )
  expect(response.status).toBe(200)
}

async function isStamped(fileId: string) {
  await flushContentUse()
  const rows = await db
    .select()
    .from(workspaceFileLastUsed)
    .where(eq(workspaceFileLastUsed.fileId, fileId))
  return rows.length > 0
}

beforeAll(async () => {
  fixtureStorage.root = mkdtempSync(path.join(tmpdir(), 'sim-file-content-use-'))
  await seedKnowledgeAclFixture(ids)
})

afterAll(async () => {
  await db.delete(auditLog).where(eq(auditLog.workspaceId, ids.workspaceId))
  await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
  await db.delete(organization).where(eq(organization.id, ids.organizationId))
  await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
  await rm(fixtureStorage.root, { recursive: true, force: true })
})

async function parse(file: Uploaded) {
  return executeFileParserOperation(
    fileParseBodySchema.parse({ filePath: file.url, workspaceId: ids.workspaceId }),
    {
      principal: createWorkspaceFileDelegatedPrincipal({
        serviceId: 'executor',
        subjectUserId: ids.aliceId,
        workspaceId: ids.workspaceId,
        delegationId: generateId(),
      }),
      workspaceId: ids.workspaceId,
      workflowId: generateId(),
      attributedUserId: ids.aliceId,
      fileAccessUserId: ids.aliceId,
    }
  )
}

describe('File block content use', () => {
  it('stamps a file a workflow parses, and not one whose parse returns no content', async () => {
    const parsed = await upload(`parsed-${generateId()}.txt`, Buffer.from('notes'), 'text/plain')
    // A workbook with no cell content parses as degraded, which returns no content.
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([]), 'Empty')
    const broken = await upload(
      `empty-${generateId()}.xlsx`,
      XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    )
    expect((await parse(parsed)).status).toBe(200)
    const refused = await (await parse(broken)).json()
    expect(refused.success).toBe(false)
    expect(await isStamped(parsed.id)).toBe(true)
    expect(await isStamped(broken.id)).toBe(false)
  })

  it('stamps a file whose text a workflow reads', async () => {
    const source = await upload(`read-${generateId()}.txt`, Buffer.from('notes'), 'text/plain')
    await runOperation({ operation: 'content', fileInput: reference(source) })
    expect(await isStamped(source.id)).toBe(true)
  })

  it('stamps a generated document whose text a workflow reads, and the file it was compiled from', async () => {
    const input = await upload(`input-${generateId()}.txt`, Buffer.from('notes'), 'text/plain')
    const document = await upload(
      `report-${generateId()}.pdf`,
      Buffer.from(
        `const data = await getFileBase64(${JSON.stringify(input.id)}); pdf.addPage().drawText(data);`
      ),
      'text/x-pdflibjs'
    )
    await runOperation({ operation: 'content', fileInput: reference(document) })
    expect(await isStamped(document.id)).toBe(true)
    expect(await isStamped(input.id)).toBe(true)
  })

  it('does not stamp a file copied into a new one', async () => {
    const source = await upload(`copy-${generateId()}.txt`, Buffer.from('notes'), 'text/plain')
    await runOperation({
      operation: 'write',
      fileName: `copy-of-${generateId()}.txt`,
      fileInput: reference(source),
    })
    expect(await isStamped(source.id)).toBe(false)
  })

  it('does not stamp files zipped into an archive', async () => {
    const source = await upload(`zip-${generateId()}.txt`, Buffer.from('notes'), 'text/plain')
    await runOperation({ operation: 'compress', fileInput: reference(source) })
    expect(await isStamped(source.id)).toBe(false)
  })

  it('does not stamp an archive it extracts', async () => {
    const zip = new JSZip()
    zip.file('inside.txt', 'notes')
    const archive = await upload(
      `archive-${generateId()}.zip`,
      await zip.generateAsync({ type: 'nodebuffer' }),
      'application/zip'
    )
    await runOperation({ operation: 'decompress', fileInput: reference(archive) })
    expect(await isStamped(archive.id)).toBe(false)
  })
})
