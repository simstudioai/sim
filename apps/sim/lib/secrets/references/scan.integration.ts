/**
 * The secret-reference scan against real PostgreSQL once typed secrets are sealed (SIM-1392): a
 * reference inside a literal secret (`Bearer {{KEY}}`) is sealed with it, so no text match on the
 * stored row can see it, yet the scan must still report the block using the secret.
 */
import { db } from '@sim/db'
import { mcpServers, user, workflow, workflowBlocks, workspace } from '@sim/db/schema'
import { SEALED_JSON_CONTEXT } from '@sim/db/sealed-json'
import { readEncryptionKey } from '@sim/db/sealed-text'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { seal } from '@sim/security/encryption'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { scanSecretReferences } from '@/lib/secrets/references/scan'

const owner = `secret-scan-owner-${generateId()}`
const workspaceId = generateId()
const workflowId = generateId()

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: owner,
    name: 'Secret Scan',
    email: `${owner}@secret-scan.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Secret Scan',
    ownerId: owner,
    billedAccountUserId: owner,
  })
  await db.insert(workflow).values({
    id: workflowId,
    userId: owner,
    workspaceId,
    name: 'Uses a secret',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, owner))
})

beforeEach(async () => {
  await db.delete(workflowBlocks).where(eq(workflowBlocks.workflowId, workflowId))
  await db.delete(mcpServers).where(eq(mcpServers.workspaceId, workspaceId))
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('scanning for a secret referenced inside a sealed field', () => {
  it('reports the block whose sealed key names the secret', async () => {
    const blockId = generateId()
    await db.insert(workflowBlocks).values({
      id: blockId,
      workflowId,
      type: 'openai',
      name: 'OpenAI',
      positionX: '0',
      positionY: '0',
      subBlocks: {
        apiKey: { id: 'apiKey', type: 'short-input', value: 'Bearer {{OPENAI_SECRET}}' },
      },
    })
    const [stored] = await db.execute<{ text: string }>(
      sql`SELECT sub_blocks::text AS text FROM workflow_blocks WHERE id = ${blockId}`
    )
    expect(stored.text).not.toContain('OPENAI_SECRET')

    const scan = await scanSecretReferences({ workspaceId, name: 'OPENAI_SECRET' })

    expect(scan.workflows.map((entry) => entry.workflowId)).toEqual([workflowId])
  })

  it('reports nothing for a sealed field that names another secret', async () => {
    await db.insert(workflowBlocks).values({
      id: generateId(),
      workflowId,
      type: 'openai',
      name: 'OpenAI',
      positionX: '0',
      positionY: '0',
      subBlocks: {
        apiKey: { id: 'apiKey', type: 'short-input', value: 'Bearer {{OTHER_SECRET}}' },
      },
    })

    const scan = await scanSecretReferences({ workspaceId, name: 'OPENAI_SECRET' })

    expect(scan.workflows).toEqual([])
  })

  const sealedHeader = (value: string) =>
    seal(JSON.stringify(value), readEncryptionKey(), SEALED_JSON_CONTEXT)

  it('reports only the MCP server whose sealed header names the secret', async () => {
    const naming = generateId()
    await db.insert(mcpServers).values(
      [
        { id: naming, header: 'Bearer {{OPENAI_SECRET}}' },
        { id: generateId(), header: 'Bearer {{OTHER_SECRET}}' },
      ].map(({ id, header }) => ({
        id,
        workspaceId,
        name: id,
        transport: 'http',
        headers: { Authorization: sealedHeader(header) },
      }))
    )

    const scan = await scanSecretReferences({ workspaceId, name: 'OPENAI_SECRET' })

    expect(scan.resources).toEqual([
      { id: naming, kind: 'mcp-server', name: naming, field: 'header: Authorization' },
    ])
  })

  it('keeps a server that names the secret in its URL ahead of a full cap of sealed ones', async () => {
    const naming = generateId()
    const sealedServers = Array.from({ length: 201 }, (_, index) => ({
      id: generateId(),
      workspaceId,
      name: `a-${index}`,
      transport: 'http',
      headers: { Authorization: sealedHeader('unrelated') },
    }))
    await db.insert(mcpServers).values([
      ...sealedServers,
      {
        id: naming,
        workspaceId,
        name: 'z-names-the-secret',
        transport: 'http',
        url: 'https://mcp.test/{{OPENAI_SECRET}}',
      },
    ])

    const scan = await scanSecretReferences({ workspaceId, name: 'OPENAI_SECRET' })

    expect(scan.resources.map((resource) => resource.id)).toEqual([naming])
  })

  const envelopeShaped = `enc:v1:${'0'.repeat(8)}:${'0'.repeat(24)}::${'0'.repeat(32)}`

  it.each([
    ['only start like an envelope', 'enc:v1:not-an-envelope'],
    ['quote an envelope-shaped value', `"${envelopeShaped}`],
  ])('reads a sealed server behind a full cap of headers that %s', async (_, header) => {
    const naming = generateId()
    // Stored as plaintext, as rows written before headers were sealed: a write now seals them.
    const lookalikeHeaders = JSON.stringify({ Authorization: header })
    await db.execute(sql`
      INSERT INTO mcp_servers (id, workspace_id, name, transport, headers)
      SELECT gen_random_uuid()::text, ${workspaceId}, 'a-' || n, 'http', ${lookalikeHeaders}::text::json
      FROM generate_series(1, 201) AS n`)
    await db.insert(mcpServers).values({
      id: naming,
      workspaceId,
      name: 'z-sealed',
      transport: 'http',
      headers: { Authorization: sealedHeader('Bearer {{OPENAI_SECRET}}') },
    })

    const scan = await scanSecretReferences({ workspaceId, name: 'OPENAI_SECRET' })

    expect(scan.resources.map((resource) => resource.id)).toEqual([naming])
  })
})
