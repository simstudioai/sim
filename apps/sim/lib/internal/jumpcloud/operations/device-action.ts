import { toArray, toRecord } from '@sim/utils/object'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { MAX_JSON_API_RESPONSE_BYTES } from '@/lib/core/security/input-validation.server'
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import type { InternalToolOperationImplementation } from '@/lib/internal/tool-operations/types'
import { ErrorExtractorId, extractErrorMessage } from '@/tools/error-extractors'
import type {
  JumpCloudDeviceActionParams,
  JumpCloudDeviceActionResponse,
} from '@/tools/jumpcloud/types'
import { jumpcloudHeaders, jumpcloudV1Url, jumpcloudV2Url } from '@/tools/jumpcloud/utils'
import { safeUrlPathSegment } from '@/tools/url-path'

type JumpCloudDeviceAction = 'lock' | 'restart' | 'shutdown' | 'erase'

/** The `osFamily` values JumpCloud reports for the platforms its built-in commands support. */
const BUILTIN_OS_FAMILIES: ReadonlySet<string> = new Set(['windows', 'linux'])

/** The Apple MDM commands that JumpCloud documents as needing a PIN on a Mac. */
const PIN_ACTIONS: ReadonlySet<JumpCloudDeviceAction> = new Set(['lock', 'erase'])

const SIX_DIGITS = /^[0-9]{6}$/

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
    throw Object.assign(
      new Error(extractErrorMessage(failure, ErrorExtractorId.STANDARD_MESSAGE)),
      failure
    )
  }
  return data
}

function actionVerb(action: JumpCloudDeviceAction): string {
  return action === 'shutdown' ? 'shut down' : action
}

/** The PIN as entered, trimmed; a non-empty value that is not six digits is refused. */
function devicePin(value: unknown): string | undefined {
  const pin = typeof value === 'string' ? value.trim() : ''
  if (!pin) return undefined
  if (!SIX_DIGITS.test(pin)) throw new UserFailure('The PIN must be six digits')
  return pin
}

/**
 * The Apple MDM path for a Mac: the organization's MDM configuration and the device's MDM ID,
 * which the device record keeps in `mdm.internal.deviceId` when JumpCloud is its MDM.
 * https://docs.jumpcloud.com/api/2.0/index.html
 */
async function appleMdmActionUrl(
  params: JumpCloudDeviceActionParams,
  device: Record<string, unknown>,
  action: JumpCloudDeviceAction,
  request: RequestInit
): Promise<string> {
  const mdm = toRecord(device.mdm)
  const mdmDeviceId = toRecord(mdm.internal).deviceId
  if (mdm.vendor !== 'internal' || typeof mdmDeviceId !== 'string' || !mdmDeviceId) {
    throw new UserFailure(
      `This Mac is not enrolled in JumpCloud MDM, so JumpCloud cannot ${actionVerb(action)} it`
    )
  }
  // JumpCloud supports one Apple MDM configuration per organization.
  const configurations = await outboundFetch(jumpcloudV2Url(params, '/applemdms'), request)
  const appleMdmId = toRecord(toArray(await readJumpCloudBody(configurations))[0]).id
  if (typeof appleMdmId !== 'string' || !appleMdmId) {
    throw new UserFailure('Apple MDM is not set up in this JumpCloud organization')
  }
  return jumpcloudV2Url(
    params,
    `/applemdms/${safeUrlPathSegment(appleMdmId, 'appleMdmId')}/devices/${safeUrlPathSegment(mdmDeviceId, 'mdmDeviceId')}/${action}`
  )
}

/**
 * Sends a device action. JumpCloud's built-in commands run only on Windows and Linux, and a Mac
 * takes the matching Apple MDM command instead, so the device is read first to pick the route;
 * any other platform is refused before anything is sent. Both routes answer before the device
 * acts.
 * https://docs.jumpcloud.com/api/1.0/index.html#operation/systems_commandBuiltinErase
 */
export function runJumpCloudDeviceAction(
  action: JumpCloudDeviceAction
): InternalToolOperationImplementation<JumpCloudDeviceActionParams> {
  return async (params, signal): Promise<JumpCloudDeviceActionResponse> => {
    const pin = devicePin(params.pin)
    const path = `/systems/${safeUrlPathSegment(params.deviceId, 'deviceId')}`
    const request = { headers: jumpcloudHeaders(params), redirect: 'error', signal } as const

    const response = await outboundFetch(
      jumpcloudV1Url(params, path, { fields: 'osFamily mdm' }),
      request
    )
    const device = toRecord(await readJumpCloudBody(response))
    const reported = typeof device.osFamily === 'string' ? device.osFamily.trim() : ''
    const osFamily = reported.toLowerCase()

    let url: string
    let body = '{}'
    if (osFamily === 'darwin') {
      if (PIN_ACTIONS.has(action) && !pin) {
        throw new UserFailure(`Enter a six-digit PIN to ${actionVerb(action)} a Mac`)
      }
      url = await appleMdmActionUrl(params, device, action, request)
      if (PIN_ACTIONS.has(action)) body = JSON.stringify({ pin })
    } else if (BUILTIN_OS_FAMILIES.has(osFamily)) {
      url = jumpcloudV1Url(params, `${path}/command/builtin/${action}`)
    } else {
      throw new UserFailure(
        `JumpCloud can ${actionVerb(action)} only Windows, Linux, and Mac devices, and this device reports ${reported || 'no operating system'}`
      )
    }

    const sent = await outboundFetch(url, { ...request, method: 'POST', body })
    if (!sent.ok) await readJumpCloudBody(sent)
    // Accepted: a body that fails to read must not report a sent action as failed.
    await sent.body?.cancel().catch(() => undefined)
    return { success: true, output: { deviceId: params.deviceId.trim(), success: true } }
  }
}
