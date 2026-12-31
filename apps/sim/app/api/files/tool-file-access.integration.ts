import { mkdtempSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path, { dirname } from 'node:path'
import type { WorkflowExecutionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { member, organization, permissions, user, workspace, workspaceFiles } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createLogger } from '@sim/logger'
import { createExecutionContext } from '@sim/testing/factories/execution.factory'
import { setUploadDirServer, uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const { providerFetch } = vi.hoisted(() => {
  process.env.COPILOT_API_KEY ??= 'fixture-copilot-key'
  return { providerFetch: vi.fn() }
})
vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)
vi.mock('@/lib/core/network/outbound-fetch.server', () => ({ outboundFetch: providerFetch }))

import { assertUserFileContentAccess } from '@/lib/execution/payloads/materialization.server'
import { withPersonalFileOwner } from '@/lib/internal/tool-operations/personal-files.server'
import { getInternalToolOperationHandler } from '@/lib/internal/tool-operations/registry.server'
import type { InternalToolOperationContext } from '@/lib/internal/tool-operations/types'
import { uploadCopilotFile } from '@/lib/uploads/contexts/copilot'
import { uploadExecutionFile } from '@/lib/uploads/contexts/execution'
import { resolveFileInputToUrl, resolveInternalFileUrl } from '@/lib/uploads/utils/file.server'
import { assertToolFileAccess, verifyFileAccess } from '@/app/api/files/authorization'
import { MothershipBlockHandler } from '@/executor/handlers/mothership/handler'
import type { ExecutionContext } from '@/executor/types'
import { FileToolProcessor } from '@/executor/utils/file-tool-processor'
import type { SerializedBlock } from '@/serializer/types'
import type { ToolDefinition } from '@/tools/types'

/**
 * An unattended run reads files as the org owner, so the run's workspace must bound the read and
 * the owner's personal files must stay out of it.
 */

const logger = createLogger('ToolFileAccessIntegration')
const organizationId = generateId()
const ownerId = generateId()
const colleagueId = generateId()
const memberId = generateId()
const runWorkspaceId = generateId()
const otherWorkspaceId = generateId()
const otherFileKey = `workspace/${otherWorkspaceId}/${Date.now()}-${generateId()}-secret.pdf`
const otherExecutionKey = `execution/${otherWorkspaceId}/${generateId()}/${generateId()}/out.txt`
const uploadDirectory = mkdtempSync(path.join(tmpdir(), 'sim-tool-file-access-'))
const runWorkflowId = generateId()
const personalBytes = 'owner personal file'
const checks: { name: string; status: string; error?: string }[] = []

beforeAll(async () => {
  setUploadDirServer(uploadDirectory)
  await db.insert(user).values(
    [ownerId, colleagueId, memberId].map((id) => ({
      id,
      email: `${id}@tool-file-access.invalid`,
      name: 'Tool file access fixture',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db.insert(organization).values({ id: organizationId, name: 'Org', slug: organizationId })
  await db.insert(member).values([
    { id: generateId(), organizationId, userId: ownerId, role: 'owner' },
    { id: generateId(), organizationId, userId: colleagueId, role: 'member' },
    { id: generateId(), organizationId, userId: memberId, role: 'member' },
  ])
  await insertWorkspaceFixture(db, [
    {
      id: runWorkspaceId,
      ownerId: memberId,
      billedAccountUserId: ownerId,
      organizationId,
      name: 'Member workspace',
    },
    {
      id: otherWorkspaceId,
      ownerId: colleagueId,
      billedAccountUserId: ownerId,
      organizationId,
      name: 'Colleague workspace',
    },
  ])
  await db.insert(permissions).values([
    {
      id: generateId(),
      userId: memberId,
      entityType: 'workspace',
      entityId: runWorkspaceId,
      permissionType: 'admin',
    },
    {
      id: generateId(),
      userId: colleagueId,
      entityType: 'workspace',
      entityId: otherWorkspaceId,
      permissionType: 'admin',
    },
  ])
  await db.insert(workspaceFiles).values({
    id: generateId(),
    key: otherFileKey,
    userId: colleagueId,
    workspaceId: otherWorkspaceId,
    context: 'workspace',
    originalName: 'secret.pdf',
    contentType: 'application/pdf',
    sizeBytes: 1,
  })
})

afterAll(async () => {
  try {
    await db.delete(workspaceFiles).where(inArray(workspaceFiles.userId, [ownerId, colleagueId]))
    await deleteWorkspaceFixture(db, inArray(workspace.id, [runWorkspaceId, otherWorkspaceId]))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, [ownerId, colleagueId, memberId]))
  } finally {
    await db.$client.end()
    await rm(uploadDirectory, { recursive: true, force: true })
    const reportPath = process.env.TOOL_FILE_ACCESS_REPORT_PATH
    if (reportPath) {
      await mkdir(dirname(reportPath), { recursive: true })
      await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
    }
  }
})

async function check(name: string, run: () => Promise<void>) {
  try {
    await run()
    checks.push({ name, status: 'passed' })
  } catch (error) {
    checks.push({ name, status: 'failed', error: getErrorMessage(error) })
    throw error
  }
}

async function readerCanRead(key: string, userId: string, workspaceId: string | undefined) {
  return (await assertToolFileAccess(key, { userId, workspaceId }, 'request', logger)) === null
}

it('binds an integration block file read to the run workspace, not the billed account', async () => {
  await check('billed org owner cannot read another workspace file from a member run', async () => {
    expect(await readerCanRead(otherFileKey, ownerId, runWorkspaceId)).toBe(false)
  })
  await check('billed org owner cannot read another workspace execution file', async () => {
    expect(await readerCanRead(otherExecutionKey, ownerId, runWorkspaceId)).toBe(false)
  })
  await check('a read with no run workspace gets no workspace grant', async () => {
    expect(await readerCanRead(otherFileKey, ownerId, undefined)).toBe(false)
  })
  await check('the file owning workspace run still reads it', async () => {
    expect(await readerCanRead(otherFileKey, ownerId, otherWorkspaceId)).toBe(true)
    expect(await readerCanRead(otherExecutionKey, ownerId, otherWorkspaceId)).toBe(true)
  })
  await check('billed org owner cannot presign another workspace file by serve URL', async () => {
    const resolution = await resolveInternalFileUrl(
      `/api/files/serve/${otherFileKey}`,
      { userId: ownerId, workspaceId: runWorkspaceId },
      'request',
      logger
    )
    expect(resolution.error?.status).toBe(404)
  })
})

/** A tool call as `userId`, in a run `principal` started. */
function runContext(
  userId: string,
  principal: WorkflowExecutionPrincipal,
  workspaceId = runWorkspaceId
): InternalToolOperationContext {
  const executionId = generateId()
  return {
    userId,
    workspaceId,
    workflowId: runWorkflowId,
    executionId,
    executorDelegationOrigin: { workflowId: runWorkflowId, executionId, principal },
  }
}

const schedule: WorkflowExecutionPrincipal = {
  kind: 'system',
  serviceId: 'schedule',
  workspaceId: runWorkspaceId,
  workflowId: runWorkflowId,
}
const workspaceKey: WorkflowExecutionPrincipal = {
  kind: 'workspace_api_key',
  workspaceId: runWorkspaceId,
  keyId: 'key',
  access: 'write',
}
const ownerSession: WorkflowExecutionPrincipal = {
  kind: 'session',
  userId: ownerId,
  sessionId: 'session',
}
/** A scheduled Assistant turn: no run principal, and no one's access grants count. */
const scheduledAssistantTurn: InternalToolOperationContext = {
  userId: ownerId,
  workspaceId: runWorkspaceId,
  workflowId: '',
  governedUserId: ownerId,
  governedSubjectHoldsGrants: false,
  copilotToolExecution: true,
  executorDelegationOrigin: { subjectUserId: ownerId, workflowId: '' },
}
const directCall: InternalToolOperationContext = {
  userId: ownerId,
  workspaceId: runWorkspaceId,
  workflowId: '',
}

type StoredFile = Awaited<ReturnType<typeof uploadCopilotFile>>

/** Sends `file` through a real integration tool; returns the status and what the provider got. */
async function sendWithTool(file: StoredFile, context: InternalToolOperationContext) {
  providerFetch.mockReset()
  providerFetch.mockImplementation(async () => Response.json({ name: file.name }))
  const handler = await getInternalToolOperationHandler('dropbox_upload')
  const result = await handler?.({
    toolId: 'dropbox_upload',
    input: { accessToken: 'token', path: '/file.txt', file },
    headers: new Headers(),
    context,
    requestId: 'request',
  })
  const body = providerFetch.mock.calls[0]?.[1]?.body
  return {
    status: result instanceof Response ? result.status : undefined,
    sent: body === undefined ? null : await new Response(body).text(),
  }
}

/** Runs an Assistant block with `file` attached; returns the attachments its request carried. */
async function attachToAssistantBlock(file: StoredFile, principal: WorkflowExecutionPrincipal) {
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ content: 'done', toolCalls: [] })
  )
  vi.stubGlobal('fetch', request)
  const context: ExecutionContext = {
    ...createExecutionContext({ workflowId: runWorkflowId, executionId: generateId() }),
    userId: ownerId,
    workspaceId: runWorkspaceId,
    principal,
  }
  context.executorDelegationOrigin = { workflowId: runWorkflowId, principal }
  context.metadata.billingAttribution = {
    actorUserId: ownerId,
    workspaceId: runWorkspaceId,
    organizationId,
    billedAccountUserId: ownerId,
    billingEntity: { type: 'organization', id: organizationId },
    billingPeriod: { start: '2026-07-01T00:00:00.000Z', end: '2026-08-01T00:00:00.000Z' },
    payerSubscription: null,
  }
  const block: SerializedBlock = {
    id: 'assistant',
    metadata: { id: 'mothership', name: 'Assistant' },
    position: { x: 0, y: 0 },
    config: { tool: 'mothership', params: {} },
    inputs: {},
    outputs: {},
    enabled: true,
  }
  try {
    await new MothershipBlockHandler().execute(context, block, { prompt: 'Read it', files: [file] })
    return JSON.parse(String(request.mock.calls[0]?.[1].body)).fileAttachments
  } finally {
    vi.unstubAllGlobals()
  }
}

it('keeps a stand-in user personal files out of the run', async () => {
  const personal = await uploadCopilotFile({
    buffer: Buffer.from(personalBytes),
    fileName: 'personal.txt',
    contentType: 'text/plain',
    userId: ownerId,
  })

  await check('a scheduled run cannot send the billed owner personal file', async () => {
    expect(await sendWithTool(personal, runContext(ownerId, schedule))).toEqual({
      status: 404,
      sent: null,
    })
  })
  await check('a workspace API key run cannot send it', async () => {
    expect(await sendWithTool(personal, runContext(ownerId, workspaceKey))).toEqual({
      status: 404,
      sent: null,
    })
  })
  await check('an unattended Agent cannot attach it', async () => {
    const read = (principal: WorkflowExecutionPrincipal) =>
      assertUserFileContentAccess(personal, {
        principal,
        userId: ownerId,
        workspaceId: runWorkspaceId,
      })
    await expect(read(schedule)).rejects.toThrow('File is not available in this execution.')
    await expect(read(ownerSession)).resolves.toBeUndefined()
  })
  await check('an unattended Assistant block cannot attach it, and the owner can', async () => {
    await expect(attachToAssistantBlock(personal, schedule)).rejects.toThrow(
      'File is not available in this execution.'
    )
    expect(JSON.stringify(await attachToAssistantBlock(personal, ownerSession))).toContain(
      Buffer.from(personalBytes).toString('base64')
    )
  })
  await check('an unattended run cannot mint a link to it, and the owner can', async () => {
    const reader = { userId: ownerId, workspaceId: runWorkspaceId }
    const statuses = (principal: WorkflowExecutionPrincipal) =>
      withPersonalFileOwner(runContext(ownerId, principal), async () => {
        const links = [
          await resolveInternalFileUrl(personal.url, reader, 'request', logger),
          await resolveFileInputToUrl({ ...reader, file: personal, requestId: 'request', logger }),
        ]
        return links.map(({ fileUrl, error }) => (fileUrl ? 200 : error?.status))
      })
    expect(await statuses(schedule)).toEqual([404, 404])
    expect(await statuses(ownerSession)).toEqual([200, 200])
  })
  await check('labelling it a general upload does not get around the rule', async () => {
    const canRead = (personalFiles: boolean) =>
      verifyFileAccess(personal.key, ownerId, undefined, 'general', {
        workspaceId: runWorkspaceId,
        personalFiles,
      })
    expect(await canRead(false)).toBe(false)
    expect(await canRead(true)).toBe(true)
  })
  await check('the owner, their Assistant turns and their direct calls still send it', async () => {
    const sent = { status: 200, sent: personalBytes }
    expect(await sendWithTool(personal, runContext(ownerId, ownerSession))).toEqual(sent)
    expect(await sendWithTool(personal, scheduledAssistantTurn)).toEqual(sent)
    expect(await sendWithTool(personal, directCall)).toEqual(sent)
  })
  await check('another member cannot send it', async () => {
    const memberSession = { ...ownerSession, userId: memberId }
    expect((await sendWithTool(personal, runContext(memberId, memberSession))).status).toBe(404)
  })
  await check('an unattended run still sends its own workspace output', async () => {
    const context = runContext(ownerId, schedule)
    const output = await uploadExecutionFile(
      {
        workspaceId: runWorkspaceId,
        workflowId: runWorkflowId,
        executionId: context.executionId ?? '',
      },
      Buffer.from('run output'),
      'output.txt',
      'text/plain',
      ownerId
    )
    expect(
      await sendWithTool({ ...output, context: 'copilot', mimeType: 'text/plain' }, context)
    ).toEqual({ status: 200, sent: 'run output' })
  })
})

it('binds a file URL a tool returns to the run', async () => {
  const tool: ToolDefinition = {
    id: 'fixture_tool',
    name: 'Fixture',
    description: 'Returns a file by URL',
    version: '1.0.0',
    effect: 'read',
    params: {},
    outputs: { file: { type: 'file', description: 'File' } },
  }
  const store = async (workspaceId: string) =>
    uploadExecutionFile(
      { workspaceId, workflowId: runWorkflowId, executionId: generateId() },
      Buffer.from('tool output'),
      'output.txt',
      'text/plain',
      ownerId
    )
  const process = (url: string, context: InternalToolOperationContext) =>
    FileToolProcessor.processToolOutputs({ file: { name: 'output.txt', url } }, tool, context)

  const other = await store(otherWorkspaceId)
  const own = await store(runWorkspaceId)
  const personal = await uploadCopilotFile({
    buffer: Buffer.from(personalBytes),
    fileName: 'personal.txt',
    contentType: 'text/plain',
    userId: ownerId,
  })

  await check('another workspace file URL is refused', async () => {
    await expect(process(other.url, runContext(ownerId, schedule))).rejects.toThrow('Access denied')
  })
  await check('the owner personal file URL is refused in an unattended run', async () => {
    await expect(process(personal.url, runContext(ownerId, schedule))).rejects.toThrow(
      'Access denied'
    )
  })
  await check('a file URL the run may read is stored', async () => {
    const stored = { file: expect.objectContaining({ name: 'output.txt', size: 11 }) }
    expect(await process(own.url, runContext(ownerId, schedule))).toEqual(stored)
    expect(await process(personal.url, runContext(ownerId, ownerSession))).toEqual({
      file: expect.objectContaining({ size: personalBytes.length }),
    })
  })
})
