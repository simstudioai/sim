import type { ResourceDelegatedPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { copilotChats, member, permissions, project, workspace } from '@sim/db/schema'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { beforeEach, describe, expect, vi } from 'vitest'
import { createCopilotResourceAdmission } from '@/lib/mothership/auth/application-delegation'
import { AgentCliRawResult } from '@/lib/mothership/generated/agent-cli'
import type { ToolExecutionContext } from '@/lib/mothership/tool-executor/types'
import { executeSimCli } from '@/lib/mothership/tools/handlers/sim-cli'
import {
  check,
  discoveryPrincipal,
  fixture,
  registerProjectFoundationHooks,
} from '@/lib/projects/__integration__/foundation.test-helpers'
import { prepareProjectsForAccountDeletion } from '@/lib/projects/account-deletion'
import { archiveProject, listProjects, renameProject } from '@/lib/projects/application'

const isolated = await vi.hoisted(async () => {
  process.env.ADMIN_API_KEY = 'project-fixture-admin-key'
  const { execFileSync } = await import('node:child_process')
  const { fileURLToPath } = await import('node:url')
  const { readTestDatabaseUrl } = await import('@sim/db/testing/test-infrastructure')
  const { generateId } = await import('@sim/utils/id')
  const { default: postgres } = await import('postgres')
  const admin = postgres(readTestDatabaseUrl(), { max: 1 })
  const name = `project_foundation_test_${generateId().replaceAll('-', '')}`
  const url = new URL(readTestDatabaseUrl())
  url.pathname = `/${name}`
  const databaseUrl = url.toString()
  await admin.unsafe(`CREATE DATABASE "${name}"`)
  const client = postgres(databaseUrl, { max: 1, onnotice: () => undefined })
  try {
    await client.unsafe(
      'CREATE EXTENSION vector; CREATE EXTENSION btree_gin; CREATE EXTENSION pg_trgm'
    )
    execFileSync('bun', ['--no-env-file', 'scripts/migrate.ts'], {
      cwd: fileURLToPath(new URL('../../../../../packages/db/', import.meta.url)),
      env: { ...process.env, DATABASE_URL: databaseUrl, MIGRATION_DATABASE_URL: databaseUrl },
      stdio: 'pipe',
      timeout: 120_000,
    })
    process.env.DATABASE_URL = databaseUrl
    return { admin, name, databaseUrl, client }
  } catch (error) {
    await client.end()
    await admin.unsafe(`DROP DATABASE "${name}" WITH (FORCE)`)
    await admin.end()
    throw error
  }
})

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)

registerProjectFoundationHooks(
  isolated,
  'PROJECT_FOUNDATION_TEARDOWN_DISCOVERY_REPORT_PATH',
  'project-foundation-teardown-discovery.json'
)

describe('Project foundation at the database and application boundary', () => {
  check(
    'account teardown transfers surviving Projects and atomically removes wholly private Projects',
    async () => {
      const f = await fixture(false)
      await db.insert(permissions).values({
        id: generateId(),
        userId: f.teammateId,
        entityType: 'workspace',
        entityId: f.ids[1],
        permissionType: 'admin',
      })
      await db.transaction(async (tx) => {
        expect(await prepareProjectsForAccountDeletion(tx, f.ownerId, [f.ids[0]])).toEqual([])
        await tx.delete(workspace).where(eq(workspace.id, f.ids[0]))
      })
      const [survivor] = await db.select().from(project).where(eq(project.id, f.projectId))
      expect(survivor.ownerId).toBe(f.teammateId)
      const privateProject = await fixture(false, 1)
      await expect(
        db.transaction(async (tx) => {
          const projectIds = await prepareProjectsForAccountDeletion(
            tx,
            privateProject.ownerId,
            privateProject.ids
          )
          expect(projectIds).toEqual([privateProject.projectId])
          expect(
            await tx.select().from(project).where(eq(project.id, privateProject.projectId))
          ).toHaveLength(1)
          throw new Error('Workspace deletion refused')
        })
      ).rejects.toThrow('Workspace deletion refused')
      expect(
        await db
          .select({ projectId: workspace.projectId })
          .from(workspace)
          .where(inArray(workspace.id, privateProject.ids))
      ).toEqual([{ projectId: privateProject.projectId }])
      expect(
        await db
          .select({ workspaceId: workspace.id })
          .from(workspace)
          .where(eq(workspace.projectId, privateProject.projectId))
      ).toEqual([{ workspaceId: privateProject.ids[0] }])
      await db.transaction(async (tx) => {
        const projectIds = await prepareProjectsForAccountDeletion(
          tx,
          privateProject.ownerId,
          privateProject.ids
        )
        expect(projectIds).toEqual([privateProject.projectId])
        await tx.delete(workspace).where(inArray(workspace.id, privateProject.ids))
        await tx.delete(project).where(inArray(project.id, projectIds))
      })
      expect(
        await db.select().from(project).where(eq(project.id, privateProject.projectId))
      ).toEqual([])
    }
  )
})

describe('Project discovery delegation', () => {
  beforeEach(() => {
    vi.stubEnv('PROJECTS', 'true')
  })
  const cliRequest = {
    invocation: { kind: 'service', name: 'list_user_projects', input: { limit: 100 } },
  }

  check(
    'explicit Project CLI ownership reaches the authorized file collection without workspace fallback',
    async () => {
      const state = await fixture(false)
      const context: ToolExecutionContext = {
        userId: state.ownerId,
        workflowId: '',
        workspaceId: state.ids[0],
        toolCallId: generateId(),
        copilotToolExecution: true,
        requestMode: 'agent',
        copilotResourceAdmission: createCopilotResourceAdmission({
          userId: state.ownerId,
          invocation: { kind: 'workspace', workspaceId: state.ids[0] },
        }),
      }
      const request = {
        fileOwner: { entityType: 'project', entityId: state.projectId },
        invocation: {
          kind: 'cli',
          argv: ['projects', 'files', 'list', state.projectId, '--output', 'json'],
        },
      }
      const result = await executeSimCli({ request }, context)
      expect(result.success, result.error).toBe(true)
      const output = AgentCliRawResult.parse(result.output)
      expect(output.exitCode, output.stderr).toBe(0)
      expect(JSON.parse(output.stdout)).toMatchObject({ data: [], nextCursor: null })
      const workspaceAttempt = await executeSimCli(
        {
          request: {
            ...request,
            invocation: { kind: 'cli', argv: ['files', 'list', '--output', 'json'] },
          },
        },
        context
      )
      expect(workspaceAttempt.success).toBe(false)
      expect(AgentCliRawResult.parse(workspaceAttempt.output).exitCode).not.toBe(0)
      const foreign = await fixture(false)
      const mismatch = await executeSimCli(
        {
          request: {
            ...request,
            invocation: {
              kind: 'cli',
              argv: ['projects', 'files', 'list', foreign.projectId, '--output', 'json'],
            },
          },
        },
        context
      )
      expect(mismatch.success).toBe(false)
      expect(AgentCliRawResult.parse(mismatch.output).exitCode).not.toBe(0)
    }
  )

  check(
    'CLI Project discovery carries admitted workspace identity to the real application boundary',
    async () => {
      const state = await fixture(false)
      const context: ToolExecutionContext = {
        userId: state.ownerId,
        workflowId: '',
        workspaceId: state.ids[0],
        toolCallId: generateId(),
        copilotToolExecution: true,
        requestMode: 'agent',
        copilotResourceAdmission: createCopilotResourceAdmission({
          userId: state.ownerId,
          invocation: { kind: 'workspace', workspaceId: state.ids[0] },
        }),
      }
      const result = await executeSimCli({ request: cliRequest }, context)
      expect(result.success, result.error).toBe(true)
      const output = AgentCliRawResult.parse(result.output)
      expect(JSON.parse(output.stdout)).toMatchObject({
        success: true,
        projects: [{ id: state.projectId }],
      })
      for (const patch of [
        { copilotResourceAdmission: undefined },
        { copilotResourceAdmission: structuredClone(context.copilotResourceAdmission) },
        { userId: state.outsiderId },
        { workspaceId: state.ids[1] },
        { mcpBlockId: generateId() },
        { boundWorkflowExecutionId: generateId() },
        { executorDelegationOrigin: { workflowId: generateId(), subjectUserId: state.ownerId } },
      ]) {
        const rejected = await executeSimCli(
          { request: cliRequest, copilotResourceAdmission: context.copilotResourceAdmission },
          { ...context, ...patch }
        )
        expect(rejected.success).toBe(false)
      }
      expect(
        (await executeSimCli({ request: { ...cliRequest, workspaceId: state.ids[1] } }, context))
          .success
      ).toBe(false)
    }
  )

  check(
    'CLI Project discovery without an environment binds the owned organization chat and rechecks revocation',
    async () => {
      const state = await fixture()
      const other = await fixture()
      const chatId = generateId()
      await db.insert(copilotChats).values({
        id: chatId,
        userId: state.ownerId,
        organizationId: state.organizationId,
        type: 'mothership',
        config: { conversationMode: 'agent' },
      })
      const context: ToolExecutionContext = {
        userId: state.ownerId,
        workflowId: '',
        organizationId: state.organizationId ?? undefined,
        chatOrganizationId: state.organizationId ?? undefined,
        chatId,
        toolCallId: generateId(),
        copilotToolExecution: true,
        requestMode: 'agent',
        copilotResourceAdmission: createCopilotResourceAdmission({
          userId: state.ownerId,
          invocation: { kind: 'chat', chatId },
        }),
      }
      const result = await executeSimCli({ request: cliRequest }, context)
      expect(result.success, result.error).toBe(true)
      expect(JSON.parse(AgentCliRawResult.parse(result.output).stdout)).toMatchObject({
        success: true,
        projects: [{ id: state.projectId }],
      })
      expect(
        (
          await executeSimCli(
            { request: cliRequest },
            {
              ...context,
              organizationId: other.organizationId ?? undefined,
              chatOrganizationId: other.organizationId ?? undefined,
            }
          )
        ).success
      ).toBe(false)
      await db
        .update(copilotChats)
        .set({ userId: state.outsiderId })
        .where(eq(copilotChats.id, chatId))
      expect((await executeSimCli({ request: cliRequest }, context)).success).toBe(false)
    }
  )

  check(
    'binds organization discovery to the current owned chat and rechecks membership',
    async () => {
      const first = await fixture()
      const second = await fixture()
      const chatId = generateId()
      await db.insert(copilotChats).values({
        id: chatId,
        userId: first.ownerId,
        organizationId: first.organizationId,
        type: 'mothership',
        config: { conversationMode: 'agent' },
      })
      await db.insert(permissions).values({
        id: generateId(),
        entityType: 'workspace',
        entityId: second.ids[0],
        userId: first.ownerId,
        permissionType: 'admin',
      })
      const principal: ResourceDelegatedPrincipal = {
        ...discoveryPrincipal(first.ownerId, first.ids[0]),
        serviceId: 'copilot',
        invocation: { kind: 'chat', chatId },
      }
      const result = await listProjects.execute({ principal, input: { limit: 100 } })
      expect(result.projects.map((entry) => entry.id)).toEqual([first.projectId])
      await expect(
        listProjects.execute({
          principal,
          input: { limit: 100, organizationId: second.organizationId ?? undefined },
        })
      ).rejects.toThrow()
      await expect(
        listProjects.execute({
          principal: { ...principal, subjectUserId: first.outsiderId },
          input: { limit: 100 },
        })
      ).rejects.toThrow()
      await db
        .update(copilotChats)
        .set({ config: { conversationMode: 'assistant' } })
        .where(eq(copilotChats.id, chatId))
      await expect(listProjects.execute({ principal, input: { limit: 100 } })).rejects.toThrow()
      await db
        .update(copilotChats)
        .set({ config: { conversationMode: 'agent' } })
        .where(eq(copilotChats.id, chatId))
      if (first.organizationId)
        await db
          .delete(member)
          .where(
            and(eq(member.organizationId, first.organizationId), eq(member.userId, first.ownerId))
          )
      await expect(listProjects.execute({ principal, input: { limit: 100 } })).rejects.toThrow()
    }
  )

  check(
    'keeps discovery inside the origin organization without granting lifecycle access',
    async () => {
      const first = await fixture()
      const second = await fixture()
      await db.insert(permissions).values({
        id: generateId(),
        entityType: 'workspace',
        entityId: second.ids[0],
        userId: first.ownerId,
        permissionType: 'admin',
      })
      const principal = discoveryPrincipal(first.ownerId, first.ids[0])
      const result = await listProjects.execute({ principal, input: { limit: 100 } })
      expect(result.projects.map((entry) => entry.id)).toEqual([first.projectId])
      await expect(
        renameProject.execute({ principal, input: { projectId: first.projectId, name: 'Denied' } })
      ).rejects.toThrow()
      await expect(
        archiveProject.execute({ principal, input: { projectId: first.projectId } })
      ).rejects.toThrow()
      await db
        .delete(permissions)
        .where(and(eq(permissions.userId, first.ownerId), inArray(permissions.entityId, first.ids)))
      if (first.organizationId)
        await db
          .delete(member)
          .where(
            and(eq(member.organizationId, first.organizationId), eq(member.userId, first.ownerId))
          )
      await expect(listProjects.execute({ principal, input: { limit: 100 } })).rejects.toThrow()
    }
  )

  check(
    'rejects expired, malformed, wrong-audience and entity-scoped discovery delegation',
    async () => {
      const state = await fixture()
      const principal = discoveryPrincipal(state.ownerId, state.ids[0])
      for (const patch of [
        { expiresAt: new Date(0) },
        { issuedAt: new Date('invalid') },
        { audience: 'sim:workspace-files' },
        {
          scope: {
            kind: 'entity' as const,
            entityType: 'project' as const,
            entityId: state.projectId,
          },
        },
      ]) {
        await expect(
          listProjects.execute({ principal: { ...principal, ...patch }, input: { limit: 10 } })
        ).rejects.toThrow()
      }
    }
  )
})
