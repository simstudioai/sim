import { filterUndefined, toRecord } from '@sim/utils/object'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { consumeOrCancelBody, readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import type { InternalToolOperationImplementation } from '@/lib/internal/tool-operations/types'
import { extractErrorMessage } from '@/tools/error-extractors'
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
  throw new Error(
    extractErrorMessage({ status: response.status, statusText: response.statusText, data })
  )
}

/**
 * Iru warns that locking an Apple silicon Mac before macOS 11.5 deactivates it, and a device record
 * does not say which chip a Mac has. macOS 11.0 is the first version for Apple silicon, so a Mac on
 * 11.0 to 11.4, or on a version that cannot be read, is refused whatever its chip.
 */
function assertLockIsSafe(device: Record<string, unknown>): void {
  if (device.platform !== 'Mac') return
  const version = String(device.os_version ?? '').match(/^(\d+)(?:\.(\d+))?/)
  const major = Number(version?.[1])
  const minor = Number(version?.[2] ?? 0)
  if (version && (major !== 11 || minor >= 5)) return
  throw new Error(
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
      body: JSON.stringify(
        filterUndefined({
          Message: params.message?.trim() || undefined,
          PhoneNumber: params.phoneNumber?.trim() || undefined,
        })
      ),
      signal,
    }
  )
  if (!lockResponse.ok) await throwIruError(lockResponse, signal)
  /** The reply to a Mac's lock holds its unlock PIN, so it is dropped unread. */
  await consumeOrCancelBody(lockResponse)
  return { success: true, output: { accepted: true } }
}
