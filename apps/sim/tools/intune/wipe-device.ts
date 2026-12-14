import type { IntuneWipeDeviceParams, IntuneWipeDeviceResponse } from '@/tools/intune/types'
import {
  buildIntuneActionUrl,
  buildIntuneWipeBody,
  INTUNE_AUTH_PARAMS,
  intuneHeaders,
  readIntuneActionResponse,
} from '@/tools/intune/utils'
import type { ToolConfig } from '@/tools/types'

export const intuneWipeDeviceTool: ToolConfig<IntuneWipeDeviceParams, IntuneWipeDeviceResponse> = {
  id: 'intune_wipe_device',
  name: 'Microsoft Intune Wipe Device',
  description:
    'Factory reset a device after explicit confirmation, erasing its data and settings. This cannot be undone',
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'microsoft-intune' },
  params: {
    ...INTUNE_AUTH_PARAMS,
    managedDeviceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Intune managed device ID (not the Microsoft Entra device ID)',
    },
    confirmAction: {
      type: 'boolean',
      required: true,
      visibility: 'user-only',
      requiresHumanConfirmation: true,
      description: 'Explicit user confirmation to erase this device',
    },
    keepEnrollmentData: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Keep the device enrolled in Intune after the wipe (Windows)',
    },
    keepUserData: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Keep user data and accounts while removing policies and settings (Windows)',
    },
    persistEsimDataPlan: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Keep the eSIM cellular data plan on the device',
    },
    macOsUnlockCode: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'Six-digit recovery PIN for a Mac; required for Macs without a T2 chip',
    },
    obliterationBehavior: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description:
        'Fallback erase on Apple silicon or T2 Macs when Erase All Content and Settings fails: default, doNotObliterate, obliterateWithWarning, or always',
    },
  },
  request: {
    url: (params) => buildIntuneActionUrl(params.managedDeviceId, 'wipe', params.confirmAction),
    method: 'POST',
    headers: intuneHeaders,
    body: buildIntuneWipeBody,
    retry: { enabled: false },
    redirectPolicy: () => ({ mode: 'standard', sendCredentialsOnCrossOriginRedirect: false }),
  },
  transformResponse: async (response, _params, context) => ({
    success: true,
    output: await readIntuneActionResponse(response, context),
  }),
  outputs: {
    accepted: {
      type: 'boolean',
      description: 'Microsoft Intune accepted the request; the wipe runs when the device checks in',
    },
  },
}
