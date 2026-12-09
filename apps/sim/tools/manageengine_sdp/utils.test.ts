import { jsonResponse } from '@sim/testing'
import { describe, expect, it } from 'vitest'
import { resolveSdpBase, SDP_DATA_CENTER_BASES } from '@/tools/manageengine_sdp/data-centers'
import {
  buildSdpListInfo,
  compactSdpEntity,
  getSdpApiBase,
  parseSdpResponse,
} from '@/tools/manageengine_sdp/utils'

describe('resolveSdpBase', () => {
  it('accepts a lower-case code, since the value round-trips through workflow JSON', () => {
    expect(resolveSdpBase('eu')).toBe(SDP_DATA_CENTER_BASES.EU)
  })

  it('falls back to the US base for an absent or unrecognized code', () => {
    expect(resolveSdpBase(undefined)).toBe(SDP_DATA_CENTER_BASES.US)
    expect(resolveSdpBase('')).toBe(SDP_DATA_CENTER_BASES.US)
    expect(resolveSdpBase('https://attacker.example.com')).toBe(SDP_DATA_CENTER_BASES.US)
  })
})

describe('getSdpApiBase', () => {
  it('rejects a portal carrying a path separator rather than escaping the base', () => {
    expect(() => getSdpApiBase({ dataCenter: 'US', portal: '../../evil' })).toThrow(
      /path separator/
    )
  })
})

describe('buildSdpListInfo', () => {
  it('clamps row_count to the documented maximum of 100', () => {
    expect(buildSdpListInfo({ accessToken: 't', rowCount: 500 })).toEqual({ row_count: 100 })
  })

  it('drops an out-of-range start_index instead of forwarding it', () => {
    expect(buildSdpListInfo({ accessToken: 't', startIndex: 0 })).toBeUndefined()
    expect(buildSdpListInfo({ accessToken: 't', startIndex: 1.5 })).toBeUndefined()
  })

  it('forwards only the two documented sort directions', () => {
    expect(buildSdpListInfo({ accessToken: 't', sortOrder: 'DESC' })).toEqual({
      sort_order: 'desc',
    })
    expect(buildSdpListInfo({ accessToken: 't', sortOrder: 'sideways' })).toBeUndefined()
  })
})

describe('compactSdpEntity', () => {
  it('drops absent values so a PUT never clears an untouched field', () => {
    expect(
      compactSdpEntity({ subject: 'A', description: '', technician: undefined, group: null })
    ).toEqual({ subject: 'A' })
  })

  it('keeps false, which is a real value rather than an absent one', () => {
    expect(compactSdpEntity({ show_to_requester: false })).toEqual({ show_to_requester: false })
  })
})

describe('parseSdpResponse', () => {
  it('throws with the provider message on a non-2xx response', async () => {
    await expect(
      parseSdpResponse(
        jsonResponse(
          { response_status: { status: 'failed', messages: [{ message: 'Invalid URL' }] } },
          404
        ),
        'Failed to get request'
      )
    ).rejects.toThrow('Invalid URL')
  })

  it('throws on a 2xx whose body is not JSON, rather than reporting success', async () => {
    // A proxy or captive login page answering 200 with HTML. Swallowing this
    // would report a read as empty and a delete as having succeeded.
    const html = new Response('<html><body>Sign in</body></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    })
    await expect(parseSdpResponse(html, 'Failed to delete request')).rejects.toThrow(/non-JSON/)
  })

  it('throws on a 2xx JSON array, which is typeof object but not a v3 envelope', async () => {
    // An array carries no `response_status`, so accepting it would read as a
    // successful empty list and as a successful delete.
    const array = new Response('[]', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
    await expect(parseSdpResponse(array, 'Failed to list requests')).rejects.toThrow(/non-JSON/)
  })

  it('tolerates an empty 2xx body, which carries nothing this layer needs', async () => {
    // `null` rather than `''`: the Response constructor rejects a 204 with a body.
    const noContent = new Response(null, { status: 204 })
    await expect(parseSdpResponse(noContent, 'Failed to delete request')).resolves.toEqual({})
    const blank = new Response('   ', { status: 200 })
    await expect(parseSdpResponse(blank, 'Failed to delete request')).resolves.toEqual({})
  })

  it('throws on a 200 whose response_status reports a failure', async () => {
    await expect(
      parseSdpResponse(
        jsonResponse({
          response_status: [
            { status_code: 2000, status: 'success' },
            { status_code: 4000, status: 'failed', messages: [{ message: 'Internal Error' }] },
          ],
        }),
        'Failed'
      )
    ).rejects.toThrow('Internal Error')
  })
})
