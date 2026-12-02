/** Comment threads on workspace files: who may write, change, and resolve them, and who is emailed. */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { db } from '@sim/db'
import {
  auditLog,
  member,
  organization,
  permissionGroup,
  permissionGroupMember,
  permissionGroupWorkspace,
  permissions,
  user,
  workspace,
  workspaceFileComment,
  workspaceFiles,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)

const sentEmails = vi.hoisted(() => [] as { to: string; subject: string }[])
vi.mock('@/lib/messaging/email/mailer', () => ({
  sendEmail: async (options: { to: string; subject: string }) => {
    sentEmails.push({ to: options.to, subject: options.subject })
    return { success: true, message: 'captured' }
  },
}))
vi.mock('@/lib/realtime/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/realtime/notify')>()),
  notifyFileCommentsChanged: async () => {},
}))

import {
  InsufficientWorkspacePermissionsError,
  NoWorkspaceAccessError,
} from '@/lib/core/application'
import {
  createWorkspaceFileCommentThread,
  deleteWorkspaceFileComment,
  editWorkspaceFileComment,
  listWorkspaceFileComments,
  notifyWorkspaceFileMention,
  replyToWorkspaceFileCommentThread,
  resolveWorkspaceFileCommentThread,
} from '@/lib/workspace-files/application/file-comments'
import {
  FILE_COMMENT_COMMENTS_PER_THREAD_MAX,
  formatPersonMention,
} from '@/lib/workspace-files/comments/format'

const ownerId = generateId()
const writerId = generateId()
const readerId = generateId()
const outsiderId = generateId()
const organizationId = generateId()
const workspaceId = generateId()
const fileId = generateId()
const otherFileId = generateId()
const imageFileId = generateId()
const groupId = generateId()
const userIds = [ownerId, writerId, readerId, outsiderId]
const checks: { name: string; status: string; durationMs: number; error?: string }[] = []

const ANCHOR = { exact: 'the budget', prefix: 'We need ', suffix: ' by Tuesday.' }
const emailOf = (id: string) => `${id}@file-comments.invalid`
const session = (userId: string) => createSessionPrincipal({ userId })
const onFile = (id = fileId) => ({ fileId: id, assertedWorkspaceId: workspaceId })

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

async function openThread(authorId: string, body = 'Can we confirm this?', id = fileId) {
  const { thread } = await createWorkspaceFileCommentThread.execute({
    principal: session(authorId),
    input: { ...onFile(id), anchor: ANCHOR, body },
  })
  return thread
}

beforeAll(async () => {
  await db.insert(user).values(
    userIds.map((id) => ({
      id,
      name: `Comment fixture ${id.slice(0, 6)}`,
      email: emailOf(id),
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db.insert(organization).values({
    id: organizationId,
    name: 'File comments',
    slug: organizationId,
    createdAt: new Date(),
  })
  await db.insert(member).values([
    { id: generateId(), organizationId, userId: ownerId, role: 'owner', createdAt: new Date() },
    { id: generateId(), organizationId, userId: readerId, role: 'member', createdAt: new Date() },
  ])
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    organizationId,
    ownerId,
    billedAccountUserId: ownerId,
    workspaceMode: 'organization',
    name: 'File comments',
  })
  await db.insert(permissions).values([
    {
      id: generateId(),
      entityType: 'workspace',
      entityId: workspaceId,
      userId: writerId,
      permissionType: 'write',
    },
    {
      id: generateId(),
      entityType: 'workspace',
      entityId: workspaceId,
      userId: readerId,
      permissionType: 'read',
    },
  ])
  await db.insert(workspaceFiles).values(
    [fileId, otherFileId].map((id) => ({
      id,
      key: `workspace/${workspaceId}/${id}-plan.md`,
      userId: ownerId,
      workspaceId,
      context: 'workspace',
      originalName: `${id}-plan.md`,
      contentType: 'text/markdown',
      sizeBytes: 512,
    }))
  )
  await db.insert(workspaceFiles).values({
    id: imageFileId,
    key: `workspace/${workspaceId}/${imageFileId}-logo.png`,
    userId: ownerId,
    workspaceId,
    context: 'workspace',
    originalName: 'logo.png',
    contentType: 'image/png',
    sizeBytes: 512,
  })
  await db.insert(permissionGroup).values({
    id: groupId,
    organizationId,
    createdBy: ownerId,
    name: 'Comment files fixture',
    config: {},
  })
  await db.insert(permissionGroupWorkspace).values({
    id: generateId(),
    permissionGroupId: groupId,
    workspaceId,
    organizationId,
  })
  await db.insert(permissionGroupMember).values({
    id: generateId(),
    permissionGroupId: groupId,
    organizationId,
    userId: readerId,
  })
})

beforeEach(() => {
  sentEmails.length = 0
})

afterAll(async () => {
  const reportPath =
    process.env.FILE_COMMENTS_REPORT_PATH ?? resolve('test-results/file-comments.json')
  await mkdir(dirname(reportPath), { recursive: true })
  await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
  await db.delete(auditLog).where(eq(auditLog.workspaceId, workspaceId))
  await db.delete(permissionGroup).where(eq(permissionGroup.id, groupId))
  await db
    .delete(workspaceFiles)
    .where(inArray(workspaceFiles.id, [fileId, otherFileId, imageFileId]))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, userIds))
})

check('a read-only member can open a thread and reply, and both appear in the list', async () => {
  const thread = await openThread(readerId)
  await replyToWorkspaceFileCommentThread.execute({
    principal: session(writerId),
    input: { ...onFile(), threadId: thread.id, body: 'Confirmed.' },
  })
  const { threads } = await listWorkspaceFileComments.execute({
    principal: session(readerId),
    input: onFile(),
  })
  const listed = threads.find((candidate) => candidate.id === thread.id)
  expect(listed?.comments.map((comment) => comment.author?.id)).toEqual([readerId, writerId])
})

check('a non-member can neither read nor write comments', async () => {
  await expect(
    listWorkspaceFileComments.execute({ principal: session(outsiderId), input: onFile() })
  ).rejects.toBeInstanceOf(NoWorkspaceAccessError)
  await expect(openThread(outsiderId)).rejects.toBeInstanceOf(NoWorkspaceAccessError)
})

check(
  'a thread on one file cannot be replied to, changed, or resolved through another file',
  async () => {
    const thread = await openThread(writerId, 'On the other file', otherFileId)
    const commentId = thread.comments[0].id
    await expect(
      editWorkspaceFileComment.execute({
        principal: session(writerId),
        input: { ...onFile(), threadId: thread.id, commentId, body: 'Wrong file' },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      deleteWorkspaceFileComment.execute({
        principal: session(writerId),
        input: { ...onFile(), threadId: thread.id, commentId },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      replyToWorkspaceFileCommentThread.execute({
        principal: session(writerId),
        input: { ...onFile(), threadId: thread.id, body: 'Wrong file' },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      resolveWorkspaceFileCommentThread.execute({
        principal: session(ownerId),
        input: { ...onFile(), threadId: thread.id, resolved: true },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
  }
)

check(
  'only the author can edit or delete a comment, whatever the role of whoever tries',
  async () => {
    const thread = await openThread(readerId)
    const [opener] = thread.comments
    for (const intruder of [writerId, ownerId]) {
      await expect(
        editWorkspaceFileComment.execute({
          principal: session(intruder),
          input: { ...onFile(), threadId: thread.id, commentId: opener.id, body: 'Rewritten' },
        })
      ).rejects.toMatchObject({ code: 'forbidden' })
      await expect(
        deleteWorkspaceFileComment.execute({
          principal: session(intruder),
          input: { ...onFile(), threadId: thread.id, commentId: opener.id },
        })
      ).rejects.toMatchObject({ code: 'forbidden' })
    }
    const { thread: edited } = await editWorkspaceFileComment.execute({
      principal: session(readerId),
      input: { ...onFile(), threadId: thread.id, commentId: opener.id, body: 'Reworded' },
    })
    expect(edited.comments[0]).toMatchObject({ body: 'Reworded', editedAt: expect.any(Date) })
  }
)

check('deleting a reply keeps the thread; deleting its opener removes every reply', async () => {
  const thread = await openThread(writerId)
  const { thread: replied } = await replyToWorkspaceFileCommentThread.execute({
    principal: session(readerId),
    input: { ...onFile(), threadId: thread.id, body: 'A reply' },
  })
  const reply = replied.comments[1]
  const afterReply = await deleteWorkspaceFileComment.execute({
    principal: session(readerId),
    input: { ...onFile(), threadId: thread.id, commentId: reply.id },
  })
  expect(afterReply.thread?.comments).toHaveLength(1)

  await replyToWorkspaceFileCommentThread.execute({
    principal: session(readerId),
    input: { ...onFile(), threadId: thread.id, body: 'Another reply' },
  })
  const afterOpener = await deleteWorkspaceFileComment.execute({
    principal: session(writerId),
    input: { ...onFile(), threadId: thread.id, commentId: thread.comments[0].id },
  })
  expect(afterOpener.thread).toBeNull()
  const orphans = await db
    .select({ id: workspaceFileComment.id })
    .from(workspaceFileComment)
    .where(eq(workspaceFileComment.threadId, thread.id))
  expect(orphans).toEqual([])
})

check('a reader resolves only threads they opened; a writer resolves any thread', async () => {
  const writersThread = await openThread(writerId)
  await expect(
    resolveWorkspaceFileCommentThread.execute({
      principal: session(readerId),
      input: { ...onFile(), threadId: writersThread.id, resolved: true },
    })
  ).rejects.toMatchObject({ code: 'forbidden' })

  const readersThread = await openThread(readerId)
  const { thread: resolvedByOpener } = await resolveWorkspaceFileCommentThread.execute({
    principal: session(readerId),
    input: { ...onFile(), threadId: readersThread.id, resolved: true },
  })
  expect(resolvedByOpener.resolvedBy?.id).toBe(readerId)

  const { thread: reopened } = await resolveWorkspaceFileCommentThread.execute({
    principal: session(writerId),
    input: { ...onFile(), threadId: readersThread.id, resolved: false },
  })
  expect(reopened).toMatchObject({ resolvedAt: null, resolvedBy: null })
})

check('concurrent replies never push a thread past its comment cap', async () => {
  const thread = await openThread(writerId)
  await db.insert(workspaceFileComment).values(
    Array.from({ length: FILE_COMMENT_COMMENTS_PER_THREAD_MAX - 2 }, () => ({
      id: generateId(),
      threadId: thread.id,
      workspaceId,
      authorId: writerId,
      body: 'Filler',
    }))
  )
  const attempts = await Promise.allSettled(
    Array.from({ length: 4 }, () =>
      replyToWorkspaceFileCommentThread.execute({
        principal: session(readerId),
        input: { ...onFile(), threadId: thread.id, body: 'Racing reply' },
      })
    )
  )
  expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1)
  for (const attempt of attempts) {
    if (attempt.status === 'rejected') expect(attempt.reason).toMatchObject({ code: 'conflict' })
  }
  const rows = await db
    .select({ id: workspaceFileComment.id })
    .from(workspaceFileComment)
    .where(eq(workspaceFileComment.threadId, thread.id))
  expect(rows).toHaveLength(FILE_COMMENT_COMMENTS_PER_THREAD_MAX)
})

check('mentions email members with access, never the author or a non-member', async () => {
  await openThread(
    writerId,
    [
      formatPersonMention(readerId, 'Reader'),
      formatPersonMention(outsiderId, 'Outsider'),
      formatPersonMention(writerId, 'Me'),
      'please check',
    ].join(' ')
  )
  expect(sentEmails.map((email) => email.to)).toEqual([emailOf(readerId)])
})

check(
  'a reply emails earlier participants, and an edit emails only newly mentioned people',
  async () => {
    const thread = await openThread(readerId)
    await replyToWorkspaceFileCommentThread.execute({
      principal: session(writerId),
      input: { ...onFile(), threadId: thread.id, body: 'Looking now' },
    })
    expect(sentEmails.map((email) => email.to)).toEqual([emailOf(readerId)])

    sentEmails.length = 0
    const { thread: replied } = await replyToWorkspaceFileCommentThread.execute({
      principal: session(writerId),
      input: {
        ...onFile(),
        threadId: thread.id,
        body: `${formatPersonMention(readerId, 'Reader')} done`,
      },
    })
    sentEmails.length = 0
    await editWorkspaceFileComment.execute({
      principal: session(writerId),
      input: {
        ...onFile(),
        threadId: thread.id,
        commentId: replied.comments[2].id,
        body: `${formatPersonMention(readerId, 'Reader')} ${formatPersonMention(ownerId, 'Owner')} done`,
      },
    })
    expect(sentEmails.map((email) => email.to)).toEqual([emailOf(ownerId)])
  }
)

check('only a member who can edit the file may send a document mention', async () => {
  await expect(
    notifyWorkspaceFileMention.execute({
      principal: session(readerId),
      input: { ...onFile(), userId: writerId, excerpt: 'Ping' },
    })
  ).rejects.toBeInstanceOf(InsufficientWorkspacePermissionsError)
  await notifyWorkspaceFileMention.execute({
    principal: session(writerId),
    input: { ...onFile(), userId: readerId, excerpt: 'Ping' },
  })
  expect(sentEmails.map((email) => email.to)).toEqual([emailOf(readerId)])
})

check('a member whose Files access is withheld is never emailed about a mention', async () => {
  const mentionReader = `${formatPersonMention(readerId, 'Reader')} please check`
  await db
    .update(permissionGroup)
    .set({ config: { hideFilesTab: true } })
    .where(eq(permissionGroup.id, groupId))
  try {
    await openThread(writerId, mentionReader)
    expect(sentEmails.map((email) => email.to)).not.toContain(emailOf(readerId))
  } finally {
    await db.update(permissionGroup).set({ config: {} }).where(eq(permissionGroup.id, groupId))
  }
  await openThread(writerId, mentionReader)
  expect(sentEmails.map((email) => email.to)).toContain(emailOf(readerId))
})

check('comment threads are refused on a file that is not Markdown', async () => {
  await expect(openThread(writerId, 'On an image', imageFileId)).rejects.toMatchObject({
    code: 'validation',
  })
})
