import type { AdminPrincipal } from '@sim/auth/principal'
import { folder, workflow } from '@sim/db/schema'
import { queueTableRows, resetDbChainMock } from '@sim/testing'
import { beforeEach, describe, expect, it } from 'vitest'
import { exportAdminFolder } from '@/lib/admin/folders/export'
import { exportAdminWorkflow } from '@/lib/admin/workflows/export'

const admin: AdminPrincipal = {
  kind: 'admin',
  credential: { kind: 'environment' },
  access: 'write',
}

/**
 * A `HEAD` on an export route runs only the use case's `authorize`, so that phase alone has to
 * answer 404 for a missing resource, as the `GET` it stands in for does.
 */
describe('Admin export authorize', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('refuses a missing folder as not found', async () => {
    await expect(
      exportAdminFolder.authorize?.({
        principal: admin,
        input: { folderId: 'missing', format: 'json' },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('refuses a folder outside a workspace as not found', async () => {
    queueTableRows(folder, [
      { id: 'folder-1', name: 'Plans', workspaceId: null, projectId: 'project-1' },
    ])
    await expect(
      exportAdminFolder.authorize?.({
        principal: admin,
        input: { folderId: 'folder-1', format: 'json' },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('admits an existing workspace folder', async () => {
    queueTableRows(folder, [
      { id: 'folder-1', name: 'Plans', workspaceId: 'workspace-1', projectId: null },
    ])
    await expect(
      exportAdminFolder.authorize?.({
        principal: admin,
        input: { folderId: 'folder-1', format: 'json' },
      })
    ).resolves.toBeUndefined()
  })

  it('refuses a missing workflow as not found', async () => {
    await expect(
      exportAdminWorkflow.authorize?.({ principal: admin, input: { workflowId: 'missing' } })
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('refuses a workflow outside a workspace as not found', async () => {
    queueTableRows(workflow, [{ id: 'workflow-1', workspaceId: null }])
    await expect(
      exportAdminWorkflow.authorize?.({ principal: admin, input: { workflowId: 'workflow-1' } })
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('admits an existing workflow', async () => {
    queueTableRows(workflow, [{ id: 'workflow-1', workspaceId: 'workspace-1' }])
    await expect(
      exportAdminWorkflow.authorize?.({ principal: admin, input: { workflowId: 'workflow-1' } })
    ).resolves.toBeUndefined()
  })
})
