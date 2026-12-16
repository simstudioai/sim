import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RUN_FAILED_REASON } from '@/lib/core/async-jobs/readable-error'
import {
  classifyWorkflowCellTerminalResult,
  readableCellRunError,
} from '@/lib/table/workflow-cell-result'
import type { BlockLog } from '@/executor/types'
import { attachExecutionResult, buildBlockExecutionError } from '@/executor/utils/errors'
import type { ResolvedSecretTraceProvenanceV1 } from '@/executor/utils/resolved-secret-trace-registry'
import type { SerializedBlock } from '@/serializer/types'

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

/** A value the run resolved from the workspace secret `API_KEY`. */
const SECRET = 'sk-live-resolved-secret'
const BLOCK_ERROR = `Request to ${SECRET} failed`

const PROVENANCE: ResolvedSecretTraceProvenanceV1 = {
  version: 1,
  complete: true,
  entries: [{ name: 'API_KEY', encryptedValue: 'encrypted-api-key' }],
  scope: { userId: 'user-1', workspaceId: 'workspace-1' },
}

const REQUEST_BLOCK = {
  id: 'request',
  metadata: { id: 'api', name: 'Request' },
} as SerializedBlock

/** An attempt that stopped for neither its deadline nor the memory guard. */
const NOT_STOPPED = { timedOut: false }

function failedLog(overrides: Partial<BlockLog> = {}): BlockLog {
  return {
    blockId: 'request',
    blockName: 'Request',
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    executionOrder: 1,
    success: false,
    error: BLOCK_ERROR,
    displayResolvedSecretTraceProvenance: PROVENANCE,
    ...overrides,
  }
}

/**
 * Fails the way the executor does: the run throws `<block name>: <error>` from the request node
 * and carries the run's block logs.
 */
function blockFailure(logs: BlockLog[]): Error {
  const error = buildBlockExecutionError({
    block: REQUEST_BLOCK,
    error: new Error(BLOCK_ERROR),
    additionalInfo: { nodeId: 'request' },
  })
  attachExecutionResult(error, { success: false, output: {}, logs })
  return error
}

beforeEach(() => {
  encryptionMockFns.mockDecryptSecret.mockImplementation(async (encryptedValue: string) => {
    if (encryptedValue !== 'encrypted-api-key') throw new Error('Invalid ciphertext')
    return { decrypted: SECRET }
  })
})

describe('classifyWorkflowCellTerminalResult', () => {
  it('preserves a non-timeout cancellation as cancelled', () => {
    expect(
      classifyWorkflowCellTerminalResult(
        { success: false, status: 'cancelled' },
        { timedOut: false }
      )
    ).toEqual({ status: 'cancelled', error: 'Cancelled' })
  })

  it('classifies a deadline cancellation as an error', () => {
    expect(
      classifyWorkflowCellTerminalResult(
        { success: false, status: 'cancelled' },
        { timedOut: true, timeoutMs: 5_000 }
      )
    ).toEqual({ status: 'error', error: 'Execution timed out after 5 seconds' })
  })

  it('classifies a memory-guard stop as an error with the memory message', () => {
    expect(
      classifyWorkflowCellTerminalResult(
        { success: false, status: 'cancelled' },
        { timedOut: false, stopReason: new DOMException('memory_limit', 'AbortError') }
      )
    ).toEqual({ status: 'error', error: 'This run used too much memory and was stopped' })
  })

  it('never shows the error text a failed run returned', () => {
    const failedRun = { success: false, status: 'failed', error: BLOCK_ERROR }

    expect(classifyWorkflowCellTerminalResult(failedRun, { timedOut: false })).toEqual({
      status: 'error',
      error: RUN_FAILED_REASON,
    })
  })
})

describe('readableCellRunError for a block failure during the run', () => {
  it('keeps the error with the secret the block resolved named', async () => {
    await expect(
      readableCellRunError(blockFailure([failedLog()]), 'running', NOT_STOPPED)
    ).resolves.toBe('Request: Request to {{API_KEY}} failed')
  })

  /**
   * A later failure with the same text can carry provenance that does not know the secret: one an
   * error port handled, or a parallel branch of another node.
   */
  it.each([
    ['an error port handled', { errorHandled: true }],
    ['another node recorded', { blockId: 'request-branch-2' }],
  ])(
    'names the secret with the throwing block’s provenance, not a later failure %s',
    async (_case, later) => {
      const unaware = failedLog({
        ...later,
        executionOrder: 2,
        displayResolvedSecretTraceProvenance: { ...PROVENANCE, entries: [] },
      })

      await expect(
        readableCellRunError(blockFailure([failedLog(), unaware]), 'running', NOT_STOPPED)
      ).resolves.toBe('Request: Request to {{API_KEY}} failed')
    }
  )

  it.each([
    [
      'its provenance is incomplete',
      [
        failedLog({
          displayResolvedSecretTraceProvenance: { ...PROVENANCE, complete: false, entries: [] },
        }),
      ],
    ],
    [
      'its provenance cannot be decrypted',
      [
        failedLog({
          displayResolvedSecretTraceProvenance: {
            ...PROVENANCE,
            entries: [{ name: 'API_KEY', encryptedValue: 'rotated-key' }],
          },
        }),
      ],
    ],
    [
      'the block recorded no provenance',
      [failedLog({ displayResolvedSecretTraceProvenance: undefined })],
    ],
    [
      'its text is not what the failed block recorded',
      [
        failedLog({
          error: 'Request failed',
          displayResolvedSecretTraceProvenance: { ...PROVENANCE, entries: [] },
        }),
      ],
    ],
  ])('withholds the text when %s', async (_case, logs) => {
    await expect(readableCellRunError(blockFailure(logs), 'running', NOT_STOPPED)).resolves.toBe(
      RUN_FAILED_REASON
    )
  })

  it('withholds an error no block threw', async () => {
    await expect(
      readableCellRunError(new Error(BLOCK_ERROR), 'running', NOT_STOPPED)
    ).resolves.toBe(RUN_FAILED_REASON)
  })
})
