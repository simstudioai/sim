import { existsSync, mkdtempSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { db, runOutsideTransactionContext } from '@sim/db'
import {
  folder,
  idempotencyKey,
  member,
  organization,
  outboxEvent,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  project,
  publicShare,
  subscription,
  user,
  workspace,
  workspaceFileLastUsed,
  workspaceFiles,
  workspaceFileSecretProvenance,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { featureFlagsMock, featureFlagsMockFns } from '@sim/testing/mocks/feature-flags.mock'
import { setUploadDirServer, uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)

import * as sandboxTask from '@/lib/execution/sandbox/run-task'
import {
  createProjectFile,
  updateProjectFileContent,
} from '@/lib/projects/files/application/content'
import type { readPublicFileShareContent } from '@/lib/public-shares/application'
import * as shareManager from '@/lib/public-shares/manager'
import * as storage from '@/lib/uploads/core/storage-service'
import { MAX_BUFFERED_TRANSFER_BYTES } from '@/lib/uploads/shared/types'
import { sanitizeFileKey } from '@/lib/uploads/utils/file'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)

const localStorageRoot = mkdtempSync(join(tmpdir(), 'sim-project-content-'))
setUploadDirServer(localStorageRoot)
const fixtures: {
  ownerId: string
  editorId: string
  organizationId: string
  workspaceId: string
  projectId: string
}[] = []
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []

beforeEach(() => {
  vi.restoreAllMocks()
  featureFlagsMockFns.mockIsFeatureEnabled.mockImplementation(async (flag) => flag === 'projects')
  vi.stubEnv('FREE_STORAGE_LIMIT_GB', '')
})

function check(name: string, run: () => Promise<void>) {
  it(name, async () => {
    const started = performance.now()
    try {
      await run()
      checks.push({ name, status: 'passed', durationMs: performance.now() - started })
    } catch (error) {
      checks.push({
        name,
        status: 'failed',
        durationMs: performance.now() - started,
        error: getErrorMessage(error),
      })
      throw error
    }
  })
}

async function fixture() {
  const ownerId = generateId()
  const editorId = generateId()
  const organizationId = generateId()
  const workspaceId = generateId()
  await db.insert(user).values(
    [ownerId, editorId].map((id) => ({
      id,
      email: `${id}@content.invalid`,
      name: 'File content fixture',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Content', slug: organizationId, createdAt: new Date() })
  await db.insert(member).values(
    [ownerId, editorId].map((userId) => ({
      id: generateId(),
      organizationId,
      userId,
      role: userId === ownerId ? 'owner' : 'member',
      createdAt: new Date(),
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    ownerId,
    billedAccountUserId: ownerId,
    organizationId,
    workspaceMode: 'organization',
    name: 'Content environment',
  })
  const [binding] = await db.select().from(workspace).where(eq(workspace.id, workspaceId))
  if (!binding) throw new Error('Project fixture missing')
  await db.insert(permissions).values({
    id: generateId(),
    userId: editorId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
  const ids = { ownerId, editorId, organizationId, workspaceId, projectId: binding.projectId }
  fixtures.push(ids)
  return { ...ids, principal: createSessionPrincipal({ userId: editorId }) }
}

type PublicShareContent = Awaited<ReturnType<typeof readPublicFileShareContent>>

/** The bytes a public read delivers, whether streamed from storage or built whole. */
async function sharedBytes(read: PublicShareContent | Promise<PublicShareContent>) {
  const result = await read
  return result.kind === 'stream'
    ? Buffer.from(await new Response(await result.open(undefined)).arrayBuffer())
    : result.buffer
}

function createInput(projectId: string, content = 'Project architecture') {
  return {
    projectId,
    name: 'architecture.md',
    contentType: 'text/markdown',
    content,
    encoding: 'utf-8' as const,
    exactName: true,
  }
}

/** A real 1×1 PNG, so an embed passes the image sniff a shared page applies. */
const ONE_PIXEL_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

describe('Public file shares against PostgreSQL and private storage', () => {
  check(
    'public delivery rejects unknown and secret-bearing provenance before storage',
    async () => {
      const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
      const { authorizePublicFileShare, readPublicFileShareContent } =
        await import('@/lib/public-shares/application')
      const f = await fixture()
      for (const secretProvenance of [
        { status: 'unknown' as const },
        {
          status: 'exact' as const,
          entries: [{ encryptedValue: 'private-fixture', sourceUserId: f.editorId }],
        },
      ]) {
        const { file } = await createProjectFile.execute({
          principal: f.principal,
          input: {
            ...createInput(f.projectId),
            name: `${generateId()}.md`,
            secretProvenance,
          },
        })
        const { share } = await updateProjectFileShare.execute({
          principal: f.principal,
          input: {
            projectId: f.projectId,
            fileId: file.id,
            isActive: true,
          },
        })
        const access = await authorizePublicFileShare({
          token: share.token,
          credential: { method: 'GET' },
        })
        if (!access.authorized) throw new Error('Public fixture rejected')
        const download = vi.spyOn(storage, 'downloadFile')
        await expect(readPublicFileShareContent({ grant: access.grant })).rejects.toMatchObject({
          code: 'forbidden',
        })
        expect(download).not.toHaveBeenCalled()
        download.mockRestore()
      }
    }
  )

  check('non-SSO shares do not consult an unavailable session service', async () => {
    const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
    const { authorizePublicFileShare } = await import('@/lib/public-shares/application')
    const f = await fixture()
    const { file } = await createProjectFile.execute({
      principal: f.principal,
      input: createInput(f.projectId),
    })
    const resolveSessionPrincipal = vi
      .fn()
      .mockRejectedValue(new Error('Session service unavailable'))
    for (const authType of ['public', 'password', 'email'] as const) {
      const { share } = await updateProjectFileShare.execute({
        principal: f.principal,
        input: {
          projectId: f.projectId,
          fileId: file.id,
          isActive: true,
          authType,
          password: 'fixture-password',
          allowedEmails: ['reader@shared.invalid'],
        },
      })
      const result = await authorizePublicFileShare({
        token: share.token,
        credential: { method: 'GET', resolveSessionPrincipal },
      })
      expect(result.authorized).toBe(authType === 'public')
    }
    expect(resolveSessionPrincipal).not.toHaveBeenCalled()
  })

  check(
    'public share configuration requires Project write and the canonical organization sharing policy',
    async () => {
      const { updateProjectFileShare, getProjectFileShare } =
        await import('@/lib/projects/files/application/shares')
      const f = await fixture()
      const other = await fixture()
      const { file } = await createProjectFile.execute({
        principal: f.principal,
        input: createInput(f.projectId),
      })
      const input = { projectId: f.projectId, fileId: file.id, isActive: true }
      const created = await updateProjectFileShare.execute({ principal: f.principal, input })
      expect(created.share.isActive).toBe(true)
      const [stored] = await db
        .select()
        .from(publicShare)
        .where(eq(publicShare.id, created.share.id))
      expect(stored).toMatchObject({
        entityType: 'project',
        entityId: f.projectId,
        workspaceId: null,
        createdBy: f.editorId,
      })
      await expect(
        getProjectFileShare.execute({
          principal: other.principal,
          input: { projectId: other.projectId, fileId: file.id },
        })
      ).rejects.toMatchObject({ code: 'not_found' })
      await db
        .update(permissions)
        .set({ permissionType: 'read' })
        .where(eq(permissions.userId, f.editorId))
      await expect(
        updateProjectFileShare.execute({ principal: f.principal, input })
      ).rejects.toMatchObject({ code: 'forbidden' })
      await db
        .update(permissions)
        .set({ permissionType: 'admin' })
        .where(eq(permissions.userId, f.editorId))
      await db.insert(subscription).values({
        id: generateId(),
        plan: 'enterprise',
        referenceId: f.organizationId,
        status: 'active',
        metadata: {},
      })
      await db.insert(permissionGroup).values({
        id: generateId(),
        organizationId: f.organizationId,
        createdBy: f.ownerId,
        name: 'No public sharing',
        isDefault: true,
        config: { disablePublicFileSharing: true },
      })
      await expect(
        updateProjectFileShare.execute({ principal: f.principal, input })
      ).rejects.toMatchObject({ detailCode: 'PUBLIC_SHARING_NOT_ALLOWED' })
      const disabled = await updateProjectFileShare.execute({
        principal: f.principal,
        input: { ...input, isActive: false },
      })
      expect(disabled.share).toMatchObject({ isActive: false, token: created.share.token })
    }
  )

  check(
    'public share policy includes each accessible active environment without a selected-environment bypass',
    async () => {
      const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
      const f = await fixture()
      const { file } = await createProjectFile.execute({
        principal: f.principal,
        input: createInput(f.projectId),
      })
      const secondId = generateId()
      await insertWorkspaceFixture(db, {
        id: secondId,
        ownerId: f.ownerId,
        billedAccountUserId: f.ownerId,
        organizationId: f.organizationId,
        workspaceMode: 'organization',
        name: 'Restricted environment',
        forkedFromWorkspaceId: f.workspaceId,
      })
      try {
        await db.insert(subscription).values({
          id: generateId(),
          plan: 'enterprise',
          referenceId: f.organizationId,
          status: 'active',
          metadata: {},
        })
        const groupId = generateId()
        await db.insert(permissionGroup).values({
          id: groupId,
          organizationId: f.organizationId,
          createdBy: f.ownerId,
          name: 'Restricted sharing',
          config: { disablePublicFileSharing: true },
        })
        await db.insert(permissionGroupWorkspace).values({
          id: generateId(),
          permissionGroupId: groupId,
          workspaceId: secondId,
          organizationId: f.organizationId,
        })
        const input = { projectId: f.projectId, fileId: file.id, isActive: true }
        await updateProjectFileShare.execute({ principal: f.principal, input })
        await db.insert(permissions).values({
          id: generateId(),
          userId: f.editorId,
          entityType: 'workspace',
          entityId: secondId,
          permissionType: 'read',
        })
        await expect(
          updateProjectFileShare.execute({ principal: f.principal, input })
        ).rejects.toMatchObject({ detailCode: 'PUBLIC_SHARING_NOT_ALLOWED' })
        await db
          .update(permissionGroup)
          .set({ config: { allowedFileShareAuthTypes: ['password'] } })
          .where(eq(permissionGroup.id, groupId))
        await expect(
          updateProjectFileShare.execute({ principal: f.principal, input })
        ).rejects.toMatchObject({ detailCode: 'PUBLIC_SHARING_NOT_ALLOWED' })
        const allowed = await updateProjectFileShare.execute({
          principal: f.principal,
          input: { ...input, authType: 'password', password: 'a-valid-share-password' },
        })
        expect(allowed.share.authType).toBe('password')
        const upsert = shareManager.upsertOwnedFileShare
        const interleave = vi
          .spyOn(shareManager, 'upsertOwnedFileShare')
          .mockImplementationOnce(async (...args) => {
            await runOutsideTransactionContext(() =>
              db
                .update(publicShare)
                .set({ authType: 'public', isActive: false })
                .where(eq(publicShare.id, allowed.share.id))
            )
            return upsert(...args)
          })
        const reenabled = await updateProjectFileShare.execute({ principal: f.principal, input })
        expect(reenabled.share).toMatchObject({ authType: 'password', isActive: true })
        interleave.mockRestore()
      } finally {
        await deleteWorkspaceFixture(db, eq(workspace.id, secondId))
      }
    }
  )

  check(
    'public share credentials preserve password cookies, verified email, and actual session SSO identity',
    async () => {
      const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
      const { authorizePublicFileShare, readPublicFileShareContent } =
        await import('@/lib/public-shares/application')
      const { setDeploymentAuthCookie, deploymentAuthCookieName } =
        await import('@/lib/core/security/deployment')
      const f = await fixture()
      const { file } = await createProjectFile.execute({
        principal: f.principal,
        input: createInput(f.projectId, 'Shared architecture'),
      })
      const input = { projectId: f.projectId, fileId: file.id, isActive: true }
      const { share } = await updateProjectFileShare.execute({
        principal: f.principal,
        input: { ...input, authType: 'password', password: 'correct-password' },
      })
      const token = share.token
      expect(
        await authorizePublicFileShare({ token, credential: { method: 'GET' } })
      ).toMatchObject({ authorized: false, error: 'auth_required_password' })
      expect(
        await authorizePublicFileShare({
          token,
          credential: { method: 'POST', password: 'wrong-password' },
        })
      ).toMatchObject({ authorized: false, error: 'Invalid password' })
      const accepted = await authorizePublicFileShare({
        token,
        credential: { method: 'POST', password: 'correct-password' },
      })
      if (!accepted.authorized) throw new Error('Correct share password rejected')
      expect(
        (await sharedBytes(readPublicFileShareContent({ grant: accepted.grant }))).toString()
      ).toBe('Shared architecture')
      const [passwordShare] = await db
        .select()
        .from(publicShare)
        .where(eq(publicShare.id, share.id))
      const response = NextResponse.json({})
      await setDeploymentAuthCookie({ response, cookiePrefix: 'file', resource: passwordShare })
      const cookies = Object.fromEntries(
        response.cookies.getAll().map(({ name, value }) => [name, value])
      )
      expect(
        await authorizePublicFileShare({ token, credential: { method: 'GET', cookies } })
      ).toMatchObject({ authorized: true })
      await updateProjectFileShare.execute({
        principal: f.principal,
        input: { ...input, authType: 'email', allowedEmails: ['viewer@shared.invalid'] },
      })
      expect(
        await authorizePublicFileShare({
          token,
          credential: { method: 'POST', email: 'viewer@shared.invalid', cookies },
        })
      ).toMatchObject({ authorized: false, error: 'otp_required' })
      const [emailShare] = await db.select().from(publicShare).where(eq(publicShare.id, share.id))
      await setDeploymentAuthCookie({
        response,
        cookiePrefix: 'file',
        resource: emailShare,
        verifiedEmail: 'viewer@shared.invalid',
      })
      const emailCookie = response.cookies.get(deploymentAuthCookieName('file', share.id))
      if (!emailCookie) throw new Error('Email fixture token missing')
      expect(
        await authorizePublicFileShare({
          token,
          credential: { method: 'GET', cookies: { [emailCookie.name]: emailCookie.value } },
        })
      ).toMatchObject({ authorized: true, authenticatedEmail: 'viewer@shared.invalid' })
      await updateProjectFileShare.execute({
        principal: f.principal,
        input: { ...input, authType: 'sso', allowedEmails: [`${f.editorId}@content.invalid`] },
      })
      expect(
        await authorizePublicFileShare({
          token,
          credential: { method: 'GET', email: `${f.editorId}@content.invalid` },
        })
      ).toMatchObject({ authorized: false, error: 'auth_required_sso' })
      expect(
        await authorizePublicFileShare({
          token,
          credential: { method: 'GET', sessionPrincipal: f.principal },
        })
      ).toMatchObject({ authorized: true, authenticatedEmail: `${f.editorId}@content.invalid` })
      expect(
        await authorizePublicFileShare({
          token,
          credential: {
            method: 'GET',
            sessionPrincipal: createSessionPrincipal({ userId: f.ownerId }),
          },
        })
      ).toMatchObject({ authorized: false })
    }
  )

  check(
    'public share password exchange binds its cookie to the current password and rejects wrong modes',
    async () => {
      const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
      const { authorizePublicFileShare, authenticatePublicFileSharePassword } =
        await import('@/lib/public-shares/application')
      const f = await fixture()
      const { file } = await createProjectFile.execute({
        principal: f.principal,
        input: createInput(f.projectId),
      })
      const input = { projectId: f.projectId, fileId: file.id, isActive: true }
      const { share } = await updateProjectFileShare.execute({ principal: f.principal, input })
      await expect(
        authenticatePublicFileSharePassword({
          token: share.token,
          password: 'a-valid-share-password',
        })
      ).rejects.toMatchObject({ code: 'validation' })
      await updateProjectFileShare.execute({
        principal: f.principal,
        input: { ...input, authType: 'password', password: 'a-valid-share-password' },
      })
      expect(
        await authenticatePublicFileSharePassword({
          token: share.token,
          password: 'wrong-password',
        })
      ).toMatchObject({ authorized: false, error: 'Invalid password' })
      const access = await authenticatePublicFileSharePassword({
        token: share.token,
        password: 'a-valid-share-password',
      })
      if (!access.authorized) throw new Error('Password exchange failed')
      const cookies = { [access.cookie.name]: access.cookie.value }
      expect(
        await authorizePublicFileShare({
          token: share.token,
          credential: { method: 'GET', cookies },
        })
      ).toMatchObject({ authorized: true, authType: 'password' })
      await updateProjectFileShare.execute({
        principal: f.principal,
        input: { ...input, password: 'replacement-share-password' },
      })
      expect(
        await authorizePublicFileShare({
          token: share.token,
          credential: { method: 'GET', cookies },
        })
      ).toMatchObject({ authorized: false, authType: 'password' })
    }
  )

  check(
    'public share OTP delivery and verification retain allowlists, code attempts, and current token policy',
    async () => {
      const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
      const { authorizePublicFileShare, requestPublicFileShareOtp, verifyPublicFileShareOtp } =
        await import('@/lib/public-shares/application')
      const otpStore = await import('@/lib/core/security/otp')
      const f = await fixture()
      const email = `${generateId()}@shared.invalid`
      const { file } = await createProjectFile.execute({
        principal: f.principal,
        input: createInput(f.projectId),
      })
      const input = {
        projectId: f.projectId,
        fileId: file.id,
        isActive: true,
        authType: 'email' as const,
        allowedEmails: [email],
      }
      const { share } = await updateProjectFileShare.execute({ principal: f.principal, input })
      emailMailerMockFns.mockSendEmail.mockResolvedValue({
        success: true,
        message: 'Local mail boundary accepted',
      })
      await (
        await requestPublicFileShareOtp({ token: share.token, email: 'outsider@shared.invalid' })
      ).deliver()
      const { getRedisClient } = await import('@/lib/core/config/redis')
      const storedCode = async (address: string) => {
        const value = await getRedisClient().get(`otp:file:${address}:${share.id}`)
        return value?.split(':')[0]
      }
      expect(await storedCode('outsider@shared.invalid')).toBeUndefined()
      const failure = {
        authorized: false,
        status: 400,
        error: 'Invalid or expired verification code',
      }
      expect(
        await verifyPublicFileShareOtp({
          token: share.token,
          email: 'outsider@shared.invalid',
          otp: '000000',
          clientIp: null,
        })
      ).toEqual(failure)
      expect(
        await verifyPublicFileShareOtp({ token: share.token, email, otp: '000000', clientIp: null })
      ).toEqual(failure)
      await (await requestPublicFileShareOtp({ token: share.token, email })).deliver()
      const otp = await storedCode(email)
      if (!otp) throw new Error('Allowed email received no code')
      expect(
        await verifyPublicFileShareOtp({ token: share.token, email, otp: '000000', clientIp: null })
      ).toMatchObject({ authorized: false, status: 400 })
      const accepted = await verifyPublicFileShareOtp({
        token: share.token,
        email,
        otp,
        clientIp: null,
      })
      if (!accepted.authorized) throw new Error('Valid verification code rejected')
      expect(
        await authorizePublicFileShare({
          token: share.token,
          credential: { method: 'GET', cookies: { [accepted.cookie.name]: accepted.cookie.value } },
        })
      ).toMatchObject({ authorized: true, authenticatedEmail: email })
      expect(
        await verifyPublicFileShareOtp({ token: share.token, email, otp, clientIp: null })
      ).toMatchObject({
        authorized: false,
        status: 400,
      })
      await otpStore.storeOTP('file', share.id, email, '123456')
      const verifyCode = otpStore.verifyOTP
      const spy = vi.spyOn(otpStore, 'verifyOTP').mockImplementation(async (...args) => {
        const result = await verifyCode(...args)
        await db
          .update(publicShare)
          .set({ allowedEmails: ['replacement@shared.invalid'] })
          .where(eq(publicShare.id, share.id))
        return result
      })
      await expect(
        verifyPublicFileShareOtp({ token: share.token, email, otp: '123456', clientIp: null })
      ).rejects.toMatchObject({ code: 'not_found' })
      spy.mockRestore()
      expect(await storedCode(email)).toBeUndefined()
    }
  )

  check(
    'public share SSO eligibility never grants bytes and follows current active owner policy',
    async () => {
      const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
      const { authorizePublicFileShare, getPublicFileShareSsoEligibility } =
        await import('@/lib/public-shares/application')
      const f = await fixture()
      const email = `${f.editorId}@content.invalid`
      const { file } = await createProjectFile.execute({
        principal: f.principal,
        input: createInput(f.projectId),
      })
      const { share } = await updateProjectFileShare.execute({
        principal: f.principal,
        input: {
          projectId: f.projectId,
          fileId: file.id,
          isActive: true,
          authType: 'sso',
          allowedEmails: [email],
        },
      })
      expect(await getPublicFileShareSsoEligibility({ token: share.token, email })).toEqual({
        allowed: true,
        eligible: true,
      })
      expect(
        await getPublicFileShareSsoEligibility({
          token: share.token,
          email: 'outsider@shared.invalid',
        })
      ).toEqual({ allowed: true, eligible: false })
      expect(
        await authorizePublicFileShare({ token: share.token, credential: { method: 'GET', email } })
      ).toMatchObject({ authorized: false, authType: 'sso' })
      await db.update(publicShare).set({ isActive: false }).where(eq(publicShare.id, share.id))
      await expect(
        getPublicFileShareSsoEligibility({ token: share.token, email })
      ).rejects.toMatchObject({ code: 'not_found' })
    }
  )

  check(
    'a rendered page records the image it embeds, read in the Project or through its public share',
    async () => {
      const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
      const { readProjectFileArtifact } = await import('@/lib/projects/files/application/artifacts')
      const { authorizePublicFileShare, readPublicFileShareContent } =
        await import('@/lib/public-shares/application')
      const { flushContentUse } = await import('@/lib/content-use/record')
      const f = await fixture()
      const pageWithImage = async () => {
        const { file: image } = await createProjectFile.execute({
          principal: f.principal,
          input: {
            ...createInput(f.projectId, ONE_PIXEL_PNG),
            encoding: 'base64',
            name: `${generateId()}.png`,
            contentType: 'image/png',
          },
        })
        const { file: page } = await createProjectFile.execute({
          principal: f.principal,
          input: {
            ...createInput(
              f.projectId,
              `---\ntitle: Design\n---\n\n![Diagram](sim:file/${image.id})`
            ),
            name: `${generateId()}.html`,
            contentType: 'text/x-sim-page',
          },
        })
        return { image, page }
      }
      const stamped = async (...ids: string[]) => {
        await flushContentUse()
        const rows = await db
          .select({ fileId: workspaceFileLastUsed.fileId })
          .from(workspaceFileLastUsed)
          .where(inArray(workspaceFileLastUsed.fileId, ids))
        return rows.map((row) => row.fileId).sort()
      }

      const rendered = await pageWithImage()
      await readProjectFileArtifact.execute({
        principal: f.principal,
        input: { projectId: f.projectId, fileId: rendered.page.id, maxBytes: 1_000_000 },
      })
      expect(await stamped(rendered.page.id, rendered.image.id)).toEqual(
        [rendered.page.id, rendered.image.id].sort()
      )

      const shared = await pageWithImage()
      const { share } = await updateProjectFileShare.execute({
        principal: f.principal,
        input: { projectId: f.projectId, fileId: shared.page.id, isActive: true },
      })
      const access = await authorizePublicFileShare({
        token: share.token,
        credential: { method: 'GET' },
      })
      if (!access.authorized) throw new Error('Public page fixture rejected')
      await sharedBytes(readPublicFileShareContent({ grant: access.grant }))
      expect(await stamped(shared.page.id, shared.image.id)).toEqual(
        [shared.page.id, shared.image.id].sort()
      )
    }
  )

  check(
    'public share streams stored bytes past the buffered ceiling and refuses once the share is disabled',
    async () => {
      const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
      const { authorizePublicFileShare, readPublicFileShareContent } =
        await import('@/lib/public-shares/application')
      const f = await fixture()
      const share = async (
        name: string,
        contentType: string,
        content = Buffer.from('placeholder')
      ) => {
        const { file } = await createProjectFile.execute({
          principal: f.principal,
          input: {
            ...createInput(f.projectId, content.toString('base64')),
            encoding: 'base64',
            name,
            contentType,
          },
        })
        const { share } = await updateProjectFileShare.execute({
          principal: f.principal,
          input: { projectId: f.projectId, fileId: file.id, isActive: true },
        })
        const access = await authorizePublicFileShare({
          token: share.token,
          credential: { method: 'GET' },
        })
        if (!access.authorized) throw new Error(`Public ${name} fixture rejected`)
        return { file, grant: access.grant }
      }

      // An `.mp4` must open with an ISO media box to be stored; its bytes are replaced below.
      const recording = await share(
        'recording.mp4',
        'video/mp4',
        Buffer.from('\0\0\0\x18ftypmp42placeholder', 'latin1')
      )
      const size = MAX_BUFFERED_TRANSFER_BYTES + 1024
      const bytes = Buffer.alloc(size)
      bytes.write('tail', size - 4)
      const [row] = await db
        .select()
        .from(workspaceFiles)
        .where(eq(workspaceFiles.id, recording.file.id))
      const objectPath = join(localStorageRoot, sanitizeFileKey(row.key))
      expect(existsSync(objectPath)).toBe(true)
      await writeFile(objectPath, bytes)
      await db
        .update(workspaceFiles)
        .set({ sizeBytes: size })
        .where(eq(workspaceFiles.id, recording.file.id))

      const stored = await readPublicFileShareContent({ grant: recording.grant })
      if (stored.kind !== 'stream') throw new Error('A stored recording was buffered')
      expect(stored.size).toBe(size)
      const whole = Buffer.from(await new Response(await stored.open(undefined)).arrayBuffer())
      expect(whole.length).toBe(size)
      expect(whole.subarray(size - 4).toString()).toBe('tail')
      const span = await stored.open({ start: size - 4, end: size - 1 })
      expect(Buffer.from(await new Response(span).arrayBuffer()).toString()).toBe('tail')

      await updateProjectFileShare.execute({
        principal: f.principal,
        input: { projectId: f.projectId, fileId: recording.file.id, isActive: false },
      })
      await expect(stored.open({ start: 0, end: 3 })).rejects.toMatchObject({ code: 'not_found' })

      const page = await share('notes.html', 'text/html')
      expect(await readPublicFileShareContent({ grant: page.grant })).toMatchObject({
        kind: 'buffer',
      })
      // A generation source is compiled, never streamed: with no cached artifact it refuses.
      const source = await share('report.pptx', 'text/x-pptxgenjs')
      await expect(readPublicFileShareContent({ grant: source.grant })).rejects.toMatchObject({
        code: 'conflict',
      })
    }
  )

  check(
    'public share Office artifacts require the current owner-qualified dependency cache without compilation',
    async () => {
      const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
      const { readProjectFileArtifact } = await import('@/lib/projects/files/application/artifacts')
      const { authorizePublicFileShare, readPublicFileShareContent } =
        await import('@/lib/public-shares/application')
      const f = await fixture()
      const asset = await createProjectFile.execute({
        principal: f.principal,
        input: { ...createInput(f.projectId, 'first input'), name: 'input.txt' },
      })
      const source = await createProjectFile.execute({
        principal: f.principal,
        input: {
          ...createInput(f.projectId, `getFileBase64('${asset.file.id}')`),
          name: 'report.pptx',
          contentType: 'text/x-pptxgenjs',
        },
      })
      const { share } = await updateProjectFileShare.execute({
        principal: f.principal,
        input: { projectId: f.projectId, fileId: source.file.id, isActive: true },
      })
      const access = await authorizePublicFileShare({
        token: share.token,
        credential: { method: 'GET' },
      })
      if (!access.authorized) throw new Error('Public artifact fixture rejected')
      await expect(readPublicFileShareContent({ grant: access.grant })).rejects.toMatchObject({
        code: 'conflict',
      })
      vi.spyOn(sandboxTask, 'runSandboxTask').mockResolvedValue(
        Buffer.from('PK\u0003\u0004artifact')
      )
      const rendered = await readProjectFileArtifact.execute({
        principal: f.principal,
        input: { projectId: f.projectId, fileId: source.file.id, maxBytes: 1024 },
      })
      expect(await sharedBytes(readPublicFileShareContent({ grant: access.grant }))).toEqual(
        rendered.buffer
      )
      await updateProjectFileContent.execute({
        principal: f.principal,
        input: {
          projectId: f.projectId,
          fileId: asset.file.id,
          content: 'changed input',
          encoding: 'utf-8',
        },
      })
      await expect(readPublicFileShareContent({ grant: access.grant })).rejects.toMatchObject({
        code: 'conflict',
      })
    }
  )

  check(
    'public share revocation and password changes during object reads suppress downloaded bytes',
    async () => {
      const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
      const { authorizePublicFileShare, readPublicFileShareContent } =
        await import('@/lib/public-shares/application')
      const { encryptSecret } = await import('@/lib/core/security/encryption')
      // A Markdown file streams from storage; a page is rendered whole. Both reads must refuse.
      const shared = {
        streamed: (projectId: string) => createInput(projectId),
        rendered: (projectId: string) => ({
          ...createInput(projectId, '---\ntitle: Architecture\n---\n\nShared page'),
          name: 'Architecture',
          contentType: 'text/x-sim-page',
        }),
      }
      for (const [read, input] of Object.entries(shared))
        for (const change of ['disabled', 'password', 'archived', 'provenance'] as const) {
          const f = await fixture()
          const { file } = await createProjectFile.execute({
            principal: f.principal,
            input: input(f.projectId),
          })
          const { share } = await updateProjectFileShare.execute({
            principal: f.principal,
            input: {
              projectId: f.projectId,
              fileId: file.id,
              isActive: true,
              authType: 'password',
              password: 'initial-password',
            },
          })
          const access = await authorizePublicFileShare({
            token: share.token,
            credential: { method: 'POST', password: 'initial-password' },
          })
          if (!access.authorized) throw new Error('Initial credential rejected')
          const applyChange = async () => {
            if (change === 'disabled')
              await db
                .update(publicShare)
                .set({ isActive: false })
                .where(eq(publicShare.id, share.id))
            if (change === 'password')
              await db
                .update(publicShare)
                .set({ password: (await encryptSecret('replacement-password')).encrypted })
                .where(eq(publicShare.id, share.id))
            if (change === 'provenance')
              await db
                .update(workspaceFileSecretProvenance)
                .set({ status: 'unknown' })
                .where(eq(workspaceFileSecretProvenance.fileId, file.id))
            if (change === 'archived')
              await db
                .update(workspaceFiles)
                .set({ deletedAt: new Date() })
                .where(eq(workspaceFiles.id, file.id))
          }
          // The change lands while the object is being read, buffered or streamed alike.
          const download = storage.downloadFile
          const downloadStream = storage.downloadFileStream
          const spies = [
            vi.spyOn(storage, 'downloadFile').mockImplementation(async (options) => {
              const result = await download(options)
              if (options.key === file.key) await applyChange()
              return result
            }),
            vi.spyOn(storage, 'downloadFileStream').mockImplementation(async (options) => {
              const result = await downloadStream(options)
              if (options.key === file.key) await applyChange()
              return result
            }),
          ]
          const delivered = readPublicFileShareContent({ grant: access.grant })
          await expect(sharedBytes(delivered)).rejects.toMatchObject({
            code: change === 'provenance' ? 'forbidden' : 'not_found',
          })
          // Each fixture took the path it names: the stream refuses on open, the page as it renders.
          if (read === 'streamed') expect(await delivered).toMatchObject({ kind: 'stream' })
          else await expect(delivered).rejects.toBeDefined()
          for (const spy of spies) spy.mockRestore()
        }
    }
  )

  check(
    'public share content saved during an object read is delivered from a fresh snapshot, never mixed',
    async () => {
      const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
      const {
        authorizePublicFileShare,
        readPublicFileShareContent,
        retryOnSharedFileRevisionChange,
      } = await import('@/lib/public-shares/application')
      // A Markdown file streams from storage; a page is rendered whole. Both see the save.
      const saved = 'Saved while read'
      const shared = {
        streamed: { input: createInput, source: '' },
        rendered: {
          input: (projectId: string) => ({
            ...createInput(projectId, '---\ntitle: Architecture\n---\n\nShared page'),
            name: 'Architecture',
            contentType: 'text/x-sim-page',
          }),
          source: '---\ntitle: Architecture\n---\n\n',
        },
      }
      for (const { input, source } of Object.values(shared))
        for (const saves of ['once', 'every read'] as const) {
          const f = await fixture()
          const { file } = await createProjectFile.execute({
            principal: f.principal,
            input: input(f.projectId),
          })
          const { share } = await updateProjectFileShare.execute({
            principal: f.principal,
            input: { projectId: f.projectId, fileId: file.id, isActive: true },
          })
          const access = await authorizePublicFileShare({
            token: share.token,
            credential: { method: 'GET' },
          })
          if (!access.authorized) throw new Error('Public fixture rejected')
          // A collaborative save commits while the object is being read, buffered or streamed alike.
          let written = 0
          let saving = false
          const save = async () => {
            if (saving || (saves === 'once' && written > 0)) return
            saving = true
            written++
            try {
              await updateProjectFileContent.execute({
                principal: f.principal,
                input: {
                  projectId: f.projectId,
                  fileId: file.id,
                  content: `${source}${saved} ${written}`,
                  encoding: 'utf-8',
                },
              })
            } finally {
              saving = false
            }
          }
          const download = storage.downloadFile
          const downloadStream = storage.downloadFileStream
          const spies = [
            vi.spyOn(storage, 'downloadFile').mockImplementation(async (options) => {
              const result = await download(options)
              await save()
              return result
            }),
            vi.spyOn(storage, 'downloadFileStream').mockImplementation(async (options) => {
              const result = await downloadStream(options)
              await save()
              return result
            }),
          ]
          const delivered = retryOnSharedFileRevisionChange(() =>
            sharedBytes(readPublicFileShareContent({ grant: access.grant }))
          )
          if (saves === 'once') expect((await delivered).toString()).toContain(`${saved} 1`)
          else await expect(delivered).rejects.toMatchObject({ code: 'conflict' })
          expect(written).toBe(saves === 'once' ? 1 : 3)
          for (const spy of spies) spy.mockRestore()
        }
    }
  )

  check(
    'public share grants cannot be cloned or reused after Project archive and preserve workspace links',
    async () => {
      const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
      const { authorizePublicFileShare, readPublicFileShare, readPublicFileShareContent } =
        await import('@/lib/public-shares/application')
      const { uploadWorkspaceFile } = await import('@/lib/uploads/contexts/workspace/file-manager')
      const { upsertFileShare } = await import('@/lib/public-shares/manager')
      const f = await fixture()
      const { file } = await createProjectFile.execute({
        principal: f.principal,
        input: createInput(f.projectId),
      })
      const { share } = await updateProjectFileShare.execute({
        principal: f.principal,
        input: { projectId: f.projectId, fileId: file.id, isActive: true },
      })
      const access = await authorizePublicFileShare({
        token: share.token,
        credential: { method: 'GET' },
      })
      if (!access.authorized) throw new Error('Public share rejected')
      expect(await readPublicFileShare({ grant: access.grant })).toMatchObject({
        file: { id: file.id, originalName: 'architecture.md' },
      })
      await expect(
        readPublicFileShareContent({ grant: { ...access.grant } })
      ).rejects.toMatchObject({ code: 'not_found' })
      await db.transaction(async (tx) => {
        await tx
          .update(workspace)
          .set({ archivedAt: new Date() })
          .where(eq(workspace.id, f.workspaceId))
        await tx.update(project).set({ archivedAt: new Date() }).where(eq(project.id, f.projectId))
      })
      await expect(readPublicFileShare({ grant: access.grant })).rejects.toMatchObject({
        code: 'not_found',
      })
      await db.transaction(async (tx) => {
        await tx.update(project).set({ archivedAt: null }).where(eq(project.id, f.projectId))
        await tx.update(workspace).set({ archivedAt: null }).where(eq(workspace.id, f.workspaceId))
      })
      const legacy = await uploadWorkspaceFile(
        f.workspaceId,
        f.ownerId,
        Buffer.from('Workspace link'),
        'legacy.txt',
        'text/plain'
      )
      const legacyShare = await upsertFileShare({
        workspaceId: f.workspaceId,
        fileId: legacy.id,
        userId: f.ownerId,
        isActive: true,
      })
      const legacyAccess = await authorizePublicFileShare({
        token: legacyShare.token,
        credential: { method: 'GET' },
      })
      if (!legacyAccess.authorized) throw new Error('Existing workspace share rejected')
      expect(
        (await sharedBytes(readPublicFileShareContent({ grant: legacyAccess.grant }))).toString()
      ).toBe('Workspace link')
    }
  )

  check(
    'public share page assets remain confined to explicit references in the canonical owner',
    async () => {
      const { updateProjectFileShare } = await import('@/lib/projects/files/application/shares')
      const { authorizePublicFileShare, readPublicFileShareContent, readPublicFileShareInline } =
        await import('@/lib/public-shares/application')
      const f = await fixture()
      const other = await fixture()
      const image = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9uoAAAAASUVORK5CYII=',
        'base64'
      )
      const asset = await createProjectFile.execute({
        principal: f.principal,
        input: {
          ...createInput(f.projectId, image.toString('base64')),
          encoding: 'base64',
          name: 'diagram.png',
          contentType: 'image/png',
        },
      })
      const sibling = await createProjectFile.execute({
        principal: f.principal,
        input: { ...createInput(f.projectId, 'Private sibling'), name: 'private.txt' },
      })
      const foreign = await createProjectFile.execute({
        principal: other.principal,
        input: createInput(other.projectId),
      })
      const source = await createProjectFile.execute({
        principal: f.principal,
        input: {
          ...createInput(
            f.projectId,
            `---\ntitle: Architecture\n---\n\n![Diagram](sim:file/${asset.file.id})`
          ),
          name: 'Architecture',
          contentType: 'text/x-sim-page',
        },
      })
      const { share } = await updateProjectFileShare.execute({
        principal: f.principal,
        input: { projectId: f.projectId, fileId: source.file.id, isActive: true },
      })
      const access = await authorizePublicFileShare({
        token: share.token,
        credential: { method: 'GET' },
      })
      if (!access.authorized) throw new Error('Public page rejected')
      const rendered = await readPublicFileShareContent({ grant: access.grant })
      expect(rendered.contentType).toBe('text/html')
      expect((await sharedBytes(rendered)).toString()).toContain(
        `data:image/png;base64,${image.toString('base64')}`
      )
      expect(
        (await readPublicFileShareInline({ grant: access.grant, fileId: asset.file.id })).buffer
      ).toEqual(image)
      for (const fileId of [sibling.file.id, foreign.file.id])
        await expect(
          readPublicFileShareInline({ grant: access.grant, fileId })
        ).rejects.toMatchObject({ code: 'not_found' })
      await updateProjectFileContent.execute({
        principal: f.principal,
        input: {
          projectId: f.projectId,
          fileId: source.file.id,
          content: `---\ntitle: Architecture\n---\n\n![Foreign](sim:file/${foreign.file.id})`,
          encoding: 'utf-8',
        },
      })
      await expect(readPublicFileShareContent({ grant: access.grant })).rejects.toMatchObject({
        code: 'not_found',
      })
    }
  )
})

afterAll(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const f of fixtures) {
    await db.delete(idempotencyKey).where(sql`${idempotencyKey.key} LIKE ${`%${f.projectId}%`}`)
    await db
      .delete(outboxEvent)
      .where(
        sql`${outboxEvent.payload}::jsonb ->> 'key' LIKE ${`project/${f.projectId}/%`} OR ${outboxEvent.payload}::jsonb -> 'owner' ->> 'entityId' = ${f.projectId}`
      )
    await db
      .delete(publicShare)
      .where(and(eq(publicShare.entityType, 'project'), eq(publicShare.entityId, f.projectId)))
    await db.delete(workspaceFiles).where(eq(workspaceFiles.projectId, f.projectId))
    await db.delete(folder).where(eq(folder.projectId, f.projectId))
    await deleteWorkspaceFixture(db, eq(workspace.id, f.workspaceId))
    await db.delete(subscription).where(eq(subscription.referenceId, f.organizationId))
    await db.delete(organization).where(eq(organization.id, f.organizationId))
    await db.delete(user).where(inArray(user.id, [f.ownerId, f.editorId]))
  }
  await rm(localStorageRoot, { recursive: true, force: true })
  const report =
    process.env.PROJECT_FILE_CONTENT_REPORT_PATH ?? 'test-results/project-file-content.json'
  await mkdir(dirname(report), { recursive: true })
  await writeFile(report, JSON.stringify({ checks }, null, 2))
  await db.$client.end()
})
