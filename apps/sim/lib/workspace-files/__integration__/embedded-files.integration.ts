/**
 * Images a page embeds, against real PostgreSQL and local storage: a member and a public share of
 * the page get them, and a render for anyone who may not read them keeps the reference as a URL.
 */
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { permissions, user, userStats, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createLogger } from '@sim/logger'
import {
  createExecutorPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { setUploadDirServer, uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)

import { authorizePublicFileShare } from '@/lib/public-shares/application/authorization'
import { readPublicFileShareContent } from '@/lib/public-shares/application/read'
import { uploadExecutionFile } from '@/lib/uploads/contexts/execution/file-manager'
import { uploadWorkspaceFile } from '@/lib/uploads/contexts/workspace/file-manager'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import { WORKSPACE_FILES_DELEGATION_AUDIENCE } from '@/lib/workspace-files/application/authorization'
import { updateWorkspaceFileShare } from '@/lib/workspace-files/application/share-workspace-file'
import type { UserFile } from '@/executor/types'

const uploadRoot = mkdtempSync(join(tmpdir(), 'sim-embedded-files-test-'))
setUploadDirServer(uploadRoot)
const logger = createLogger('EmbeddedFilesIntegration')
const memberId = generateId()
const outsiderId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const member = createSessionPrincipal({ userId: memberId })
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)
const INLINED = `src="data:image/png;base64,${PNG.toString('base64')}"`

/** The delegation a run binds for its files when nobody signed in to start it. */
const publicRun = createExecutorPrincipal({
  subjectUserId: undefined,
  workspaceId,
  audience: WORKSPACE_FILES_DELEGATION_AUDIENCE,
  issuedAt: new Date(),
  expiresAt: new Date(Date.now() + 5 * 60_000),
  delegationContext: {
    kind: 'workflow_execution',
    workflowId,
    principal: { kind: 'system', serviceId: 'public_api', workspaceId, workflowId },
    currentWorkflow: { workflowId, mode: 'deployment', deploymentVersionId: generateId() },
  },
})

let imageId: string
let workspacePage: UserFile
let runPage: UserFile

async function renderFor(page: UserFile, reader: Principal) {
  const { buffer } = await downloadServableFileFromStorage(page, generateId(), logger, {
    maxBytes: 4 * 1024 * 1024,
    reader: () => reader,
  })
  return buffer.toString('utf8')
}

beforeAll(async () => {
  for (const id of [memberId, outsiderId]) {
    await db.insert(user).values({
      id,
      name: 'Embedded files fixture',
      email: `${id}@embedded-files.invalid`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await db.insert(userStats).values({ id: generateId(), userId: id })
  }
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    ownerId: memberId,
    billedAccountUserId: memberId,
    name: 'Embedded files',
    workspaceMode: 'personal',
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: memberId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
  const image = await uploadWorkspaceFile(workspaceId, memberId, PNG, 'chart.png', 'image/png', {
    notifyWorkspaceChange: false,
  })
  imageId = image.id
  const source = Buffer.from(`---\ntitle: Report\n---\n\n![Chart](/api/files/view/${imageId})\n`)
  const stored = await uploadWorkspaceFile(
    workspaceId,
    memberId,
    source,
    'report.html',
    'text/x-sim-page',
    { notifyWorkspaceChange: false }
  )
  workspacePage = { ...stored, url: '', context: 'workspace' }
  runPage = await uploadExecutionFile(
    { workspaceId, workflowId, executionId: generateId() },
    source,
    'report.html',
    'text/html',
    memberId
  )
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(inArray(user.id, [memberId, outsiderId]))
  await rm(uploadRoot, { recursive: true, force: true })
})

describe('images embedded in a page', () => {
  it('reach a member who opens the page', async () => {
    expect(await renderFor(workspacePage, member)).toContain(INLINED)
    expect(await renderFor(runPage, member)).toContain(INLINED)
  })

  it('reach whoever opens a public share of the page', async () => {
    const { share } = await updateWorkspaceFileShare.execute({
      principal: member,
      input: { fileId: workspacePage.id, assertedWorkspaceId: workspaceId, isActive: true },
    })
    const access = await authorizePublicFileShare({
      token: share.token,
      credential: { method: 'GET' },
    })
    if (!access.authorized) throw new Error('Public page rejected')
    const shared = await readPublicFileShareContent({ grant: access.grant })
    if (shared.kind !== 'buffer') throw new Error('A page is served rendered')
    expect(shared.buffer.toString('utf8')).toContain(INLINED)
  })

  it('go out with a workspace page a run sends, whoever started the run', async () => {
    expect(await renderFor(workspacePage, publicRun)).toContain(INLINED)
  })

  it.each([
    ['nobody signed in for the run that holds the page', publicRun],
    ['the reader is not a member', createSessionPrincipal({ userId: outsiderId })],
  ])('stay URLs when %s', async (_case, reader) => {
    const html = await renderFor(runPage, reader)
    expect(html).toContain(`/api/files/view/${imageId}"`)
    expect(html).not.toContain('data:image/png')
  })
})
