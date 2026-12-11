import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { utilsHelpersMock } from '@sim/testing/mocks/utils-helpers.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_FILE_SIZE } from '@/lib/uploads/utils/validation'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.mock('@sim/utils/helpers', () => utilsHelpersMock)

import { SharePointClient } from '@/lib/internal/sharepoint/client'

const { mockValidateUrlWithDNS, mockSecureFetchWithPinnedIP, mockSecureFetchWithValidation } =
  inputValidationMockFns

describe('SharePointClient', () => {
  beforeEach(() => {
    mockValidateUrlWithDNS.mockResolvedValue({ isValid: true, resolvedIP: '20.190.128.1' })
  })

  it('pins Graph downloads, strips authorization on redirect, and enforces the file cap', async () => {
    const controller = new AbortController()
    mockSecureFetchWithPinnedIP.mockResolvedValue(
      new Response(Buffer.from('content'), { status: 200, headers: { 'content-length': '7' } })
    )

    const result = await new SharePointClient('token', controller.signal).download(
      'drive/id',
      'item id'
    )

    expect(result).toEqual(Buffer.from('content'))
    expect(mockSecureFetchWithPinnedIP).toHaveBeenCalledWith(
      'https://graph.microsoft.com/v1.0/drives/drive%2Fid/items/item%20id/content',
      '20.190.128.1',
      {
        headers: { Authorization: 'Bearer token' },
        stripAuthOnRedirect: true,
        profile: 'configuredEndpoint',
        maxResponseBytes: MAX_FILE_SIZE,
        signal: controller.signal,
      }
    )
  })

  it('sends upload-session fragments without the bearer token and retries a 503', async () => {
    mockSecureFetchWithValidation
      .mockResolvedValueOnce(new Response('{}', { status: 503, headers: { 'retry-after': '0' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'item-1' }), { status: 201 }))
    const fragment = Buffer.alloc(320 * 1024)

    const result = await new SharePointClient('token').uploadFragment(
      'https://contoso.sharepoint.com/upload?s=1',
      fragment,
      0,
      fragment.length
    )

    expect(result).toEqual({ ok: true, status: 201, data: { id: 'item-1' } })
    expect(mockSecureFetchWithValidation).toHaveBeenCalledTimes(2)
    for (const [, options] of mockSecureFetchWithValidation.mock.calls) {
      expect(options.headers).toEqual({
        'Content-Length': String(fragment.length),
        'Content-Range': `bytes 0-${fragment.length - 1}/${fragment.length}`,
      })
    }
  })
})
