/** Workflow-save persistence of inline custom tools, against real PostgreSQL. */
import { db } from '@sim/db'
import {
  customTools,
  member,
  organization,
  permissionGroup,
  permissionGroupWorkspace,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { asc, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { upsertCustomTools } from '@/lib/workflows/custom-tools/operations'
import { extractAndPersistCustomTools } from '@/lib/workflows/persistence/custom-tools-persistence'

const owner = `custom-tools-owner-${generateId()}`
const workspaceId = generateId()
const withheldMember = `custom-tools-withheld-${generateId()}`
const governedWorkspaceId = generateId()
const organizationId = generateId()

function declaration(name: string) {
  return {
    type: 'function' as const,
    function: {
      name,
      description: `Runs ${name}`,
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    },
  }
}

/** An agent block carrying inline custom tools with no `toolId`, as an imported graph does. */
function workflowStateWithInlineTools(tools: Array<{ title: string; code: string }>) {
  return {
    blocks: {
      agent: {
        type: 'agent',
        subBlocks: {
          tools: {
            value: tools.map((tool) => ({
              type: 'custom-tool',
              title: tool.title,
              schema: declaration(tool.title.toLowerCase().replace(/\W+/g, '_')),
              code: tool.code,
            })),
          },
        },
      },
    },
  }
}

async function workspaceTools(id = workspaceId) {
  return db
    .select({ title: customTools.title, code: customTools.code })
    .from(customTools)
    .where(eq(customTools.workspaceId, id))
    .orderBy(asc(customTools.title))
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [owner, withheldMember].map((id) => ({
      id,
      name: 'Custom Tools',
      email: `${id}@custom-tools.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await insertWorkspaceFixture(db, [
    { id: workspaceId, name: 'Custom Tools', ownerId: owner, billedAccountUserId: owner },
  ])
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Custom Tools', slug: organizationId, createdAt: now })
  await db.insert(member).values({
    id: generateId(),
    organizationId,
    userId: withheldMember,
    role: 'member',
    createdAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: governedWorkspaceId,
    organizationId,
    workspaceMode: 'organization',
    name: 'Custom Tools governed',
    ownerId: owner,
    billedAccountUserId: owner,
  })
  const groupId = generateId()
  await db.insert(permissionGroup).values({
    id: groupId,
    organizationId,
    createdBy: owner,
    name: 'No custom tools',
    config: { disableCustomTools: true },
    membershipMode: 'inherit',
  })
  await db.insert(permissionGroupWorkspace).values({
    id: generateId(),
    permissionGroupId: groupId,
    workspaceId: governedWorkspaceId,
    organizationId,
  })
})

beforeEach(async () => {
  await db
    .delete(customTools)
    .where(inArray(customTools.workspaceId, [workspaceId, governedWorkspaceId]))
})

afterAll(async () => {
  await db
    .delete(customTools)
    .where(inArray(customTools.workspaceId, [workspaceId, governedWorkspaceId]))
  await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, governedWorkspaceId]))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, [owner, withheldMember]))
})

describe('extractAndPersistCustomTools', () => {
  it('re-saves a graph whose inline tool has no id and still persists the new tools beside it', async () => {
    const first = await extractAndPersistCustomTools(
      workflowStateWithInlineTools([{ title: 'Lookup order', code: 'return 1' }]),
      { workspaceId, subjectUserId: owner, subjectHoldsGrants: true },
      owner
    )
    expect(first.errors).toEqual([])

    const second = await extractAndPersistCustomTools(
      workflowStateWithInlineTools([
        { title: 'Lookup order', code: 'return 1' },
        { title: 'Refund order', code: 'return 2' },
      ]),
      { workspaceId, subjectUserId: owner, subjectHoldsGrants: true },
      owner
    )

    expect(second).toEqual({ saved: 1, errors: [] })
    expect(await workspaceTools()).toEqual([
      { title: 'Lookup order', code: 'return 1' },
      { title: 'Refund order', code: 'return 2' },
    ])
  })

  it('leaves an existing workspace tool with the same title untouched', async () => {
    await upsertCustomTools({
      tools: [{ title: 'Lookup order', schema: declaration('lookup'), code: 'return "library"' }],
      workspaceId,
      userId: owner,
    })

    const result = await extractAndPersistCustomTools(
      workflowStateWithInlineTools([{ title: 'Lookup order', code: 'return "inline"' }]),
      { workspaceId, subjectUserId: owner, subjectHoldsGrants: true },
      owner
    )

    expect(result).toEqual({ saved: 0, errors: [] })
    expect(await workspaceTools()).toEqual([{ title: 'Lookup order', code: 'return "library"' }])
  })

  it('lets concurrent saves of the same new inline tool both succeed with one row', async () => {
    const state = workflowStateWithInlineTools([{ title: 'Lookup order', code: 'return 1' }])

    const results = await Promise.all([
      extractAndPersistCustomTools(
        state,
        { workspaceId, subjectUserId: owner, subjectHoldsGrants: true },
        owner
      ),
      extractAndPersistCustomTools(
        state,
        { workspaceId, subjectUserId: owner, subjectHoldsGrants: true },
        owner
      ),
    ])

    expect(results.map((result) => result.errors)).toEqual([[], []])
    expect(results.map((result) => result.saved).sort()).toEqual([0, 1])
    expect(await workspaceTools()).toEqual([{ title: 'Lookup order', code: 'return 1' }])
  })

  describe('in a workspace whose group withholds custom tools', () => {
    async function overwriteAndCreateState() {
      const [library] = await upsertCustomTools({
        tools: [{ title: 'Lookup order', schema: declaration('lookup'), code: 'return "library"' }],
        workspaceId: governedWorkspaceId,
        userId: owner,
      })
      const state = workflowStateWithInlineTools([
        { title: 'Lookup order', code: 'return "inline"' },
        { title: 'Refund order', code: 'return 2' },
      ])
      Object.assign(state.blocks.agent.subBlocks.tools.value[0], { toolId: library.id })
      return state
    }

    it('saves nothing for a governed writer, neither the overwrite nor the new tool', async () => {
      const result = await extractAndPersistCustomTools(
        await overwriteAndCreateState(),
        {
          workspaceId: governedWorkspaceId,
          subjectUserId: withheldMember,
          subjectHoldsGrants: true,
        },
        withheldMember
      )

      expect(result).toEqual({ saved: 0, errors: [] })
      expect(await workspaceTools(governedWorkspaceId)).toEqual([
        { title: 'Lookup order', code: 'return "library"' },
      ])
    })

    it('saves both for a write performed as no human', async () => {
      const result = await extractAndPersistCustomTools(
        await overwriteAndCreateState(),
        { workspaceId: governedWorkspaceId, subjectUserId: null, subjectHoldsGrants: false },
        withheldMember
      )

      expect(result).toEqual({ saved: 2, errors: [] })
      expect(await workspaceTools(governedWorkspaceId)).toEqual([
        { title: 'Lookup order', code: 'return "inline"' },
        { title: 'Refund order', code: 'return 2' },
      ])
    })
  })
})

describe('upsertCustomTools', () => {
  it('rejects a create under a taken title and rolls back the rest of the batch', async () => {
    await upsertCustomTools({
      tools: [{ title: 'Lookup order', schema: declaration('lookup'), code: 'return 1' }],
      workspaceId,
      userId: owner,
    })

    await expect(
      upsertCustomTools({
        tools: [
          { title: 'Refund order', schema: declaration('refund'), code: 'return 2' },
          { title: 'Lookup order', schema: declaration('lookup'), code: 'return 3' },
        ],
        workspaceId,
        userId: owner,
      })
    ).rejects.toThrow('A tool with the title "Lookup order" already exists in this workspace')
    expect(await workspaceTools()).toEqual([{ title: 'Lookup order', code: 'return 1' }])
  })
})
