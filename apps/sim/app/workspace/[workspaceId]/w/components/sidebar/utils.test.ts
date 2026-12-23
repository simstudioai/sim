import { describe, expect, it } from 'vitest'
import { isWorkflowSectionEmpty } from '@/app/workspace/[workspaceId]/w/components/sidebar/utils'
import type { WorkflowFolder } from '@/stores/folders/types'
import type { WorkflowMetadata } from '@/stores/workflows/registry/types'

const at = new Date('2026-01-01T00:00:00Z')

const workflow = (folderId: string | null): WorkflowMetadata => ({
  id: 'wf-1',
  name: 'Workflow',
  lastModified: at,
  createdAt: at,
  workspaceId: 'ws-1',
  folderId,
  sortOrder: 0,
})

const folder = (workspaceId: string): Record<string, WorkflowFolder> => ({
  'folder-1': {
    id: 'folder-1',
    resourceType: 'workflow',
    name: 'Folder',
    userId: 'user-1',
    workspaceId,
    parentId: null,
    locked: false,
    sortOrder: 0,
    createdAt: at,
    updatedAt: at,
  },
})

describe('isWorkflowSectionEmpty', () => {
  it('has something to list once the workspace has a workflow, at the root or in a folder', () => {
    expect(isWorkflowSectionEmpty([workflow(null)], {}, 'ws-1')).toBe(false)
    expect(isWorkflowSectionEmpty([workflow('folder-1')], folder('ws-1'), 'ws-1')).toBe(false)
  })

  it('lists a workspace that has only an empty folder', () => {
    expect(isWorkflowSectionEmpty([], folder('ws-1'), 'ws-1')).toBe(false)
  })

  it("is empty when the only folders are the previous workspace's, kept while the new one loads", () => {
    expect(isWorkflowSectionEmpty([], folder('ws-other'), 'ws-1')).toBe(true)
  })
})
