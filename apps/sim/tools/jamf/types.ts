import type { ToolResponse } from '@/tools/types'

interface JamfAuth {
  accessToken: string
  instanceUrl: string
}

interface JamfPaged {
  page?: number
  pageSize?: number
}

interface JamfDeviceFields {
  name?: string
  assetTag?: string
  siteId?: string
  username?: string
  realName?: string
  email?: string
  position?: string
  phone?: string
  departmentId?: string
  buildingId?: string
  room?: string
}

/** A queued MDM command. */
export interface JamfMdmCommandResponse extends ToolResponse {
  output: {
    accepted: boolean
    commandId: string | null
  }
}

/** An action queued on one device record. */
export interface JamfDeviceActionResponse extends ToolResponse {
  output: {
    accepted: boolean
    commandUuid: string | null
  }
}

export interface JamfListComputersParams extends JamfAuth, JamfPaged {
  sections?: string
  filter?: string
  sort?: string
}

export interface JamfListComputersResponse extends ToolResponse {
  output: {
    computers: Record<string, unknown>[]
    totalCount: number | null
  }
}

export interface JamfGetComputerParams extends JamfAuth {
  computerId: string
  sections?: string
}

export interface JamfGetComputerResponse extends ToolResponse {
  output: {
    computer: Record<string, unknown>
  }
}

export interface JamfUpdateComputerParams extends JamfAuth, JamfDeviceFields {
  computerId: string
  extensionAttributes?: unknown
}

export interface JamfUpdateComputerResponse extends ToolResponse {
  output: {
    updated: boolean
  }
}

export interface JamfListMobileDevicesParams extends JamfAuth, JamfPaged {
  sections?: string
  filter?: string
  sort?: string
}

export interface JamfListMobileDevicesResponse extends ToolResponse {
  output: {
    mobileDevices: Record<string, unknown>[]
    totalCount: number | null
  }
}

export interface JamfGetMobileDeviceParams extends JamfAuth {
  mobileDeviceId: string
  sections?: string
}

export interface JamfGetMobileDeviceResponse extends ToolResponse {
  output: {
    mobileDevice: Record<string, unknown>
  }
}

export interface JamfUpdateMobileDeviceParams extends JamfAuth, JamfDeviceFields {
  mobileDeviceId: string
  enforceName?: boolean
  extensionAttributes?: unknown
}

export interface JamfUpdateMobileDeviceResponse extends ToolResponse {
  output: {
    updated: boolean
  }
}

export interface JamfListGroupsParams extends JamfAuth, JamfPaged {
  filter?: string
  sort?: string
}

export interface JamfListGroupsResponse extends ToolResponse {
  output: {
    groups: Record<string, unknown>[]
    totalCount: number | null
  }
}

export interface JamfListComputerGroupMembersParams extends JamfAuth {
  groupId: string
}

export interface JamfListComputerGroupMembersResponse extends ToolResponse {
  output: {
    group: { id: number | null; name: string | null; isSmart: boolean | null }
    computers: {
      id: number | null
      name: string | null
      serialNumber: string | null
      macAddress: string | null
    }[]
  }
}

export interface JamfListMobileDeviceGroupMembersParams extends JamfAuth, JamfPaged {
  groupId: string
  groupKind: string
}

export interface JamfListMobileDeviceGroupMembersResponse extends ToolResponse {
  output: {
    mobileDevices: {
      mobileDeviceId: string | null
      managementId: string | null
      displayName: string | null
      serialNumber: string | null
      udid: string | null
      model: string | null
      osVersion: string | null
      username: string | null
      managed: boolean | null
    }[]
    totalCount: number | null
  }
}

export interface JamfUpdateGroupMembersParams extends JamfAuth {
  groupId: string
  membershipAction: string
  deviceIds: string | string[]
  allowedGroupIds?: string
}

export interface JamfUpdateGroupMembersResponse extends ToolResponse {
  output: {
    updated: boolean
  }
}

export interface JamfListMdmCommandsParams extends JamfAuth, JamfPaged {
  filter: string
  sort?: string
}

export interface JamfListMdmCommandsResponse extends ToolResponse {
  output: {
    commands: Record<string, unknown>[]
    totalCount: number | null
  }
}

export interface JamfMdmCommandParams extends JamfAuth {
  managementId: string
}

export interface JamfRestartDeviceParams extends JamfMdmCommandParams {
  notifyUser?: boolean
}

export interface JamfLockDeviceParams extends JamfMdmCommandParams {
  deviceKind: string
  message?: string
  phoneNumber?: string
  unlockPassword?: string
}

export interface JamfEnableLostModeParams extends JamfMdmCommandParams {
  message?: string
  phoneNumber?: string
  footnote?: string
}

export interface JamfSendBlankPushParams extends JamfAuth {
  managementIds: string | string[]
}

export interface JamfSendBlankPushResponse extends ToolResponse {
  output: {
    accepted: boolean
    failedIds: unknown[]
  }
}

export interface JamfRedeployManagementFrameworkParams extends JamfAuth {
  computerId: string
}

export type JamfRedeployManagementFrameworkResponse = JamfDeviceActionResponse

export interface JamfEraseComputerParams extends JamfAuth {
  computerId: string
  unlockPassword?: string
}

export type JamfEraseComputerResponse = JamfDeviceActionResponse

export interface JamfEraseMobileDeviceParams extends JamfAuth {
  mobileDeviceId: string
  preserveDataPlan?: boolean
  disallowProximitySetup?: boolean
  clearActivationLock?: boolean
  returnToService?: boolean
}

export type JamfEraseMobileDeviceResponse = JamfDeviceActionResponse

export interface JamfUnmanageComputerParams extends JamfAuth {
  computerId: string
}

export interface JamfDeleteComputerParams extends JamfAuth {
  computerId: string
}

export interface JamfDeleteComputerResponse extends ToolResponse {
  output: {
    deleted: boolean
  }
}

export interface JamfUnmanageMobileDeviceParams extends JamfAuth {
  mobileDeviceId: string
}

export interface JamfCreateSoftwareUpdatePlanParams extends JamfAuth {
  deviceId: string
  objectType: string
  updateAction: string
  versionType: string
  specificVersion?: string
  maxDeferrals?: number
  forceInstallLocalDateTime?: string
}

export interface JamfCreateSoftwareUpdatePlanResponse extends ToolResponse {
  output: {
    accepted: boolean
    planId: string | null
  }
}

export interface JamfListSoftwareUpdatePlansParams extends JamfAuth, JamfPaged {
  filter?: string
  sort?: string
}

export interface JamfListSoftwareUpdatePlansResponse extends ToolResponse {
  output: {
    plans: Record<string, unknown>[]
    totalCount: number | null
  }
}

export type JamfListPoliciesParams = JamfAuth

export interface JamfListPoliciesResponse extends ToolResponse {
  output: {
    policies: { id: number | null; name: string | null }[]
  }
}

export interface JamfGetComputerHistoryParams extends JamfAuth {
  computerId: string
  historyType: string
}

export interface JamfGetComputerHistoryResponse extends ToolResponse {
  output: {
    history: Record<string, unknown>
  }
}

export interface JamfListDepartmentsParams extends JamfAuth, JamfPaged {
  filter?: string
  sort?: string
}

export interface JamfListDepartmentsResponse extends ToolResponse {
  output: {
    departments: { id: string | null; name: string | null }[]
    totalCount: number | null
  }
}

export interface JamfListBuildingsParams extends JamfAuth, JamfPaged {
  filter?: string
  sort?: string
}

export interface JamfListBuildingsResponse extends ToolResponse {
  output: {
    buildings: Record<string, string | null>[]
    totalCount: number | null
  }
}

export type JamfListSitesParams = JamfAuth

export interface JamfListSitesResponse extends ToolResponse {
  output: {
    sites: { id: string | null; name: string | null }[]
  }
}

export interface JamfListComputerExtensionAttributesParams extends JamfAuth, JamfPaged {
  filter?: string
  sort?: string
}

export interface JamfListComputerExtensionAttributesResponse extends ToolResponse {
  output: {
    extensionAttributes: {
      id: string | null
      name: string | null
      description: string | null
      dataType: string | null
      inputType: string | null
      inventoryDisplayType: string | null
      enabled: boolean | null
      popupMenuChoices: string[]
    }[]
    totalCount: number | null
  }
}

export interface JamfListMobileDeviceExtensionAttributesParams extends JamfAuth, JamfPaged {
  filter?: string
  sort?: string
}

export interface JamfListMobileDeviceExtensionAttributesResponse extends ToolResponse {
  output: {
    extensionAttributes: {
      id: string | null
      name: string | null
      description: string | null
      dataType: string | null
      inputType: string | null
      inventoryDisplayType: string | null
      popupMenuChoices: string[]
    }[]
    totalCount: number | null
  }
}

interface JamfComputerRef {
  id: number | null
  name: string | null
  udid: string | null
  serialNumber: string | null
}

interface JamfNamedRef {
  id: number | null
  name: string | null
}

export interface JamfFindComputersByApplicationParams extends JamfAuth {
  applicationName: string
  version?: string
  belowVersion?: string
}

export interface JamfFindComputersByApplicationResponse extends ToolResponse {
  output: {
    versions: { number: string | null; computerCount: number; computers?: JamfComputerRef[] }[]
    uniqueComputers: JamfComputerRef[]
    matchingComputers: JamfComputerRef[] | null
    unparsedVersions: { version: string | null; computerCount: number }[] | null
    truncated: boolean
  }
}

export type JamfListPatchTitlesParams = JamfAuth

export interface JamfListPatchTitlesResponse extends ToolResponse {
  output: {
    titles: {
      id: string | null
      displayName: string | null
      softwareTitleName: string | null
      softwareTitlePublisher: string | null
      softwareTitleId: string | null
      jamfOfficial: boolean | null
      patchSourceName: string | null
      siteId: string | null
    }[]
  }
}

export interface JamfGetPatchSummaryParams extends JamfAuth {
  titleId: string
}

export interface JamfGetPatchSummaryResponse extends ToolResponse {
  output: {
    summary: {
      title: string | null
      latestVersion: string | null
      releaseDate: string | null
      upToDate: number | null
      outOfDate: number | null
    }
  }
}

export interface JamfGetPatchReportParams extends JamfAuth, JamfPaged {
  titleId: string
  version?: string
  notVersion?: string
  sort?: string
}

export interface JamfGetPatchReportResponse extends ToolResponse {
  output: {
    patchReport: {
      computerName: string | null
      deviceId: string | null
      username: string | null
      operatingSystemVersion: string | null
      lastCheckIn: string | null
      buildingName: string | null
      departmentName: string | null
      siteName: string | null
      version: string | null
    }[]
    totalCount: number | null
  }
}

export interface JamfGetPatchDefinitionsParams extends JamfAuth, JamfPaged {
  titleId: string
}

export interface JamfGetPatchDefinitionsResponse extends ToolResponse {
  output: {
    definitions: {
      version: string | null
      minimumOperatingSystem: string | null
      releaseDate: string | null
      rebootRequired: boolean | null
      killApps: { appName: string | null }[]
      absoluteOrderId: string | null
    }[]
    totalCount: number | null
  }
}

export interface JamfListPatchPoliciesParams extends JamfAuth, JamfPaged {
  titleId?: string
  policyEnabled?: boolean
}

export interface JamfListPatchPoliciesResponse extends ToolResponse {
  output: {
    patchPolicies: {
      id: string | null
      policyName: string | null
      policyEnabled: boolean | null
      policyTargetVersion: string | null
      policyDeploymentMethod: string | null
      softwareTitle: string | null
      softwareTitleConfigurationId: string | null
      pending: number | null
      completed: number | null
      deferred: number | null
      failed: number | null
    }[]
    totalCount: number | null
  }
}

export interface JamfGetPatchPolicyLogsParams extends JamfAuth, JamfPaged {
  patchPolicyId: string
  computerId?: string
}

export interface JamfGetPatchPolicyLogsResponse extends ToolResponse {
  output: {
    logs: {
      patchPolicyId: string | null
      deviceId: string | null
      deviceName: string | null
      statusCode: number | null
      statusEnum: string | null
      statusDate: string | null
      attemptNumber: number | null
    }[]
    totalCount: number | null
  }
}

export interface JamfGetPatchPolicyLogDetailsParams extends JamfAuth {
  patchPolicyId: string
  computerId: string
}

export interface JamfGetPatchPolicyLogDetailsResponse extends ToolResponse {
  output: {
    attempts: {
      attemptNumber: number | null
      actions: { actionOrder: number | null; action: string | null }[]
    }[]
  }
}

export interface JamfRetryPatchPolicyParams extends JamfAuth {
  patchPolicyId: string
  deviceIds: string | string[]
}

export interface JamfRetryPatchPolicyResponse extends ToolResponse {
  output: {
    accepted: boolean
    patchPolicyId: string
    deviceIds: string[]
  }
}

export interface JamfGetPolicyParams extends JamfAuth {
  policyId: string
  includeScriptParameters?: boolean
}

export interface JamfGetPolicyResponse extends ToolResponse {
  output: {
    policy: {
      id: number | null
      general: {
        name: string | null
        enabled: boolean | null
        frequency: string | null
        triggers: {
          checkin: boolean | null
          enrollmentComplete: boolean | null
          login: boolean | null
          startup: boolean | null
          logout: boolean | null
          networkStateChanged: boolean | null
          customEvent: string | null
        }
        category: JamfNamedRef | null
        site: JamfNamedRef | null
      }
      scope: {
        allComputers: boolean | null
        computers: JamfNamedRef[]
        computerGroups: JamfNamedRef[]
        buildings: JamfNamedRef[]
        departments: JamfNamedRef[]
        limitToUserGroups: string[]
        limitations: {
          users: JamfNamedRef[]
          userGroups: JamfNamedRef[]
          networkSegments: JamfNamedRef[]
          ibeacons: JamfNamedRef[]
        }
        exclusions: {
          computers: JamfNamedRef[]
          computerGroups: JamfNamedRef[]
          buildings: JamfNamedRef[]
          departments: JamfNamedRef[]
          users: string[]
          userGroups: JamfNamedRef[]
          networkSegments: JamfNamedRef[]
          ibeacons: JamfNamedRef[]
        }
      }
      selfService: {
        enabled: boolean | null
        displayName: string | null
        description: string | null
        categories: JamfNamedRef[]
      }
      scripts: {
        id: number | null
        name: string | null
        priority: string | null
        parameters?: Record<string, string | null>
      }[]
      packages: { id: number | null; name: string | null; action: string | null }[]
      userInteraction: {
        messageStart: string | null
        allowUserToDefer: boolean | null
        messageFinish: string | null
      }
    }
  }
}

export interface JamfListScriptsParams extends JamfAuth, JamfPaged {
  nameFilter?: string
  categoryName?: string
  includeContents?: boolean
}

export interface JamfScript {
  id: string | null
  name: string | null
  info: string | null
  notes: string | null
  priority: string | null
  categoryName: string | null
  osRequirements: string | null
  /** Labels of the parameter4 to parameter11 slots. */
  [parameter: `parameter${number}`]: string | null
  scriptContents?: string | null
  scriptContentsTruncated?: boolean
}

export interface JamfListScriptsResponse extends ToolResponse {
  output: {
    scripts: JamfScript[]
    totalCount: number | null
  }
}

export type JamfGetAvailableOsUpdatesParams = JamfAuth

export interface JamfGetAvailableOsUpdatesResponse extends ToolResponse {
  output: {
    macOSVersions: string[]
    iOSVersions: string[]
    tvOSVersions: string[]
    visionOSVersions: string[]
  }
}
