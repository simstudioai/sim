import type {
  mapIruBlueprint,
  mapIruDevice,
  mapIruUser,
  mapIruVulnerability,
} from '@/tools/iru/utils'
import type { ToolResponse } from '@/tools/types'

export interface IruAuthParams {
  accessToken: string
  domain: string
}

type IruDevice = ReturnType<typeof mapIruDevice>
type IruUser = ReturnType<typeof mapIruUser>
type IruBlueprint = ReturnType<typeof mapIruBlueprint>
type IruVulnerability = ReturnType<typeof mapIruVulnerability>

export interface IruDeviceParams extends IruAuthParams {
  deviceId: string
}

interface IruOffsetPageParams {
  limit?: number
  offset?: number
}

export interface IruListDevicesParams extends IruAuthParams, IruOffsetPageParams {
  serialNumber?: string
  deviceName?: string
  platform?: string
  blueprintId?: string
  userId?: string
  userEmail?: string
  assetTag?: string
  tagName?: string
  filevaultEnabled?: boolean | string
  ordering?: string
}

export interface IruListDevicesResponse extends ToolResponse {
  output: { devices: IruDevice[]; count: number; hasMore: boolean }
}

export interface IruGetDeviceResponse extends ToolResponse {
  output: { device: IruDevice }
}

export interface IruGetDeviceDetailsResponse extends ToolResponse {
  output: { details: Record<string, unknown> }
}

export interface IruListDeviceAppsResponse extends ToolResponse {
  output: { apps: Record<string, unknown>[] }
}

interface IruDeviceStatusLibraryItem {
  itemId: string | null
  name: string | null
  type: string | null
  status: string | null
  reportedAt: string | null
  log: string | null
  lastAuditLog: string | null
}

interface IruDeviceStatusParameter {
  itemId: string | null
  name: string | null
  category: string | null
  subcategory: string | null
  status: string | null
}

export interface IruGetDeviceStatusResponse extends ToolResponse {
  output: {
    libraryItems: IruDeviceStatusLibraryItem[]
    parameters: IruDeviceStatusParameter[]
  }
}

export interface IruUpdateDeviceParams extends IruDeviceParams {
  blueprintId?: string
  userId?: string
  assetTag?: string
  tags?: string | string[]
}

export interface IruDevicePageParams extends IruDeviceParams, IruOffsetPageParams {}

interface IruDeviceActivity {
  id: number | null
  createdAt: string | null
  actionType: string | null
  details: Record<string, unknown> | null
  blueprint: { id: string | null; name: string | null } | null
}

export interface IruListDeviceActivityResponse extends ToolResponse {
  output: { activity: IruDeviceActivity[]; count: number | null; hasMore: boolean }
}

interface IruDeviceCommand {
  uuid: string | null
  commandType: string | null
  requestType: string | null
  status: number | null
  attempts: number | null
  dateRequested: string | null
  dateCompleted: string | null
  lastPushed: string | null
}

export interface IruListDeviceCommandsResponse extends ToolResponse {
  output: { commands: IruDeviceCommand[]; count: number | null; hasMore: boolean }
}

export interface IruUnlockAccountParams extends IruDeviceParams {
  userName: string
}

export interface IruSetDeviceNameParams extends IruDeviceParams {
  newDeviceName: string
}

export interface IruLockDeviceParams extends IruDeviceParams {
  confirmLock: boolean
  message?: string
  phoneNumber?: string
}

export interface IruRestartDeviceParams extends IruDeviceParams {
  confirmRestart: boolean
  notifyUser?: boolean | string
}

export interface IruShutdownDeviceParams extends IruDeviceParams {
  confirmShutdown: boolean
}

export interface IruEraseDeviceParams extends IruDeviceParams {
  confirmErase: boolean
}

export interface IruDeleteDeviceParams extends IruDeviceParams {
  confirmDelete: boolean
}

export interface IruClearPasscodeParams extends IruDeviceParams {
  confirmClearPasscode: boolean
}

export interface IruEnableLostModeParams extends IruDeviceParams {
  confirmEnableLostMode: boolean
  message?: string
  phoneNumber?: string
  footnote?: string
}

export interface IruDisableLostModeParams extends IruDeviceParams {
  confirmDisableLostMode: boolean
}

export interface IruDeviceActionResponse extends ToolResponse {
  output: { accepted: boolean }
}

export interface IruListUsersParams extends IruAuthParams {
  email?: string
  integrationId?: string
  archived?: boolean | string
  limit?: number
  cursor?: string
}

export interface IruListUsersResponse extends ToolResponse {
  output: { users: IruUser[]; nextCursor: string | null }
}

export interface IruGetUserParams extends IruAuthParams {
  userId: string
}

export interface IruGetUserResponse extends ToolResponse {
  output: { user: IruUser }
}

export interface IruListBlueprintsParams extends IruAuthParams, IruOffsetPageParams {
  blueprintName?: string
}

export interface IruListBlueprintsResponse extends ToolResponse {
  output: { blueprints: IruBlueprint[]; count: number | null; hasMore: boolean }
}

export interface IruListAuditEventsParams extends IruAuthParams {
  startDate?: string
  endDate?: string
  sortBy?: string
  limit?: number
  cursor?: string
}

interface IruAuditEvent {
  id: string | null
  action: string | null
  occurredAt: string | null
  actorId: string | null
  actorType: string | null
  targetId: string | null
  targetType: string | null
  targetComponent: string | null
  newState: Record<string, unknown> | null
  metadata: Record<string, unknown> | null
}

export interface IruListAuditEventsResponse extends ToolResponse {
  output: { events: IruAuditEvent[]; nextCursor: string | null }
}

export interface IruVulnerabilityPageParams {
  vulnerabilityFilter?: string | Record<string, unknown>
  vulnerabilitySort?: string
  limit?: number
  page?: number
}

export interface IruListVulnerabilitiesParams extends IruAuthParams, IruVulnerabilityPageParams {}

export interface IruListVulnerabilitiesResponse extends ToolResponse {
  output: {
    vulnerabilities: (IruVulnerability & { software: string[]; status: string | null })[]
    count: number | null
    hasMore: boolean
  }
}

export interface IruGetVulnerabilityParams extends IruAuthParams {
  cveId: string
}

export interface IruGetVulnerabilityResponse extends ToolResponse {
  output: {
    vulnerability: IruVulnerability & {
      description: string | null
      epssScore: number | null
      softwareCount: number | null
      publishedAt: string | null
      modifiedAt: string | null
    }
  }
}

export interface IruListVulnerabilityDevicesParams
  extends IruGetVulnerabilityParams,
    IruVulnerabilityPageParams {}

interface IruAffectedDevice {
  deviceId: string | null
  deviceName: string | null
  serialNumber: string | null
  model: string | null
  osVersion: string | null
  blueprintId: string | null
  blueprintName: string | null
  assignedUser: string | null
  installCount: number | null
  software: {
    name: string | null
    version: string | null
    path: string | null
    detectionDate: string | null
  } | null
}

export interface IruListVulnerabilityDevicesResponse extends ToolResponse {
  output: { affectedDevices: IruAffectedDevice[]; count: number | null; hasMore: boolean }
}
