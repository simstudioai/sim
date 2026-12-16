import { describe, expect, it } from 'vitest'
import { mapTextractSdkError } from '@/lib/internal/textract/errors'

describe('mapTextractSdkError', () => {
  it('passes through a 5xx SDK status for retry classification', () => {
    const mapped = mapTextractSdkError(
      { message: 'Internal failure', $metadata: { httpStatusCode: 500 } },
      false
    )
    expect(mapped.status).toBe(500)
  })
})
