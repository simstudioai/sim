import { toRecord } from '@sim/utils/object'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { consumeOrCancelBody, readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import type { InternalToolOperationImplementation } from '@/lib/internal/tool-operations/types'
import { ErrorExtractorId, extractErrorMessage } from '@/tools/error-extractors'
import type { IruDeviceActionResponse, IruLockDeviceParams } from '@/tools/iru/types'
import { iruDevicePath, iruHeaders, iruUrl } from '@/tools/iru/utils'

const MAX_RESPONSE_BYTES = 1024 * 1024

async function readIruJson(response: Response, signal?: AbortSignal): Promise<unknown> {
  const text = await readResponseTextWithLimit(response, {
    maxBytes: MAX_RESPONSE_BYTES,
    label: 'Iru response',
    signal,
  })
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

async function throwIruError(response: Response, signal?: AbortSignal): Promise<never> {
  const data = await readIruJson(response, signal)
  const { status, statusText } = response
  throw Object.assign(
    new Error(extractErrorMessage({ status, statusText, data }, ErrorExtractorId.IRU_ERRORS)),
    { status }
  )
}

/**
 * Iru warns that locking an Apple silicon Mac before macOS 11.5 deactivates it, and a device record
 * does not say which chip a Mac has. macOS 11.0 is the first version for Apple silicon, so a Mac on
 * 11.0 to 11.4 is refused whatever its chip, as is a device whose platform or macOS version Iru
 * does not report.
 */
function assertLockIsSafe(device: Record<string, unknown>): void {
  if (!device.platform) {
    throw new UserFailure('Lock not sent: Iru did not report what kind of device this is')
  }
  if (device.platform !== 'Mac') return
  const [, major, minor = '0'] = String(device.os_version ?? '').match(/^(\d+)(?:\.(\d+))?/) ?? []
  if (major && (major !== '11' || Number(minor) >= 5)) return
  throw new UserFailure(
    `Lock not sent: this Mac reports macOS ${device.os_version || 'unknown'}, and locking an Apple silicon Mac before macOS 11.5 deactivates it. Update it to macOS 11.5 or later first`
  )
}

export const executeIruLockDeviceOperation: InternalToolOperationImplementation<
  IruLockDeviceParams
> = async (params, signal): Promise<IruDeviceActionResponse> => {
  const headers = iruHeaders(params)

  const deviceResponse = await outboundFetch(iruUrl(params, iruDevicePath(params.deviceId)), {
    headers,
    redirect: 'error',
    signal,
  })
  if (!deviceResponse.ok) await throwIruError(deviceResponse, signal)
  assertLockIsSafe(toRecord(await readIruJson(deviceResponse, signal)))

  const lockResponse = await outboundFetch(
    iruUrl(params, iruDevicePath(params.deviceId, 'action/lock')),
    {
      method: 'POST',
      headers,
      redirect: 'error',
      body: JSON.stringify({
        Message: params.message?.trim() || undefined,
        PhoneNumber: params.phoneNumber?.trim() || undefined,
      }),
      signal,
    }
  )
  if (!lockResponse.ok) await throwIruError(lockResponse, signal)
  // A Mac's reply holds its unlock PIN, so it is discarded, never returned.
  await consumeOrCancelBody(lockResponse)
  return { success: true, output: { accepted: true } }
}
