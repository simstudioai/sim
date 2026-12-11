import { toStringOrNull } from '@sim/utils/coerce'
import { filterUndefined, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JamfCreateSoftwareUpdatePlanParams,
  JamfCreateSoftwareUpdatePlanResponse,
} from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfConfirmParam,
  jamfId,
  jamfOAuth,
  jamfText,
  jamfUrl,
  jamfWriteRequest,
  readJamfAccepted,
  requireJamfConfirmation,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

const OBJECT_TYPES = ['COMPUTER', 'MOBILE_DEVICE', 'APPLE_TV', 'VISION_PRO']
const UPDATE_ACTIONS = [
  'DOWNLOAD_ONLY',
  'DOWNLOAD_INSTALL',
  'DOWNLOAD_INSTALL_ALLOW_DEFERRAL',
  'DOWNLOAD_INSTALL_RESTART',
  'DOWNLOAD_INSTALL_SCHEDULE',
]
const VERSION_TYPES = ['LATEST_MAJOR', 'LATEST_MINOR', 'LATEST_ANY', 'SPECIFIC_VERSION']

function oneOf(value: unknown, allowed: string[], name: string): string {
  const match = allowed.find((option) => option === value)
  if (!match) throw new Error(`${name} must be one of: ${allowed.join(', ')}`)
  return match
}

function updatePlan(params: JamfCreateSoftwareUpdatePlanParams): Record<string, unknown> {
  const updateAction = oneOf(params.updateAction, UPDATE_ACTIONS, 'Update action')
  const versionType = oneOf(params.versionType, VERSION_TYPES, 'Version type')
  const specificVersion = jamfText(params.specificVersion)
  if (versionType === 'SPECIFIC_VERSION' && !specificVersion) {
    throw new Error('Enter the OS version to install')
  }
  if (versionType !== 'SPECIFIC_VERSION' && specificVersion) {
    throw new Error('An OS version can only be used with a specific version')
  }
  const allowsDeferral = updateAction === 'DOWNLOAD_INSTALL_ALLOW_DEFERRAL'
  const { maxDeferrals } = params
  if (!allowsDeferral && maxDeferrals !== undefined) {
    throw new Error('A deferral limit can only be used with an update that allows deferral')
  }
  if (
    allowsDeferral &&
    (maxDeferrals === undefined || !Number.isInteger(maxDeferrals) || maxDeferrals < 0)
  ) {
    throw new Error('Enter how many times the update can be deferred, as a whole number')
  }
  const forceInstallLocalDateTime = jamfText(params.forceInstallLocalDateTime)
  if (forceInstallLocalDateTime && updateAction === 'DOWNLOAD_ONLY') {
    throw new Error('A download-only update cannot have a force install time')
  }
  return {
    devices: [
      {
        deviceId: jamfId(params.deviceId, 'Device ID'),
        objectType: oneOf(params.objectType, OBJECT_TYPES, 'Device type'),
      },
    ],
    config: filterUndefined({
      updateAction,
      versionType,
      specificVersion,
      maxDeferrals,
      forceInstallLocalDateTime,
    }),
  }
}

export const jamfCreateSoftwareUpdatePlanTool: ToolConfig<
  JamfCreateSoftwareUpdatePlanParams,
  JamfCreateSoftwareUpdatePlanResponse
> = {
  id: 'jamf_create_software_update_plan',
  name: 'Jamf Create Software Update Plan',
  description: 'Plan an OS update for one device after explicit confirmation',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    deviceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Jamf Pro device ID (a number)',
    },
    ...jamfConfirmParam,
    objectType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Device type: COMPUTER, MOBILE_DEVICE, APPLE_TV, or VISION_PRO',
    },
    updateAction: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'DOWNLOAD_ONLY, DOWNLOAD_INSTALL, DOWNLOAD_INSTALL_ALLOW_DEFERRAL, DOWNLOAD_INSTALL_RESTART, or DOWNLOAD_INSTALL_SCHEDULE',
    },
    versionType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'LATEST_MAJOR, LATEST_MINOR, LATEST_ANY, or SPECIFIC_VERSION',
    },
    specificVersion: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'OS version, such as 15.2; required for SPECIFIC_VERSION',
    },
    maxDeferrals: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'How often the person may defer; required for DOWNLOAD_INSTALL_ALLOW_DEFERRAL',
    },
    forceInstallLocalDateTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Device-local time to force the install by, such as 2026-12-25T21:00:00. Not for DOWNLOAD_ONLY',
    },
  },
  request: {
    ...jamfWriteRequest,
    method: 'POST',
    url: (params) => {
      requireJamfConfirmation(params.confirmAction)
      return jamfUrl(params.instanceUrl, 'api', '/v1/managed-software-updates/plans')
    },
    body: (params) => updatePlan(params),
  },
  transformResponse: async (response) => {
    const { plans } = await readJamfAccepted(response)
    const plan = toRecord(Array.isArray(plans) ? plans[0] : undefined)
    return { success: true, output: { accepted: true, planId: toStringOrNull(plan.planId) } }
  },
  outputs: {
    accepted: { type: 'boolean', description: 'Jamf Pro created the plan' },
    planId: { type: 'string', description: 'Update plan UUID', nullable: true },
  },
}
