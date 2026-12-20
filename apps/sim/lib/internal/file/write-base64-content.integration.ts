/**
 * A function block can build a binary file, such as a .docx, and hand its bytes to File write as
 * base64. The write must store exactly those bytes, refuse base64 it cannot decode exactly, stay
 * within the tool request limit, and leave text writes as they were. Builds each request with the
 * File write tool's own input mapping and runs the real handler, application authorization,
 * metadata and local storage against Postgres.
 */
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { db } from '@sim/db'
import { auditLog, organization, user, workspace, workspaceFiles } from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { sha256Hex } from '@sim/security/hash'
import { createDelegatedPrincipal } from '@sim/testing/factories/principal.factory'
import { setUploadDirServer, uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)

import { executeFileTool } from '@/lib/internal/file/execute-tool'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { buildDocxFromContent } from '@/lib/microsoft-word/document.server'
import { getWorkspaceFileByName } from '@/lib/uploads/contexts/workspace/file-manager'
import { downloadFile } from '@/lib/uploads/core/storage-service'
import { executeTool } from '@/tools'
import { fileWriteTool } from '@/tools/file/write'

const DOCX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

const ids = createKnowledgeAclFixtureIds()
const uploadRoot = mkdtempSync(path.join(tmpdir(), 'sim-write-base64-content-'))

/** A File write as a workflow block runs it, from the tool's own params. */
async function write(params: Parameters<typeof fileWriteTool.operation.input>[0]) {
  const principal = createDelegatedPrincipal({
    subjectUserId: ids.aliceId,
    workspaceId: ids.workspaceId,
    audience: 'sim:tool-execution',
    resourceScope: { chatId: generateId() },
  })
  const response = await executeFileTool({
    toolId: 'file_write',
    input: fileWriteTool.operation.input({ ...params, workspaceId: ids.workspaceId }),
    headers: new Headers(),
    requestId: generateId(),
    context: {
      workflowId: '',
      workspaceId: ids.workspaceId,
      userId: ids.aliceId,
      callerPrincipal: principal,
    },
  })
  return { status: response.status, body: await response.json() }
}

async function storedBytes(fileName: string) {
  const file = await getWorkspaceFileByName(ids.workspaceId, fileName)
  if (!file) throw new Error(`${fileName} was not stored`)
  return { file, bytes: await downloadFile({ key: file.key, context: 'workspace' }) }
}

beforeAll(async () => {
  setUploadDirServer(uploadRoot)
  await seedKnowledgeAclFixture(ids)
})

afterAll(async () => {
  try {
    await db.delete(auditLog).where(eq(auditLog.workspaceId, ids.workspaceId))
    await db.delete(workspaceFiles).where(inArray(workspaceFiles.userId, [ids.aliceId, ids.bobId]))
    await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
    await db.delete(organization).where(eq(organization.id, ids.organizationId))
    await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
    await rm(uploadRoot, { recursive: true, force: true })
  } finally {
    await db.$client.end()
  }
})

describe('a File write of base64 content', () => {
  it('stores a .docx byte for byte, as a Word document', async () => {
    const docx = await buildDocxFromContent('Section 4.2 is replaced in full.')
    const fileName = `review-${generateId()}.docx`

    const result = await write({ fileName, content: docx.toString('base64'), encoding: 'base64' })

    expect(result.status).toBe(200)
    const { file, bytes } = await storedBytes(fileName)
    expect(sha256Hex(bytes)).toBe(sha256Hex(docx))
    expect(file.size).toBe(docx.length)
    expect(file.type).toBe(DOCX_MIME_TYPE)
  })

  it('replaces an existing .docx byte for byte when overwrite is on', async () => {
    const fileName = `review-${generateId()}.docx`
    const first = await buildDocxFromContent('First draft.')
    const second = await buildDocxFromContent('Second draft, with tracked changes accepted.')
    await write({ fileName, content: first.toString('base64'), encoding: 'base64' })
    const original = await getWorkspaceFileByName(ids.workspaceId, fileName)

    const result = await write({
      fileName,
      content: second.toString('base64'),
      encoding: 'base64',
      overwrite: true,
    })

    expect(result.status).toBe(200)
    const { file, bytes } = await storedBytes(fileName)
    expect(file.id).toBe(original?.id)
    expect(sha256Hex(bytes)).toBe(sha256Hex(second))
  })

  it('refuses a base64 data: URL, which the storage decoder would store as different bytes', async () => {
    const fileName = `review-${generateId()}.docx`
    const content = `data:${DOCX_MIME_TYPE};base64,UEsDBA==`

    const result = await write({ fileName, content, encoding: 'base64' })

    expect(result.status).toBe(400)
    expect(result.body.details).toEqual([
      expect.objectContaining({ path: ['content'], message: expect.stringContaining('base64') }),
    ])
    expect(await getWorkspaceFileByName(ids.workspaceId, fileName)).toBeNull()
  })

  it('refuses a file over the tool request limit before it reaches storage', async () => {
    const fileName = `review-${generateId()}.docx`
    const context = { workspaceId: ids.workspaceId, userId: ids.aliceId, workflowId: '' }

    const result = await executeTool(
      'file_write',
      {
        fileName,
        content: Buffer.alloc(8 * 1024 * 1024).toString('base64'),
        encoding: 'base64',
        _context: context,
      },
      { operationContext: context }
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('Request body size limit exceeded')
    expect(await getWorkspaceFileByName(ids.workspaceId, fileName)).toBeNull()
  })
})

describe('a File write of text content', () => {
  it.each([undefined, 'utf-8' as const])(
    'stores text that happens to be valid base64 as written, with encoding %s',
    async (encoding) => {
      const fileName = `note-${generateId()}.txt`

      const result = await write({ fileName, content: 'UEsDBA==', encoding })

      expect(result.status).toBe(200)
      const { file, bytes } = await storedBytes(fileName)
      expect(bytes.toString('utf8')).toBe('UEsDBA==')
      expect(file.type).toBe('text/plain')
    }
  )
})
