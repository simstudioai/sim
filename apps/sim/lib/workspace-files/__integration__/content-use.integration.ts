/**
 * Workspace file use against real PostgreSQL and local storage: a download, a text read, a grep
 * match and an execution read by storage key stamp `workspace_file_last_used`; a grep that reads a
 * file without matching it, a listing, a filename search and a metadata read do not.
 */
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { db } from '@sim/db'
import { permissions, user, userStats, workspace, workspaceFileLastUsed } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createLogger } from '@sim/logger'
import {
  createDelegatedPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { setUploadDirServer, uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'

vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)

import { flushContentUse } from '@/lib/content-use/record'
import { observeContentDelivery } from '@/lib/core/application'
import { universalGrepCommand } from '@/lib/mothership/agent-cli/engines/universal-grep'
import { createFileReadTransport } from '@/lib/mothership/agent-cli/file-read-transport'
import type { AgentCliRuntime } from '@/lib/mothership/agent-cli/types'
import { createRegistryContentGate } from '@/lib/mothership/content-delivery/registry-gate'
import { NO_SECRET_AUTHORITY } from '@/lib/mothership/secret-mount-policy'
import { uploadWorkspaceFile } from '@/lib/uploads/contexts/workspace/file-manager'
import { downloadFileFromStorage } from '@/lib/uploads/utils/file.server'
import { downloadWorkspaceFileStream } from '@/lib/workspace-files/application/download-workspace-file'
import { downloadWorkspaceFileItems } from '@/lib/workspace-files/application/download-workspace-file-items'
import {
  listAllWorkspaceFiles,
  queryWorkspaceFilePage,
  searchWorkspaceFiles,
} from '@/lib/workspace-files/application/list-workspace-files'
import { readWorkspaceFileArtifact } from '@/lib/workspace-files/application/read-workspace-file-artifact'
import { readWorkspaceFileContentRecord } from '@/lib/workspace-files/application/read-workspace-file-record'
import { readWorkspaceFileText } from '@/lib/workspace-files/application/read-workspace-file-text'
import { readWorkspaceInlineFile } from '@/lib/workspace-files/application/read-workspace-inline-file'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const uploadRoot = mkdtempSync(join(tmpdir(), 'sim-content-use-test-'))
setUploadDirServer(uploadRoot)
const logger = createLogger('ContentUseIntegration')
const ownerId = generateId()
const workspaceId = generateId()
const principal = createSessionPrincipal({ userId: ownerId })

const seeded = (async () => {
  await db.insert(user).values({
    id: ownerId,
    name: 'Content use fixture',
    email: `${ownerId}@content-use.invalid`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(userStats).values({ id: generateId(), userId: ownerId })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    ownerId,
    billedAccountUserId: ownerId,
    name: 'Content use',
    workspaceMode: 'personal',
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: ownerId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
})()

async function seedFile(text = 'plain notes') {
  await seeded
  return uploadWorkspaceFile(
    workspaceId,
    ownerId,
    Buffer.from(text),
    `${generateId()}.txt`,
    'text/plain',
    { notifyWorkspaceChange: false }
  )
}

/** A generated PDF whose render reads another file and writes its bytes, base64, into the document. */
async function seedGeneratedDocument(inputText: string) {
  await seeded
  const input = await uploadWorkspaceFile(
    workspaceId,
    ownerId,
    Buffer.from(inputText),
    `${generateId()}.txt`,
    'text/plain',
    { notifyWorkspaceChange: false }
  )
  const document = await uploadWorkspaceFile(
    workspaceId,
    ownerId,
    Buffer.from(
      `const data = await getFileBase64(${JSON.stringify(input.id)}); pdf.addPage().drawText(data);`
    ),
    `${generateId()}.pdf`,
    'text/x-pdflibjs',
    { notifyWorkspaceChange: false }
  )
  return { document, input }
}

async function lastUsedAt(fileId: string) {
  await flushContentUse()
  const [row] = await db
    .select({ lastUsedAt: workspaceFileLastUsed.lastUsedAt })
    .from(workspaceFileLastUsed)
    .where(eq(workspaceFileLastUsed.fileId, fileId))
  return row?.lastUsedAt ?? null
}

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(inArray(user.id, [ownerId]))
  await rm(uploadRoot, { recursive: true, force: true })
})

describe('workspace file use', () => {
  it('stamps a file when it is downloaded', async () => {
    const file = await seedFile()
    const result = await downloadWorkspaceFileStream.execute({
      principal,
      input: { fileId: file.id },
    })
    await result.stream.cancel()
    expect(await lastUsedAt(file.id)).toBeInstanceOf(Date)
  })

  it('does not stamp a download its final content admission refuses', async () => {
    const file = await seedFile()
    let admissions = 0
    await expect(
      observeContentDelivery(
        {
          // The first admission, before the bytes are read, passes; the final one refuses.
          async admit(sources) {
            admissions += 1
            return sources.map(() => admissions === 1)
          },
        },
        () =>
          downloadWorkspaceFileStream.execute({
            principal: createDelegatedPrincipal({
              subjectUserId: ownerId,
              workspaceId,
              audience: 'sim:workspace-files',
            }),
            input: { fileId: file.id },
          })
      )
    ).rejects.toThrow()
    expect(admissions).toBeGreaterThan(1)
    expect(await lastUsedAt(file.id)).toBeNull()
  })

  it('stamps an image a document embeds when it is shown', async () => {
    const image = await seedFile()
    const result = await readWorkspaceInlineFile.execute({
      principal,
      input: { workspaceId, fileId: image.id },
    })
    await result.stream.cancel()
    expect(await lastUsedAt(image.id)).toBeInstanceOf(Date)
  })

  describe('a generated document and the file it reads', () => {
    async function seedPage() {
      await seeded
      const image = await uploadWorkspaceFile(
        workspaceId,
        ownerId,
        Buffer.from('input bytes'),
        `${generateId()}.txt`,
        'text/plain',
        { notifyWorkspaceChange: false }
      )
      // A generated PDF whose render reads the other file, as a contributor.
      const page = await uploadWorkspaceFile(
        workspaceId,
        ownerId,
        Buffer.from(
          `const data = await getFileBase64(${JSON.stringify(image.id)}); pdf.addPage().drawText(data);`
        ),
        `${generateId()}.pdf`,
        'text/x-pdflibjs',
        { notifyWorkspaceChange: false }
      )
      return { page, image }
    }

    it('stamps both when the document is downloaded', async () => {
      const { page, image } = await seedPage()
      const result = await downloadWorkspaceFileStream.execute({
        principal,
        input: { fileId: page.id },
      })
      await result.stream.cancel()
      expect(await lastUsedAt(page.id)).toBeInstanceOf(Date)
      expect(await lastUsedAt(image.id)).toBeInstanceOf(Date)
    })

    it('stamps both when the document is zipped for download', async () => {
      const { page, image } = await seedPage()
      await downloadWorkspaceFileItems.execute({
        principal,
        input: { workspaceId, fileIds: [page.id], folderIds: [] },
      })
      expect(await lastUsedAt(page.id)).toBeInstanceOf(Date)
      expect(await lastUsedAt(image.id)).toBeInstanceOf(Date)
    })

    it('stamps both when the rendered document is read', async () => {
      const { page, image } = await seedPage()
      await readWorkspaceFileArtifact.execute({
        principal,
        input: { workspaceId, reference: page.id, maxBytes: 1_000_000 },
      })
      expect(await lastUsedAt(page.id)).toBeInstanceOf(Date)
      expect(await lastUsedAt(image.id)).toBeInstanceOf(Date)
    })
  })

  it('stamps a page and the image it embeds when the rendered page is read', async () => {
    const image = await seedFile()
    const page = await uploadWorkspaceFile(
      workspaceId,
      ownerId,
      Buffer.from(`---\ntitle: Design\n---\n\n![Diagram](sim:file/${image.id})`),
      `${generateId()}.html`,
      'text/x-sim-page',
      { notifyWorkspaceChange: false }
    )
    await readWorkspaceFileArtifact.execute({
      principal,
      input: { workspaceId, reference: page.id, maxBytes: 1_000_000 },
    })
    expect(await lastUsedAt(page.id)).toBeInstanceOf(Date)
    expect(await lastUsedAt(image.id)).toBeInstanceOf(Date)
  })

  it('does not stamp a text read that returns only a placeholder', async () => {
    await seeded
    // A workbook with no cell content extracts as degraded: a placeholder, not content.
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([]), 'Empty')
    const blank = await uploadWorkspaceFile(
      workspaceId,
      ownerId,
      XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
      `${generateId()}.xlsx`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      { notifyWorkspaceChange: false }
    )
    const result = await readWorkspaceFileText.execute({
      principal,
      input: { workspaceId, reference: blank.id },
    })
    expect(result.degraded).toBe(true)
    expect(await lastUsedAt(blank.id)).toBeNull()
  })

  it('stamps a file when its text is read', async () => {
    const file = await seedFile()
    const result = await readWorkspaceFileText.execute({
      principal,
      input: { workspaceId, reference: file.id },
    })
    expect(result.text).toBe('plain notes')
    expect(await lastUsedAt(file.id)).toBeInstanceOf(Date)
  })

  /** Runs a Chat grep over these files: the listing is a stub, each text read the real transport. */
  async function chatGrep(
    pattern: string,
    files: readonly { id: string; name: string; type: string }[]
  ) {
    const listing = files.map((file) => ({
      id: file.id,
      name: file.name,
      type: file.type,
      folderPath: '/',
    }))
    const transport = createFileReadTransport({
      endpoint: 'https://sim.test',
      transport: async () => Response.json({ data: listing, nextCursor: null }),
      invocation: { userId: ownerId, workspaceId, secretAuthority: NO_SECRET_AUTHORITY },
    })
    const runtime = {
      workspaceId,
      userId: ownerId,
      client: {
        async request<T>(requestPath: string, options?: { query?: Record<string, string> }) {
          const url = new URL(`https://sim.test${requestPath}`)
          for (const [key, value] of Object.entries(options?.query ?? {}))
            url.searchParams.set(key, value)
          // Chat reads run under the registry gate the agent CLI transport installs.
          const response = await observeContentDelivery(
            createRegistryContentGate({
              registry: new ResolvedSecretTraceRegistry([], { userId: ownerId, workspaceId }),
              actorUserId: ownerId,
              workspaceId,
            }),
            () => transport(url.toString())
          )
          if (!response.ok) throw new Error(await response.text())
          return (await response.json()) as T
        },
      },
    } satisfies AgentCliRuntime
    return universalGrepCommand.execute([pattern], runtime, { scope: 'files' })
  }

  it('stamps only the files a Chat grep returns matching lines from', async () => {
    const matched = await seedFile('needle in here')
    const scanned = await seedFile('nothing to see')
    const result = await chatGrep('needle', [matched, scanned])
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('needle in here')
    expect(await lastUsedAt(matched.id)).toBeInstanceOf(Date)
    expect(await lastUsedAt(scanned.id)).toBeNull()
  })

  it('stamps a generated document a Chat grep matches and its input, and neither for a miss', async () => {
    const matched = await seedGeneratedDocument('needle input')
    const missed = await seedGeneratedDocument('other input')
    // The documents carry their inputs base64-encoded; this is 'needle input'.
    const result = await chatGrep('bmVlZGxlIGlu', [matched.document, missed.document])
    expect(result).toMatchObject({ stderr: '' })
    expect(result.stdout).toContain('bmVlZGxlIGlu')
    expect(await lastUsedAt(matched.document.id)).toBeInstanceOf(Date)
    expect(await lastUsedAt(matched.input.id)).toBeInstanceOf(Date)
    expect(await lastUsedAt(missed.document.id)).toBeNull()
    expect(await lastUsedAt(missed.input.id)).toBeNull()
  })

  it('stamps a file an execution reads by storage key', async () => {
    const file = await seedFile()
    const buffer = await downloadFileFromStorage(
      {
        id: generateId(),
        name: file.name,
        url: file.path,
        size: file.size,
        type: file.type,
        key: file.key,
        context: 'workspace',
      },
      generateId(),
      logger,
      { maxBytes: 1024 }
    )
    expect(buffer.toString()).toBe('plain notes')
    expect(await lastUsedAt(file.id)).toBeInstanceOf(Date)
  })

  it('shows lastUsedAt on the file list once a file is used', async () => {
    const file = await seedFile()
    await readWorkspaceFileText.execute({ principal, input: { workspaceId, reference: file.id } })
    const stamped = await lastUsedAt(file.id)
    expect(stamped).toBeInstanceOf(Date)
    const listed = await listAllWorkspaceFiles.execute({
      principal,
      input: { workspaceId, scope: 'active' },
    })
    expect(listed.files.find((entry) => entry.id === file.id)?.lastUsedAt).toEqual(stamped)
    for (const sortBy of ['name', 'type', 'owner'] as const) {
      const page = await queryWorkspaceFilePage.execute({
        principal,
        input: { workspaceId, fileId: file.id, sortBy, sortOrder: 'asc', limit: 10 },
      })
      expect(page.files.map((entry) => entry.lastUsedAt)).toEqual([stamped])
    }
    const read = await readWorkspaceFileContentRecord.execute({
      principal,
      input: { fileId: file.id, assertedWorkspaceId: workspaceId },
    })
    expect(read.file.lastUsedAt).toEqual(stamped)
  })

  it('stamps nothing for a listing, a filename search, or a metadata read', async () => {
    const file = await seedFile()
    const listed = await listAllWorkspaceFiles.execute({
      principal,
      input: { workspaceId, scope: 'active' },
    })
    expect(listed.files.map((entry) => entry.id)).toContain(file.id)
    const found = await searchWorkspaceFiles.execute({
      principal,
      input: { workspaceId, query: file.name, recursive: true, limit: 10 },
    })
    expect(found.files.map((entry) => entry.id)).toEqual([file.id])
    await readWorkspaceFileContentRecord.execute({
      principal,
      input: { fileId: file.id, assertedWorkspaceId: workspaceId },
    })
    expect(await lastUsedAt(file.id)).toBeNull()
  })
})
