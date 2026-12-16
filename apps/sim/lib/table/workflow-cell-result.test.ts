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

function failedLog(
  recorded: string,
  provenance: ResolvedSecretTraceProvenanceV1 | undefined,
  executionOrder = 1
): BlockLog {
  return {
    blockId: 'request',
    blockName: 'Request',
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    executionOrder,
    success: false,
    error: recorded,
    displayResolvedSecretTraceProvenance: provenance,
  }
}

/**
 * Fails the way the executor does: the run throws `<block name>: <error>` and carries the run's
 * block logs, the failed block's last, whose display provenance covers what that block recorded.
 */
function blockFailure(
  recorded: string,
  provenance: ResolvedSecretTraceProvenanceV1 | undefined,
  earlierLogs: BlockLog[] = []
): Error {
  const error = buildBlockExecutionError({ block: REQUEST_BLOCK, error: new Error(BLOCK_ERROR) })
  attachExecutionResult(error, {
    success: false,
    output: {},
    logs: [...earlierLogs, failedLog(recorded, provenance, earlierLogs.length + 1)],
  })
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

describe('readableCellRunError', () => {
  it('keeps a failed block’s error with the secret it resolved named', async () => {
    await expect(readableCellRunError(blockFailure(BLOCK_ERROR, PROVENANCE))).resolves.toBe(
      'Request: Request to {{API_KEY}} failed'
    )
  })

  /** An earlier failure an error port handled can share the text without knowing the secret. */
  it('names secrets with the provenance of the block that threw, not an earlier handled one', async () => {
    const handled = {
      ...failedLog(BLOCK_ERROR, { ...PROVENANCE, entries: [] }),
      errorHandled: true,
    }

    await expect(
      readableCellRunError(blockFailure(BLOCK_ERROR, PROVENANCE, [handled]))
    ).resolves.toBe('Request: Request to {{API_KEY}} failed')
  })

  it.each([
    [
      'its provenance is incomplete',
      blockFailure(BLOCK_ERROR, { ...PROVENANCE, complete: false, entries: [] }),
    ],
    [
      'its provenance cannot be decrypted',
      blockFailure(BLOCK_ERROR, {
        ...PROVENANCE,
        entries: [{ name: 'API_KEY', encryptedValue: 'rotated-key' }],
      }),
    ],
    ['the block recorded no provenance', blockFailure(BLOCK_ERROR, undefined)],
    [
      'its text is not what the failed block recorded',
      blockFailure('Request failed', { ...PROVENANCE, entries: [] }),
    ],
    ['no block failed', new Error(BLOCK_ERROR)],
  ])('withholds the text when %s', async (_case, error) => {
    await expect(readableCellRunError(error)).resolves.toBe(RUN_FAILED_REASON)
  })
})
