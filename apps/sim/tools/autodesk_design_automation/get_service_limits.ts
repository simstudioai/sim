import { toRecord } from '@sim/utils/object'
import { AUTODESK_APP_OAUTH } from '@/tools/autodesk/shared'
import type {
  DesignAutomationAuthParams,
  DesignAutomationServiceLimitsResponse,
} from '@/tools/autodesk_design_automation/types'
import {
  DESIGN_AUTOMATION_AUTH_PARAMS,
  designAutomationHeaders,
  designAutomationUrl,
} from '@/tools/autodesk_design_automation/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

function limitOf(limits: Record<string, unknown>, key: string): number | null {
  const value = limits[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

const LIMIT_NUMBER = { type: 'number', nullable: true } as const

export const autodeskDesignAutomationGetServiceLimitsTool: ToolConfig<
  DesignAutomationAuthParams,
  DesignAutomationServiceLimitsResponse
> = {
  id: 'autodesk_design_automation_get_service_limits',
  name: 'Autodesk Design Automation Get Service Limits',
  description:
    "Get the app's Design Automation service limits in a region: payload size, version and alias counts, the monthly processing-time cap, and per-engine processing-time limits. Needs an app-only credential with code:all.",
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_APP_OAUTH,
  params: DESIGN_AUTOMATION_AUTH_PARAMS,
  request: {
    url: () => designAutomationUrl('/servicelimits/me'),
    method: 'GET',
    headers: (params) => designAutomationHeaders(params),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    const frontend = toRecord(data.frontendLimits)
    return {
      success: true,
      output: {
        frontendLimits: {
          limitPayloadSizeInKB: limitOf(frontend, 'limitPayloadSizeInKB'),
          limitVersions: limitOf(frontend, 'limitVersions'),
          limitAliases: limitOf(frontend, 'limitAliases'),
          limitPublicAliases: limitOf(frontend, 'limitPublicAliases'),
          limitAppUploadSizeInMB: limitOf(frontend, 'limitAppUploadSizeInMB'),
          limitMonthlyProcessingTimeInHours: limitOf(frontend, 'limitMonthlyProcessingTimeInHours'),
        },
        backendLimits: toRecord(data.backendLimits),
      },
    }
  },
  outputs: {
    frontendLimits: {
      type: 'object',
      description: 'Limits applied when Activities, AppBundles, and WorkItems are submitted',
      properties: {
        limitPayloadSizeInKB: {
          ...LIMIT_NUMBER,
          description: 'Largest AppBundle, Activity, or WorkItem JSON payload, in KB',
        },
        limitVersions: {
          ...LIMIT_NUMBER,
          description: 'Most AppBundle or Activity versions the app can have at once',
        },
        limitAliases: { ...LIMIT_NUMBER, description: 'Most aliases the app can have at once' },
        limitPublicAliases: {
          ...LIMIT_NUMBER,
          description: 'Most public aliases the app can have at once',
        },
        limitAppUploadSizeInMB: {
          ...LIMIT_NUMBER,
          description: 'Largest AppBundle upload, in MB',
        },
        limitMonthlyProcessingTimeInHours: {
          ...LIMIT_NUMBER,
          description:
            'Total engine processing time allowed per calendar month across all engines, in hours; null when no monthly cap is set',
        },
      },
    },
    backendLimits: {
      type: 'json',
      description:
        'Per-engine limits keyed by engine name (for example Revit): limitProcessingTimeSec (longest WorkItem, including downloads and uploads) and limitTotalUncompressedAppsSizeInMB',
    },
  },
}
