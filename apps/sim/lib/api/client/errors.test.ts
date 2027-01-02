import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  ApiClientError,
  getUserFacingErrorMessage,
  isBlockingQueryError,
  isNotFoundRead,
} from '@/lib/api/client/errors'

const cached = { id: 'kept' }
const failed = (error: unknown) => ({ isError: true, error, data: cached })

describe('isBlockingQueryError on a refetch with cached data', () => {
  it('drops data when a fetcher renamed the refusal and kept it as the cause', () => {
    const refused = new ApiClientError({ status: 404, message: 'Not found', body: null })
    const renamed = new Error('Workspace not found or access denied', { cause: refused })
    expect(isBlockingQueryError(failed(renamed))).toBe(true)
  })

  it("drops data on a refusal from Better Auth's client, a plain object with a status", () => {
    expect(isBlockingQueryError(failed({ status: 403, message: 'Forbidden' }))).toBe(true)
  })

  it('keeps data through an outage, a network failure, or a renamed outage', () => {
    const outage = new ApiClientError({ status: 503, message: 'Unavailable', body: null })
    expect(isBlockingQueryError(failed(outage))).toBe(false)
    expect(isBlockingQueryError(failed(new TypeError('Failed to fetch')))).toBe(false)
    expect(isBlockingQueryError(failed(new Error('Retry failed', { cause: outage })))).toBe(false)
  })
})

describe('isNotFoundRead', () => {
  it('says not found when a fetcher renamed the 404 and kept it as the cause', () => {
    const gone = new ApiClientError({ status: 404, message: 'Not found', body: null })
    const renamed = new Error('Knowledge base not found', { cause: gone })
    expect(
      isNotFoundRead({ isError: true, isSuccess: false, error: renamed, data: undefined })
    ).toBe(true)
  })
})

describe('getUserFacingErrorMessage', () => {
  it("shows the fallback, not Electron's wrapper, when a desktop bridge call throws", () => {
    const error = new Error(
      "Error invoking remote method 'terminal:paste': Error: EACCES: permission denied"
    )

    expect(getUserFacingErrorMessage(error, "Couldn't paste")).toBe("Couldn't paste")
  })

  it('shows the fallback, not the issue JSON, when a request fails its contract before sending', () => {
    const contract = z.object({ name: z.string().max(3) })
    const invalid = contract.safeParse({ name: 'too long' })
    expect(invalid.success).toBe(false)
    expect(getUserFacingErrorMessage(invalid.error, "Couldn't create key")).toBe(
      "Couldn't create key"
    )
  })
})
