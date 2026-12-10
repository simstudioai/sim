import { isRecordLike, toRecordOrNull } from '@sim/utils/object'
import { AUTODESK_APP_OAUTH } from '@/tools/autodesk/shared'
import type {
  DesignAutomationAuthParams,
  DesignAutomationGetNicknameResponse,
} from '@/tools/autodesk_design_automation/types'
import {
  DESIGN_AUTOMATION_AUTH_PARAMS,
  designAutomationHeaders,
  designAutomationUrl,
} from '@/tools/autodesk_design_automation/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDesignAutomationGetNicknameTool: ToolConfig<
  DesignAutomationAuthParams,
  DesignAutomationGetNicknameResponse
> = {
  id: 'autodesk_design_automation_get_nickname',
  name: 'Autodesk Design Automation Get Nickname',
  description:
    "Get the app's Design Automation nickname in a region: the owner prefix of its fully qualified Activity and AppBundle IDs. Returns the client ID when no nickname is set. Needs an app-only credential with code:all.",
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_APP_OAUTH,
  params: DESIGN_AUTOMATION_AUTH_PARAMS,
  request: {
    url: () => designAutomationUrl('/forgeapps/me'),
    method: 'GET',
    headers: (params) => designAutomationHeaders(params),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  transformResponse: async (response) => {
    // The body is a bare JSON string, or a { nickname, publicKey } record once the app has
    // uploaded a public key.
    const data: unknown = await response.json()
    const record = toRecordOrNull(data)
    const nickname =
      typeof data === 'string' ? data : typeof record?.nickname === 'string' ? record.nickname : ''
    return {
      success: true,
      output: {
        nickname,
        hasPublicKey: isRecordLike(record?.publicKey),
      },
    }
  },
  outputs: {
    nickname: {
      type: 'string',
      description: "The app's nickname in this region, or its client ID when none is set",
    },
    hasPublicKey: {
      type: 'boolean',
      description: 'Whether the app has uploaded a public key for signing',
    },
  },
}
