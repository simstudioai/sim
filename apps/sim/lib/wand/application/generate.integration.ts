/**
 * What a wand call leaves in the usage ledger on real PostgreSQL, where an entry the ledger does
 * not admit is dropped without an error. The model provider is stubbed.
 */
import { db } from '@sim/db'
import {
  permissions,
  usageLog,
  user,
  userStats,
  workspace,
  workspaceBYOKKeys,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const { executeProviderRequest } = vi.hoisted(() => {
  process.env.BILLING_ENABLED = 'true'
  return { executeProviderRequest: vi.fn() }
})
vi.mock('@/providers', () => ({ executeProviderRequest }))

import { encryptSecret } from '@/lib/core/security/encryption'
import { generateWandInWorkspace } from '@/lib/wand/application/generate'

const userId = `wand-usage-${generateId()}`
const workspaceId = generateId()

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Wand usage',
    email: `${userId}@wand.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({ id: generateId(), userId })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Wand usage',
    ownerId: userId,
    billedAccountUserId: userId,
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
  const { encrypted } = await encryptSecret('sk-workspace')
  await db.insert(workspaceBYOKKeys).values({
    id: generateId(),
    workspaceId,
    providerId: 'openai',
    encryptedApiKey: encrypted,
  })
})

afterAll(async () => {
  await db.delete(usageLog).where(eq(usageLog.userId, userId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, userId))
})

it("keeps a call on the workspace's own key in the ledger, at no cost", async () => {
  executeProviderRequest.mockResolvedValue({
    content: 'amount > 100',
    model: 'gpt-6-luna',
    tokens: { input: 10, output: 5, total: 15 },
  })

  await generateWandInWorkspace.execute({
    principal: createSessionPrincipal({ userId }),
    input: {
      workspaceId,
      prompt: 'Filter to big orders',
      stream: false,
      history: [],
      wandContext: {},
      requestId: generateId(),
    },
  })

  expect(executeProviderRequest.mock.calls[0][1].apiKey).toBe('sk-workspace')
  const rows = await db.select().from(usageLog).where(eq(usageLog.userId, userId))
  expect(rows).toEqual([
    expect.objectContaining({
      source: 'wand',
      category: 'model_unbilled',
      description: 'gpt-6-luna',
      cost: '0',
      workspaceId,
      metadata: { inputTokens: 10, outputTokens: 5 },
    }),
  ])
})
