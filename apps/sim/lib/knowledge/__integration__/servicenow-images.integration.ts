/**
 * The real ServiceNow connector through real sync workers, PostgreSQL, file storage, indexing and
 * reconciliation. The instance answers from memory, and the vision extraction and embeddings are
 * synthetic, so no request leaves the process.
 */
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { db } from '@sim/db'
import {
  document,
  embedding,
  knowledgeConnector,
  organization,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { and, eq, inArray, isNull, like } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

interface InstanceArticle {
  title: string
  category: string
  updatedOn: string
  images: string[]
}

const fixture = vi.hoisted(() => ({
  storageRoot: '',
  extractions: [] as string[],
  /** Each chunk gets its own one-hot vector, so the shared HNSW graph sees no duplicates. */
  nextVector: 0,
}))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return fixture.storageRoot
  },
}))
vi.mock('@/lib/embeddings', async () => ({
  ...(await import('@/lib/embeddings/client')),
  assertKnowledgeEmbeddingCapacity: async () => {},
  embedKnowledge: async (texts: string[]) => ({
    embeddings: texts.map(() => {
      const vector = Array<number>(1536).fill(0)
      vector[fixture.nextVector++ % 512] = 1
      return vector
    }),
    totalTokens: texts.length,
    billableTokens: 0,
    isBYOK: true,
    modelName: 'text-embedding-3-small',
    pricingId: 'text-embedding-3-small',
  }),
}))
vi.mock('@/lib/knowledge/documents/image-extraction', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/knowledge/documents/image-extraction')>()),
  extractImageText: async (input: { source: Buffer }) => {
    fixture.extractions.push(input.source.toString())
    return { decorative: false, renderedText: `Screenshot of ${input.source.toString()}` }
  },
}))

import { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import { env } from '@/lib/core/config/env'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import * as connectorTokens from '@/lib/knowledge/connectors/access-token'
import { executeSync } from '@/lib/knowledge/connectors/sync-engine'

const INSTANCE_URL = 'https://fixture.service-now.com'
const VPN_ARTICLE = 'a'.repeat(32)
const PRINTER_ARTICLE = 'b'.repeat(32)
const LOGIN_IMAGE = 'c'.repeat(32)
const TRAY_IMAGE = 'd'.repeat(32)
const MENU_IMAGE = 'e'.repeat(32)
const imageId = (articleId: string, attachmentId: string) => `image:${articleId}:${attachmentId}`

const instance = {
  articles: new Map<string, InstanceArticle>(),
  /** Attachment id to the bytes of its file, which also stand in for its content hash. */
  files: new Map<string, string>(),
  refuseListing: false,
  refuseFiles: new Set<string>(),
}

const field = (value: string) => ({ value, display_value: value })
const articleRow = (id: string, article: InstanceArticle) => ({
  sys_id: field(id),
  short_description: field(article.title),
  workflow_state: field('published'),
  kb_category: field(article.category),
  sys_updated_on: field(article.updatedOn),
  text: field(
    `<p>Steps for ${article.title}.</p>${article.images
      .map((image) => `<img src="/sys_attachment.do?sys_id&#61;${image}">`)
      .join('')}`
  ),
})
const attachmentRow = (id: string) => ({
  sys_id: id,
  sys_updated_on: '2026-01-01 00:00:00',
  table_name: 'kb_knowledge',
  file_name: 'Pasted image.png',
  content_type: 'image/png',
  size_bytes: '40000',
  hash: instance.files.get(id),
})

async function serveInstance(input: string | URL | Request): Promise<Response> {
  const url = new URL(String(input))
  if (url.origin !== INSTANCE_URL) throw new Error('Unexpected outbound request in the fixture')
  const [, , , resource, first, second] = url.pathname.split('/')
  if (resource === 'table') {
    const article = second && instance.articles.get(second)
    if (second) {
      return article
        ? Response.json({ result: articleRow(second, article) })
        : new Response(null, { status: 404 })
    }
    const rows = [...instance.articles]
      .sort(([, a], [, b]) => (a.updatedOn < b.updatedOn ? 1 : -1))
      .slice(Number(url.searchParams.get('sysparm_offset')))
      .map(([id, row]) => articleRow(id, row))
    return Response.json(
      { result: rows },
      { headers: { 'X-Total-Count': String(instance.articles.size) } }
    )
  }
  if (!first) {
    if (instance.refuseListing) return new Response('denied', { status: 403 })
    const wanted = (url.searchParams.get('sysparm_query') ?? '').replace('sys_idIN', '').split(',')
    return Response.json({
      result: wanted.filter((id) => instance.files.has(id)).map(attachmentRow),
    })
  }
  const file = instance.files.get(first)
  if (file === undefined) return new Response(null, { status: 404 })
  return instance.refuseFiles.has(first)
    ? new Response('denied', { status: 403 })
    : new Response(file)
}

describe('ServiceNow article images through sync, indexing and reconciliation', () => {
  const ids = createKnowledgeAclFixtureIds()
  let billing: Awaited<ReturnType<typeof resolveBillingAttribution>>
  const priorGeminiKey = env.GEMINI_API_KEY

  const sync = () => executeSync(ids.connectorId, { billingAttribution: billing })

  async function documents() {
    const rows = await db
      .select()
      .from(document)
      .where(and(eq(document.connectorId, ids.connectorId), isNull(document.deletedAt)))
    return new Map(rows.map((row) => [row.externalId, row]))
  }
  /** Indexing runs in-process after a sync hands its documents over. */
  async function indexed(externalId: string) {
    await expect
      .poll(async () => (await documents()).get(externalId)?.processingStatus, { timeout: 45_000 })
      .toBe('completed')
    const row = (await documents()).get(externalId)
    if (!row) throw new Error(`${externalId} is not indexed`)
    return row
  }

  beforeAll(async () => {
    fixture.storageRoot = mkdtempSync(path.join(tmpdir(), 'sim-servicenow-images-'))
    await seedKnowledgeAclFixture(ids)
    billing = await resolveBillingAttribution({
      actorUserId: ids.aliceId,
      workspaceId: ids.workspaceId,
    })
    vi.spyOn(connectorTokens, 'resolveConnectorAccessToken').mockResolvedValue({
      accessToken: 'fixture-password',
    } as Awaited<ReturnType<typeof connectorTokens.resolveConnectorAccessToken>>)
    vi.stubGlobal('fetch', serveInstance)
  })
  beforeEach(async () => {
    Object.assign(env, { GEMINI_API_KEY: 'fixture-gemini-key' })
    fixture.extractions.length = 0
    instance.refuseListing = false
    instance.refuseFiles.clear()
    instance.files = new Map([
      [LOGIN_IMAGE, 'login screen'],
      [TRAY_IMAGE, 'paper tray'],
      [MENU_IMAGE, 'settings menu'],
    ])
    instance.articles = new Map([
      [
        VPN_ARTICLE,
        {
          title: 'Set up VPN',
          category: 'Network',
          updatedOn: '2026-01-02 00:00:00',
          images: [LOGIN_IMAGE],
        },
      ],
      [
        PRINTER_ARTICLE,
        {
          title: 'Clear a paper jam',
          category: 'Printing',
          updatedOn: '2026-01-01 00:00:00',
          images: [TRAY_IMAGE],
        },
      ],
    ])
    await db.delete(document).where(eq(document.connectorId, ids.connectorId))
    await db
      .update(knowledgeConnector)
      .set({
        connectorType: 'servicenow',
        credentialId: null,
        /** Never decrypted: the token resolver above answers for it. */
        encryptedApiKey: 'fixture',
        sourceConfig: {
          instanceUrl: INSTANCE_URL,
          username: 'svc',
          contentType: 'kb_knowledge',
          imageAttachments: 'semantic',
          tagSlotMapping: { category: 'tag1' },
        },
        accessMode: 'workspace',
        status: 'active',
        syncLockToken: null,
        listingCheckpoint: null,
      })
      .where(eq(knowledgeConnector.id, ids.connectorId))
  })
  /** Indexing outlives the sync that started it, and must not meet the next test's clean-up. */
  afterEach(async () => {
    await expect
      .poll(
        async () =>
          [...(await documents()).values()].filter(
            (row) => row.processingStatus === 'pending' || row.processingStatus === 'processing'
          ),
        { timeout: 45_000 }
      )
      .toEqual([])
  }, 60_000)
  afterAll(async () => {
    Object.assign(env, { GEMINI_API_KEY: priorGeminiKey })
    await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
    await db.delete(organization).where(eq(organization.id, ids.organizationId))
    await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
    await rm(fixture.storageRoot, { recursive: true, force: true })
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await db.$client.end()
  })

  it('indexes an image under its article and keeps its tags current without reading it again', async () => {
    expect(await sync()).toMatchObject({ docsAdded: 4, docsFailed: 0 })
    const image = await indexed(imageId(VPN_ARTICLE, LOGIN_IMAGE))
    expect(image).toMatchObject({
      filename: 'Set up VPN - Pasted image.png',
      mimeType: 'image/png',
      sourceUrl: `${INSTANCE_URL}/kb_view.do?sys_kb_id=${VPN_ARTICLE}`,
      tag1: 'Network',
    })
    const chunks = () => db.select().from(embedding).where(eq(embedding.documentId, image.id))
    expect((await chunks()).map((chunk) => [chunk.content, chunk.tag1])).toEqual([
      ['Screenshot of login screen', 'Network'],
    ])
    await indexed(imageId(PRINTER_ARTICLE, TRAY_IMAGE))

    fixture.extractions.length = 0
    instance.articles.set(VPN_ARTICLE, {
      title: 'Set up VPN',
      category: 'Remote access',
      updatedOn: '2026-01-03 00:00:00',
      images: [LOGIN_IMAGE],
    })
    expect(await sync()).toMatchObject({ docsUpdated: 1, docsFailed: 0 })
    expect(fixture.extractions).toEqual([])
    expect((await chunks()).map((chunk) => chunk.tag1)).toEqual(['Remote access'])
    expect((await documents()).get(image.externalId)?.tag1).toBe('Remote access')
    expect(await sync()).toMatchObject({ docsUpdated: 0, docsUnchanged: 4 })

    instance.files.set(LOGIN_IMAGE, 'new login screen')
    await sync()
    await expect
      .poll(async () => (await chunks()).map((chunk) => chunk.content), { timeout: 45_000 })
      .toEqual(['Screenshot of new login screen'])
    expect(fixture.extractions).toEqual(['new login screen'])
  }, 120_000)

  it('removes an image only when a listing that could read attachments leaves it out', async () => {
    const vpn = instance.articles.get(VPN_ARTICLE)
    if (!vpn) throw new Error('The VPN article is missing')
    vpn.images = [LOGIN_IMAGE, MENU_IMAGE]
    await sync()
    const kept = [VPN_ARTICLE, imageId(VPN_ARTICLE, MENU_IMAGE)]
    const removed = [
      PRINTER_ARTICLE,
      imageId(VPN_ARTICLE, LOGIN_IMAGE),
      imageId(PRINTER_ARTICLE, TRAY_IMAGE),
    ]
    for (const externalId of [...kept, ...removed]) await indexed(externalId)

    Object.assign(vpn, { images: [MENU_IMAGE], updatedOn: '2026-01-03 00:00:00' })
    instance.articles.delete(PRINTER_ARTICLE)
    instance.refuseListing = true
    expect(await sync()).toMatchObject({ docsDeleted: 0, listingIncomplete: true })
    expect(await sync()).toMatchObject({ docsDeleted: 0, listingIncomplete: true })
    expect([...(await documents()).keys()].sort()).toEqual([...kept, ...removed].sort())
    const [connector] = await db
      .select({ error: knowledgeConnector.lastSyncError })
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.id, ids.connectorId))
    expect(connector.error).toContain('servicenow.attachments.list, HTTP 403')

    instance.refuseListing = false
    await sync()
    expect([...(await documents()).keys()].sort()).toEqual([...kept].sort())
  }, 120_000)

  it('syncs everything else when one image cannot be downloaded, then picks it up', async () => {
    instance.refuseFiles.add(LOGIN_IMAGE)
    expect(await sync()).toMatchObject({ docsAdded: 3, docsFailed: 1 })
    await indexed(VPN_ARTICLE)
    await indexed(imageId(PRINTER_ARTICLE, TRAY_IMAGE))
    const failed = (await documents()).get(imageId(VPN_ARTICLE, LOGIN_IMAGE))
    expect(failed?.processingStatus).toBe('failed')
    expect(failed?.processingError).toContain('HTTP 403')

    instance.refuseFiles.clear()
    expect(await sync()).toMatchObject({ docsFailed: 0 })
    await indexed(imageId(VPN_ARTICLE, LOGIN_IMAGE))
    expect(
      await db
        .select({ id: document.id })
        .from(document)
        .where(and(eq(document.connectorId, ids.connectorId), like(document.externalId, 'image:%')))
    ).toHaveLength(2)
  }, 120_000)
})
