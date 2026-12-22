/** A Glean that lives in memory, and people to import it for, on a real database and real storage. */
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { db } from '@sim/db'
import {
  folder,
  permissions,
  sourceImport,
  sourceImportItem,
  sourceImportRun,
  sourceImportSettings,
  workspace,
  workspaceFiles,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { resetUploadsSetupMock, setUploadDirServer } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, vi } from 'vitest'
import type { FakeGlean as FakeGleanServer } from '@/lib/glean/__integration__/fake-glean.test-helpers'
import { type GleanImportActor, IMPORT_SOURCE, ownImport } from '@/lib/glean/import/conditions'
import { readProgress } from '@/lib/glean/import/progress'
import type { GleanConnection, GleanImportSource } from '@/lib/glean/import/source'
import { GleanSignInError } from '@/lib/glean/import/source'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import { createGleanSession } from '@/lib/glean/session'
import {
  GLEAN_ITEM_KINDS,
  type GleanArtifactItem,
  type GleanDiscoverPage,
  type GleanDiscoverResult,
  type GleanItem,
  type GleanItemKind,
  type GleanItemRef,
  type GleanReadResult,
} from '@/lib/glean/types'
import {
  addMember,
  addOrganization,
  HOUR_MS,
  removeFixtures,
} from '@/lib/meetings/fixtures.test-helpers'
import {
  fetchWorkspaceFileBuffer,
  getWorkspaceFile,
  updateWorkspaceFileContent,
} from '@/lib/uploads/contexts/workspace/file-manager'

export const DAY_MS = 24 * HOUR_MS

const workspaces: string[] = []

export class FakeGlean implements GleanImportSource {
  items: GleanItem[] = []
  /** What everyone in the organization can see, which its own import lists. */
  organizationItems: GleanItem[] = []
  pageSize = 100
  personId = 'glean-person'
  host = 'example-be.glean.com'
  status: GleanConnection = 'connected'
  /** Run before each call, to fail it or to have something else happen meanwhile. */
  beforeOpen: () => void | Promise<void> = () => {}
  beforeDiscover: (kind: GleanItemKind, page: GleanDiscoverPage) => void | Promise<void> = () => {}
  beforeRead: (ref: GleanItemRef) => void | Promise<void> = () => {}
  changeDiscovery: (result: GleanDiscoverResult) => GleanDiscoverResult = (result) => result
  reads: string[] = []
  /** Items that are there but that it will not open. */
  unreadable = new Set<string>()
  discoveries: { kind: GleanItemKind; page: GleanDiscoverPage }[] = []
  opened = 0
  closed = 0

  isRegistered = async () => this.status !== 'not_registered'
  connection = async () => this.status

  open = async ({ scope }: GleanImportActor) => {
    const items = () => (scope === 'organization' ? this.organizationItems : this.items)
    await this.beforeOpen()
    this.opened++
    if (this.status !== 'connected') throw new GleanSignInError(this.status)
    return {
      host: this.host,
      close: async () => {
        this.closed++
      },
      session: {
        scope: scope ?? ('person' as const),
        probe: async () => ({
          person: { gleanPersonId: this.personId, email: 'person@example.test', name: 'Person' },
          readable: Object.fromEntries(
            GLEAN_ITEM_KINDS.map((kind) => [kind, { ok: true }])
          ) as Record<GleanItemKind, { ok: true }>,
        }),
        discover: (kind: GleanItemKind, page: GleanDiscoverPage) =>
          this.discover(items, kind, page),
        read: (ref: GleanItemRef) => this.read(items, ref),
      },
    }
  }

  private async discover(
    items: () => GleanItem[],
    kind: GleanItemKind,
    page: GleanDiscoverPage
  ): Promise<GleanDiscoverResult> {
    this.discoveries.push({ kind, page })
    await this.beforeDiscover(kind, page)
    const all = items().filter(
      (item) =>
        item.kind === kind && (!page.since || !item.updatedAt || item.updatedAt >= page.since)
    )
    const start = Number(page.cursor ?? 0)
    const end = start + this.pageSize
    const hasMore = end < all.length
    return this.changeDiscovery({
      refs: all.slice(start, end),
      hasMore,
      nextCursor: hasMore ? String(end) : undefined,
      coverage: page.since ? 'since' : 'full',
    })
  }

  private async read(items: () => GleanItem[], ref: GleanItemRef): Promise<GleanReadResult> {
    this.reads.push(ref.externalId)
    await this.beforeRead(ref)
    if (this.unreadable.has(ref.externalId)) {
      return { status: 'unreadable', reason: 'toolset_disabled', detail: 'Not opened' }
    }
    const item = items().find(
      (candidate) => candidate.kind === ref.kind && candidate.externalId === ref.externalId
    )
    return item ? { status: 'ok', item } : { status: 'gone' }
  }

  remove(externalId: string) {
    this.items = this.items.filter((item) => item.externalId !== externalId)
  }
}

/** A text document as Glean gives it. Giving it other values makes a new version of it. */
export function document(
  externalId: string,
  values: Partial<Omit<GleanArtifactItem, 'file'>> = {}
): GleanArtifactItem {
  const body = values.body ?? `Body of ${externalId}`
  return {
    kind: 'artifact',
    externalId,
    versionKey: JSON.stringify({ ...values, body }),
    title: `Document ${externalId}`,
    ownedByCaller: true,
    artifactType: 'paper',
    comments: [],
    ...values,
    body,
    file: undefined,
    otherFiles: undefined,
  }
}

/** Local object storage for a suite that mocks `setup.server` with `uploadsSetupMock`. */
export function withGleanFixtures() {
  let root: string
  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'sim-glean-import-'))
    setUploadDirServer(root)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })
  afterAll(async () => {
    if (workspaces.length > 0) {
      await deleteWorkspaceFixture(db, inArray(workspace.id, workspaces.splice(0)))
    }
    await removeFixtures()
    resetUploadsSetupMock()
    await rm(root, { recursive: true, force: true })
  })
}

export async function addPersonalWorkspace(person: GleanImportPerson): Promise<string> {
  const id = generateId()
  workspaces.push(id)
  await insertWorkspaceFixture(db, {
    id,
    name: 'Personal',
    ownerId: person.userId,
    billedAccountUserId: person.userId,
    organizationId: person.organizationId,
    memberUserId: person.userId,
    workspaceMode: 'organization',
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: person.userId,
    entityType: 'workspace',
    entityId: id,
    permissionType: 'admin',
  })
  return id
}

/** An organization with its import turned on, and a member with a workspace of their own. */
export async function addPerson({ withWorkspace = true, settings = true } = {}): Promise<
  GleanImportPerson & { workspaceId: string | null }
> {
  const organizationId = await addOrganization()
  if (settings) {
    await db
      .insert(sourceImportSettings)
      .values({ organizationId, source: IMPORT_SOURCE, enabled: true })
  }
  const person = { organizationId, userId: await addMember(organizationId) }
  return { ...person, workspaceId: withWorkspace ? await addPersonalWorkspace(person) : null }
}

export async function importOf(person: GleanImportActor) {
  const [row] = await db.select().from(sourceImport).where(ownImport(person))
  return row
}

export async function itemsOf(person: GleanImportActor) {
  const rows = await db
    .select()
    .from(sourceImportItem)
    .where(
      inArray(
        sourceImportItem.importId,
        db.select({ id: sourceImport.id }).from(sourceImport).where(ownImport(person))
      )
    )
    .orderBy(asc(sourceImportItem.externalId))
  return Object.fromEntries(rows.map((row) => [row.externalId, row]))
}

export async function runRow(runId: string) {
  const [row] = await db.select().from(sourceImportRun).where(eq(sourceImportRun.id, runId))
  return row
}

/** The live files of a workspace: where each is, what it is called, and what it says. */
export async function filesIn(workspaceId: string | null) {
  if (!workspaceId) return []
  const rows = await db
    .select({ id: workspaceFiles.id, folder: folder.name })
    .from(workspaceFiles)
    .leftJoin(folder, eq(folder.id, workspaceFiles.folderId))
    .where(
      and(
        eq(workspaceFiles.workspaceId, workspaceId),
        eq(workspaceFiles.context, 'workspace'),
        isNull(workspaceFiles.deletedAt)
      )
    )
  const files = await Promise.all(
    rows.map(async ({ id, folder }) => {
      const file = await getWorkspaceFile(workspaceId, id, { throwOnError: true })
      if (!file) throw new Error('The file is gone')
      const bytes = await fetchWorkspaceFileBuffer(file, { maxBytes: 1_000_000 })
      return { id, folder, name: file.name, text: bytes.toString('utf8') }
    })
  )
  return files.sort((a, b) => (a.name < b.name ? -1 : 1))
}

/** Changes a file's text as its person does in Sim. */
export const editFile = (
  { userId }: GleanImportPerson,
  workspaceId: string,
  fileId: string,
  text: string
) =>
  updateWorkspaceFileContent(workspaceId, fileId, userId, Buffer.from(text), undefined, {
    version: { source: 'user', authorUserId: userId },
    syncLiveDoc: false,
  })

/** A source whose sessions read a local server, as they read Glean's. */
export const sourceOn = (
  server: FakeGleanServer,
  { grantedScopes = ['mcp', 'collections'] }: { grantedScopes?: string[] } = {}
): GleanImportSource => ({
  isRegistered: async () => true,
  connection: async () => 'connected',
  async open({ userId }, signal) {
    const token = {
      accessToken: server.token,
      grantedScopes,
      backendOrigin: server.origin,
      mcpServerUrl: `${server.origin}/mcp/default`,
    }
    const tokens = { getToken: async () => token, refreshToken: async () => token }
    const { close, ...session } = createGleanSession({ tokens, userId, signal, scope: 'person' })
    return { host: new URL(server.origin).host, close, session }
  },
})

/** Advance simulated worker time without changing any cursor or retry count. */
export async function expireWaits(runId: string) {
  const progress = readProgress((await runRow(runId)).progress)
  progress.resumeAt = undefined
  for (const job of Object.values(progress.jobs)) {
    if (job) job.resumeAt = undefined
  }
  await db.update(sourceImportRun).set({ progress }).where(eq(sourceImportRun.id, runId))
}
