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
interface JamfMdmCommandResponse extends ToolResponse {
  output: {
    accepted: boolean
    commandId: string | null
  }
}

/** An action queued on one device record. */
interface JamfDeviceActionResponse extends ToolResponse {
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

export interface JamfUpdateComputerGroupMembersParams extends JamfAuth {
  groupId: string
  membershipAction: string
  deviceIds: string | string[]
}

export interface JamfUpdateComputerGroupMembersResponse extends ToolResponse {
  output: {
    updated: boolean
  }
}

export interface JamfUpdateMobileDeviceGroupMembersParams extends JamfAuth {
  groupId: string
  membershipAction: string
  deviceIds: string | string[]
}

export interface JamfUpdateMobileDeviceGroupMembersResponse extends ToolResponse {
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

export interface JamfRestartDeviceParams extends JamfAuth {
  managementId: string
  notifyUser?: boolean
}

export type JamfRestartDeviceResponse = JamfMdmCommandResponse

export interface JamfLockDeviceParams extends JamfAuth {
  managementId: string
  deviceKind: string
  message?: string
  phoneNumber?: string
  unlockPassword?: string
}

export type JamfLockDeviceResponse = JamfMdmCommandResponse

export interface JamfEnableLostModeParams extends JamfAuth {
  managementId: string
  message?: string
  phoneNumber?: string
  footnote?: string
}

export type JamfEnableLostModeResponse = JamfMdmCommandResponse

export interface JamfDisableLostModeParams extends JamfAuth {
  managementId: string
}

export type JamfDisableLostModeResponse = JamfMdmCommandResponse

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

export type JamfUnmanageComputerResponse = JamfDeviceActionResponse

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

export type JamfUnmanageMobileDeviceResponse = JamfDeviceActionResponse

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

export interface JamfRequestDeviceLocationParams extends JamfAuth {
  managementId: string
}

export type JamfRequestDeviceLocationResponse = JamfMdmCommandResponse

export interface JamfPlayLostModeSoundParams extends JamfAuth {
  managementId: string
}

export type JamfPlayLostModeSoundResponse = JamfMdmCommandResponse

export interface JamfShutDownDeviceParams extends JamfAuth {
  managementId: string
}

export type JamfShutDownDeviceResponse = JamfMdmCommandResponse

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
