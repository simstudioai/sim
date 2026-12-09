import { createExecutionContext, inputValidationMock, inputValidationMockFns } from '@sim/testing'
import { uploadsCopilotMock } from '@sim/testing/mocks/uploads-copilot.mock'
import { uploadsExecutionMock } from '@sim/testing/mocks/uploads-execution.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.mock('@/lib/uploads/contexts/copilot', () => uploadsCopilotMock)
vi.mock('@/lib/uploads/contexts/execution', () => uploadsExecutionMock)

import { executeGoogleSlidesTool } from '@/lib/internal/google-slides/execute-tool'
import type { InternalToolOperationCall } from '@/lib/internal/tool-operations/types'

function operationCall(
  overrides: Partial<InternalToolOperationCall> = {}
): InternalToolOperationCall {
  return {
    toolId: 'google_slides_export_presentation',
    input: {
      accessToken: 'token',
      presentationId: 'presentation-1',
      exportFormat: 'PDF',
    },
    headers: new Headers(),
    context: {
      ...createExecutionContext({
        workflowId: 'workflow-1',
        executionId: 'execution-1',
      }),
      userId: 'user-1',
      workspaceId: 'workspace-1',
    },
    requestId: 'request-1',
    ...overrides,
  }
}

describe('Google Slides export presentation tool', () => {
  beforeEach(() => {
    inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValue({
      isValid: true,
      resolvedIP: '93.184.216.34',
      originalHostname: 'www.googleapis.com',
    })
  })

  it('rejects presentation IDs that would break export URL structure', async () => {
    const response = await executeGoogleSlidesTool(
      operationCall({
        input: {
          accessToken: 'token',
          presentationId: 'abc?mimeType=evil',
          exportFormat: 'PDF',
        },
      })
    )
    const result = (await response.json()) as { success: false; error: string }

    expect(response.status).toBe(400)
    expect(result.error).toBe('Invalid request data')
    expect(inputValidationMockFns.mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
  })
})
