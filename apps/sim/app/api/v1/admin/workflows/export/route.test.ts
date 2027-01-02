/**
 * Tests for the admin bulk workflow export route.
 *
 * Workflow names are not unique across workspaces or folders, and every entry lands at the
 * ZIP root, so entries that sanitize to the same filename must not overwrite each other.
 */
import { createMockRequest, queueTableRows, resetDbChainMock, schemaMock } from '@sim/testing'
import { auditMock } from '@sim/testing/mocks/audit.mock'
import { setEnv } from '@sim/testing/mocks/env.mock'
import { rateLimiterMock } from '@sim/testing/mocks/rate-limiter.mock'
import {
  workflowsPersistenceUtilsMock,
  workflowsPersistenceUtilsMockFns,
} from '@sim/testing/mocks/workflows-persistence-utils.mock'
import JSZip from 'jszip'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/rate-limiter', () => rateLimiterMock)
vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/workflows/persistence/utils', () => workflowsPersistenceUtilsMock)

import { POST } from '@/app/api/v1/admin/workflows/export/route'

const { mockLoadWorkflowFromNormalizedTables } = workflowsPersistenceUtilsMockFns

describe('POST /api/v1/admin/workflows/export', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetDbChainMock()
    setEnv({ ADMIN_API_KEY: 'test-admin-key' })
    mockLoadWorkflowFromNormalizedTables.mockResolvedValue({
      blocks: {},
      edges: [],
      loops: {},
      parallels: {},
    })
  })

  it('keeps every workflow in the ZIP when names collide', async () => {
    const names = ['My Flow', 'My Flow', 'my flow', 'My-Flow-1']
    queueTableRows(
      schemaMock.workflow,
      names.map((name, index) => ({ id: `wf-${index}`, name, variables: {} }))
    )

    const response = await POST(
      createMockRequest(
        'POST',
        { ids: names.map((_, index) => `wf-${index}`) },
        { 'x-admin-key': 'test-admin-key' },
        'http://localhost/api/v1/admin/workflows/export'
      )
    )

    expect(response.status).toBe(200)
    const zip = await JSZip.loadAsync(await response.arrayBuffer())
    const filenames = Object.keys(zip.files)
    expect(new Set(filenames.map((filename) => filename.toLowerCase())).size).toBe(names.length)

    const exportedIds = await Promise.all(
      filenames.map(async (filename) => {
        const content = await zip.files[filename].async('string')
        return JSON.parse(content).workflow.id
      })
    )
    expect(exportedIds.sort()).toEqual(['wf-0', 'wf-1', 'wf-2', 'wf-3'])
  })
})
