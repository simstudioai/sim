import type { ToolResponse } from '@/tools/types'

/** Auth and region params every Design Automation tool receives. */
export interface DesignAutomationAuthParams {
  accessToken: string
  /** The app-only credential's saved default region; cleared for user connections. */
  credentialRegion?: string
  /** US, IND, or DEU; blank uses the connection default, else US. */
  region?: string
}

export interface DesignAutomationListParams extends DesignAutomationAuthParams {
  page?: string
}

export interface DesignAutomationListEnginesResponse extends ToolResponse {
  output: {
    engines: string[]
    nextPageToken: string | null
  }
}

export interface DesignAutomationGetEngineParams extends DesignAutomationAuthParams {
  engineId: string
}

export interface DesignAutomationGetEngineResponse extends ToolResponse {
  output: {
    id: string
    productVersion: string | null
    description: string | null
    version: number | null
    priorityPass: boolean
  }
}

export interface DesignAutomationListActivitiesResponse extends ToolResponse {
  output: {
    activities: string[]
    nextPageToken: string | null
  }
}

export interface DesignAutomationGetActivityParams extends DesignAutomationAuthParams {
  activityId: string
}

export interface DesignAutomationGetActivityResponse extends ToolResponse {
  output: {
    id: string
    engine: string | null
    description: string | null
    version: number | null
    commandLine: string[]
    appbundles: string[]
    parameters: Record<string, unknown>
    settings: Record<string, unknown>
  }
}

export interface DesignAutomationListActivityAliasesParams extends DesignAutomationListParams {
  activityName: string
}

export interface DesignAutomationListActivityVersionsResponse extends ToolResponse {
  output: {
    versions: number[]
    nextPageToken: string | null
  }
}

export interface DesignAutomationListAppBundlesResponse extends ToolResponse {
  output: {
    appbundles: string[]
    nextPageToken: string | null
  }
}

export interface DesignAutomationServiceLimitsResponse extends ToolResponse {
  output: {
    frontendLimits: {
      limitPayloadSizeInKB: number | null
      limitVersions: number | null
      limitAliases: number | null
      limitPublicAliases: number | null
      limitAppUploadSizeInMB: number | null
      limitMonthlyProcessingTimeInHours: number | null
    }
    backendLimits: Record<string, unknown>
  }
}

export interface DesignAutomationAlias {
  id: string
  version: number | null
  receiver: string[]
}

export interface DesignAutomationListActivityAliasesResponse extends ToolResponse {
  output: {
    aliases: DesignAutomationAlias[]
    nextPageToken: string | null
  }
}

export interface DesignAutomationGetNicknameResponse extends ToolResponse {
  output: {
    nickname: string
    hasPublicKey: boolean
  }
}

export interface DesignAutomationWorkItemOutput {
  id: string
  status: string
  progress: string | null
  reportUrl: string | null
  debugInfoUrl: string | null
  activityId: string | null
  stats: {
    timeQueued: string | null
    timeDownloadStarted: string | null
    timeInstructionsStarted: string | null
    timeInstructionsEnded: string | null
    timeUploadEnded: string | null
    timeFinished: string | null
    bytesDownloaded: number | null
    bytesUploaded: number | null
  }
}

export interface DesignAutomationWorkItemResponse extends ToolResponse {
  output: DesignAutomationWorkItemOutput
}

export interface DesignAutomationRunWorkItemParams extends DesignAutomationAuthParams {
  activityId: string
  arguments?: Record<string, unknown> | string
  limitProcessingTimeSec?: number | string
  activitySignature?: string
  waitForCompletion?: boolean
  /** Set only by credential resolution (an authoritative param), never by the caller. */
  credentialType?: unknown
}

export interface DesignAutomationWorkItemIdParams extends DesignAutomationAuthParams {
  workItemId: string
}

export interface DesignAutomationWorkItemReportResponse extends ToolResponse {
  output: {
    id: string
    status: string
    report: string
    reportUrl: string
  }
}

export interface DesignAutomationCancelWorkItemResponse extends ToolResponse {
  output: {
    id: string
  }
}

export interface DesignAutomationWorkItemsStatusParams extends DesignAutomationAuthParams {
  workItemIds: string | string[]
}

export interface DesignAutomationWorkItemStatusError {
  id: string
  message: string
}

export interface DesignAutomationWorkItemsStatusResponse extends ToolResponse {
  output: {
    workItems: DesignAutomationWorkItemOutput[]
    statusErrors: DesignAutomationWorkItemStatusError[]
  }
}
