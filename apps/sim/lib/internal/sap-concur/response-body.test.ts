import { inputValidationMock } from '@sim/testing/mocks/input-validation.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockReadResponseTextWithLimit } = vi.hoisted(() => ({
  mockReadResponseTextWithLimit: vi.fn(),
}))

vi.mock('@/lib/core/utils/stream-limits', () => {
  class PayloadSizeLimitError extends Error {
    observedBytes?: number
    constructor(message: string, observedBytes?: number) {
      super(message)
      this.name = 'PayloadSizeLimitError'
      this.observedBytes = observedBytes
    }
  }
  return {
    PayloadSizeLimitError,
    readResponseTextWithLimit: mockReadResponseTextWithLimit,
  }
})

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)

import { readConcurApiBody, readConcurUploadBody } from '@/lib/internal/sap-concur/client'

/** Minimal response shape both helpers accept. */
function uploadResponse(status: number): Parameters<typeof readConcurUploadBody>[0] {
  return {
    status,
    headers: new Headers(),
    body: null,
  }
}

function apiResponse(
  status: number,
  text: () => Promise<string>
): Parameters<typeof readConcurApiBody>[0] {
  return { status, text }
}

beforeEach(() => {
  mockReadResponseTextWithLimit.mockReset()
})

/**
 * Both helpers make the same success/error split, so the cases are declared once and run
 * against each helper. `readConcurUploadBody` reads through the mocked
 * `readResponseTextWithLimit`; `readConcurApiBody` reads through `response.text()`.
 */
const helpers = [
  {
    name: 'readConcurUploadBody',
    read: (status: number, result: Promise<string>) => {
      mockReadResponseTextWithLimit.mockReturnValue(result)
      return readConcurUploadBody(uploadResponse(status))
    },
  },
  {
    name: 'readConcurApiBody',
    read: (status: number, result: Promise<string>) =>
      readConcurApiBody(apiResponse(status, () => result)),
  },
] as const

describe.each(helpers)('$name response body reads', ({ read }) => {
  it('propagates a read failure on a success status', async () => {
    const failure = new Error('Concur upload response exceeded 10485760 bytes')
    await expect(read(201, Promise.reject(failure))).rejects.toBe(failure)
  })

  it('swallows a read failure on a 5xx status', async () => {
    await expect(read(503, Promise.reject(new Error('stream aborted')))).resolves.toBe('')
  })
})
