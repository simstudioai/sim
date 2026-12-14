import { toRecord } from '@sim/utils/object'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { MAX_JSON_API_RESPONSE_BYTES } from '@/lib/core/security/input-validation.server'
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import type { InternalToolOperationImplementation } from '@/lib/internal/tool-operations/types'
import { extractErrorMessage } from '@/tools/error-extractors'
import type {
  JumpCloudDeviceActionResponse,
  JumpCloudGetDeviceParams,
} from '@/tools/jumpcloud/types'
import { jumpcloudHeaders, jumpcloudV1Url } from '@/tools/jumpcloud/utils'
import { safeUrlPathSegment } from '@/tools/url-path'

/** The `osFamily` values JumpCloud reports for the platforms its built-in commands support. */
const SUPPORTED_OS_FAMILIES: ReadonlySet<string> = new Set(['windows', 'linux'])

async function readJumpCloudBody(response: Response): Promise<unknown> {
  const text = await readResponseTextWithLimit(response, {
    maxBytes: MAX_JSON_API_RESPONSE_BYTES,
    label: 'JumpCloud response',
  })
  let data: unknown = text
  try {
    data = JSON.parse(text)
  } catch {}
  if (!response.ok) {
    const failure = { status: response.status, statusText: response.statusText, data }
    throw Object.assign(new Error(extractErrorMessage(failure)), failure)
  }
  return data
}

/**
 * Sends a built-in command to one device. JumpCloud supports these on Windows and Linux only and
 * answers before the device acts, so the platform is read first and anything else is refused.
 * https://docs.jumpcloud.com/api/1.0/index.html#operation/systems_commandBuiltinErase
 */
export function runJumpCloudDeviceAction(
  action: 'lock' | 'restart' | 'erase'
): InternalToolOperationImplementation<JumpCloudGetDeviceParams> {
  return async (params, signal): Promise<JumpCloudDeviceActionResponse> => {
    const path = `/systems/${safeUrlPathSegment(params.deviceId, 'deviceId')}`
    const request = { headers: jumpcloudHeaders(params), redirect: 'error', signal } as const

    const device = await outboundFetch(
      jumpcloudV1Url(params, path, { fields: 'osFamily' }),
      request
    )
    const osFamily = toRecord(await readJumpCloudBody(device)).osFamily
    if (typeof osFamily !== 'string' || !SUPPORTED_OS_FAMILIES.has(osFamily.toLowerCase())) {
      throw new UserFailure(
        `JumpCloud can ${action} only Windows and Linux devices this way, and this device reports ${osFamily || 'no operating system'}. For a Mac, use JumpCloud's Apple MDM security commands.`
      )
    }

    const sent = await outboundFetch(jumpcloudV1Url(params, `${path}/command/builtin/${action}`), {
      ...request,
      method: 'POST',
      body: '{}',
    })
    if (!sent.ok) await readJumpCloudBody(sent)
    // Accepted: a body that fails to read must not report a sent action as failed.
    await sent.body?.cancel().catch(() => undefined)
    return { success: true, output: { deviceId: params.deviceId, success: true } }
  }
}
