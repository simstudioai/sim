import type { ToolResponse } from '@/tools/types'

interface JamfAuth {
  accessToken: string
  instanceUrl: string
}

interface JamfPaged {
  page?: number
  pageSize?: number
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
}

export interface JamfGetComputerResponse extends ToolResponse {
  output: {
    computer: Record<string, unknown>
  }
}

export interface JamfUpdateComputerParams extends JamfAuth {
  computerId: string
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
}

export interface JamfGetMobileDeviceResponse extends ToolResponse {
  output: {
    mobileDevice: Record<string, unknown>
  }
}

export interface JamfUpdateMobileDeviceParams extends JamfAuth {
  mobileDeviceId: string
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
  enforceName?: boolean
  extensionAttributes?: unknown
}

export interface JamfUpdateMobileDeviceResponse extends ToolResponse {
  output: {
    mobileDevice: Record<string, unknown>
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
    mobileDevices: Record<string, unknown>[]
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
  confirmAction: boolean
  notifyUser?: boolean
}

export interface JamfRestartDeviceResponse extends ToolResponse {
  output: {
    accepted: boolean
    commandId: string | null
  }
}

export interface JamfLockDeviceParams extends JamfAuth {
  managementId: string
  confirmLock: boolean
  deviceKind: string
  message?: string
  phoneNumber?: string
  unlockPassword?: string
}

export interface JamfLockDeviceResponse extends ToolResponse {
  output: {
    accepted: boolean
    commandId: string | null
  }
}

export interface JamfEnableLostModeParams extends JamfAuth {
  managementId: string
  confirmAction: boolean
  message?: string
  phoneNumber?: string
  footnote?: string
}

export interface JamfEnableLostModeResponse extends ToolResponse {
  output: {
    accepted: boolean
    commandId: string | null
  }
}

export interface JamfDisableLostModeParams extends JamfAuth {
  managementId: string
}

export interface JamfDisableLostModeResponse extends ToolResponse {
  output: {
    accepted: boolean
    commandId: string | null
  }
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

export interface JamfRedeployManagementFrameworkResponse extends ToolResponse {
  output: {
    accepted: boolean
    commandUuid: string | null
  }
}

export interface JamfEraseComputerParams extends JamfAuth {
  computerId: string
  confirmErase: boolean
  unlockPassword?: string
}

export interface JamfEraseComputerResponse extends ToolResponse {
  output: {
    accepted: boolean
    commandUuid: string | null
  }
}

export interface JamfEraseMobileDeviceParams extends JamfAuth {
  mobileDeviceId: string
  confirmErase: boolean
  preserveDataPlan?: boolean
  disallowProximitySetup?: boolean
  clearActivationLock?: boolean
  returnToService?: boolean
}

export interface JamfEraseMobileDeviceResponse extends ToolResponse {
  output: {
    accepted: boolean
    commandUuid: string | null
  }
}

export interface JamfUnmanageComputerParams extends JamfAuth {
  computerId: string
  confirmUnmanage: boolean
}

export interface JamfUnmanageComputerResponse extends ToolResponse {
  output: {
    accepted: boolean
    commandUuid: string | null
  }
}

export interface JamfUnmanageMobileDeviceParams extends JamfAuth {
  mobileDeviceId: string
  confirmUnmanage: boolean
}

export interface JamfUnmanageMobileDeviceResponse extends ToolResponse {
  output: {
    accepted: boolean
    commandUuid: string | null
  }
}

export interface JamfCreateSoftwareUpdatePlanParams extends JamfAuth {
  deviceId: string
  confirmAction: boolean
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
