/**
 * @vitest-environment node
 */
import { createExecutionContext } from '@sim/testing'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const credentialMocks = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/credentials/oracledb-service-account.server', () => ({
  getOracleDatabaseCredential: credentialMocks.get,
}))

const operationMocks = vi.hoisted(() => {
  class OracleOperationInputError extends Error {}
  return {
    OracleOperationInputError,
    executeOracleDelete: vi.fn(),
    executeOracleInsert: vi.fn(),
    executeOracleIntrospection: vi.fn(),
    executeOracleQuery: vi.fn(),
    executeOracleStatement: vi.fn(),
    executeOracleUpdate: vi.fn(),
  }
})

vi.mock('@/lib/internal/oracledb/operations', () => operationMocks)

import { executeOracledbTool } from '@/lib/internal/oracledb/execute-tool'
import type { InternalToolOperationCall } from '@/lib/internal/tool-operations/types'

const BASE_CONNECTION = {
  host: 'db.example.com',
  port: 1521,
  protocol: 'tcp',
  connectionType: 'serviceName',
  serviceName: 'FREEPDB1',
  username: 'application',
  password: 'secret',
  connectionTimeout: 15000,
} as const

function request(overrides: Partial<InternalToolOperationCall> = {}): InternalToolOperationCall {
  return {
    toolId: 'oracledb_query',
    input: { credentialId: 'credential-1', query: 'SELECT 1 FROM DUAL' },
    headers: new Headers({ 'content-type': 'application/json' }),
    context: {
      ...createExecutionContext({ workflowId: 'workflow-1' }),
      workspaceId: 'workspace-1',
      userId: 'user-1',
    },
    requestId: 'request-1',
    ...overrides,
  }
}

describe('executeOracledbTool', () => {
  beforeEach(() => {
    credentialMocks.get.mockResolvedValue(BASE_CONNECTION)
  })

  it('rejects caller connection overrides before reading the saved credential', async () => {
    const response = await executeOracledbTool(
      request({
        input: {
          credentialId: 'credential-1',
          query: 'SELECT 1 FROM DUAL',
          host: 'attacker.example',
          password: 'attacker-password',
        },
      })
    )
    expect(response.status).toBe(400)
    expect(credentialMocks.get).not.toHaveBeenCalled()
    expect(operationMocks.executeOracleQuery).not.toHaveBeenCalled()
  })

  it('propagates cancellation instead of converting it to a provider error', async () => {
    const controller = new AbortController()
    controller.abort(new DOMException('cancelled', 'AbortError'))

    await expect(executeOracledbTool(request({ signal: controller.signal }))).rejects.toMatchObject(
      { name: 'AbortError' }
    )
    expect(operationMocks.executeOracleQuery).not.toHaveBeenCalled()
  })
})
