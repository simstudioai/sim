/**
 * A delegated caller scoped to one workspace must not send another workspace's file to an image
 * provider as a reference, even when the person behind the delegation belongs to both. Exercises
 * the real image tool handler, application authorization, file metadata and local storage
 * against Postgres; only the provider request is stubbed.
 */
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { db } from '@sim/db'
import {
  auditLog,
  organization,
  permissions,
  user,
  workspace,
  workspaceFiles,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDelegatedPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({ root: '' }))
const provider = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return storage.root
  },
}))
vi.mock('@/lib/core/network/outbound-fetch.server', () => ({ outboundFetch: provider.fetch }))

import {
  type ContentDeliveryGate,
  observeContentDelivery,
} from '@/lib/core/application/content-delivery'
import { executeImageTool } from '@/lib/internal/image/execute-tool'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import { uploadWorkspaceFile } from '@/lib/uploads/contexts/workspace/file-manager'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)
const CLEAN = { status: 'exact', entries: [] } as const

const ids = createKnowledgeAclFixtureIds()
const otherWorkspaceId = generateId()

/** Alice's reference image in a workspace she belongs to, as a block passes it on. */
async function referenceIn(workspaceId: string) {
  const file = await uploadWorkspaceFile(
    workspaceId,
    ids.aliceId,
    PNG,
    `reference-${generateId()}.png`,
    'image/png',
    { secretProvenance: CLEAN, notifyWorkspaceChange: false }
  )
  return {
    id: file.id,
    name: file.name,
    url: file.url,
    key: file.key,
    size: file.size,
    type: 'image/png',
    context: 'workspace' as const,
  }
}

const ADMIT_ALL: ContentDeliveryGate = {
  async admit(sources) {
    return sources.map(() => true)
  },
}

/**
 * Runs `image_generate` as a chat delegation scoped to the fixture's first workspace, under an
 * admitting content gate as Chat's tool executor installs around every tool call.
 */
async function generateWith(reference: Awaited<ReturnType<typeof referenceIn>>) {
  const principal = createDelegatedPrincipal({
    subjectUserId: ids.aliceId,
    workspaceId: ids.workspaceId,
    audience: 'sim:tool-execution',
    resourceScope: { chatId: generateId() },
  })
  return observeContentDelivery(ADMIT_ALL, () =>
    executeImageTool({
      toolId: 'image_generate',
      input: {
        provider: 'openai',
        apiKey: 'test-openai-key',
        model: 'gpt-image-2',
        prompt: 'put this logo on a mug',
        referenceImages: [reference],
      },
      headers: new Headers(),
      requestId: generateId(),
      context: {
        workflowId: '',
        workspaceId: ids.workspaceId,
        userId: ids.aliceId,
        callerPrincipal: principal,
      },
    })
  )
}

beforeAll(async () => {
  storage.root = mkdtempSync(path.join(tmpdir(), 'sim-image-reference-access-'))
  await seedKnowledgeAclFixture(ids)
  await insertWorkspaceFixture(db, {
    id: otherWorkspaceId,
    organizationId: ids.organizationId,
    name: 'Second workspace of the same person',
    ownerId: ids.aliceId,
    billedAccountUserId: ids.aliceId,
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: ids.aliceId,
    entityType: 'workspace',
    entityId: otherWorkspaceId,
    permissionType: 'admin',
  })
})

beforeEach(() => {
  provider.fetch.mockReset()
  provider.fetch.mockResolvedValue(Response.json({ data: [{ b64_json: PNG.toString('base64') }] }))
})

afterAll(async () => {
  try {
    const workspaceIds = [ids.workspaceId, otherWorkspaceId]
    await db.delete(auditLog).where(inArray(auditLog.workspaceId, workspaceIds))
    await db.delete(workspaceFiles).where(inArray(workspaceFiles.userId, [ids.aliceId, ids.bobId]))
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
    await db.delete(organization).where(eq(organization.id, ids.organizationId))
    await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
    await rm(storage.root, { recursive: true, force: true })
  } finally {
    await db.$client.end()
  }
})

describe('image_generate reference images from a delegated caller', () => {
  it('refuses a file from another workspace the same person belongs to', async () => {
    const response = await generateWith(await referenceIn(otherWorkspaceId))

    expect(response.status).toBe(404)
    expect(provider.fetch).not.toHaveBeenCalled()
  })

  it('sends a file from the delegated workspace to the provider', async () => {
    const response = await generateWith(await referenceIn(ids.workspaceId))

    expect(response.status).toBe(200)
    const [url, init] = provider.fetch.mock.calls[0]
    expect(String(url)).toBe('https://api.openai.com/v1/images/edits')
    expect(JSON.parse(String(init.body)).images).toEqual([
      { image_url: `data:image/png;base64,${PNG.toString('base64')}` },
    ])
  })
})
