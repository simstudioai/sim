import type {
  JumpCloudDevice,
  JumpCloudUser,
  mapJumpCloudApplication,
  mapJumpCloudCommandResult,
  mapJumpCloudGraphObject,
  mapJumpCloudGroup,
} from '@/tools/jumpcloud/utils'
import type { ToolResponse } from '@/tools/types'

export interface JumpCloudAuthParams {
  accessToken: string
  /** Region of the selected credential: us, eu, or in. Absent means us. */
  domain?: string
  /** Organization ID bound to the credential, for multi-tenant admins. */
  providerWorkspaceId?: string
}

export interface JumpCloudPageParams {
  limit?: number
  skip?: number
}

type JumpCloudGraphObject = ReturnType<typeof mapJumpCloudGraphObject>
type JumpCloudGroup = ReturnType<typeof mapJumpCloudGroup>

export interface JumpCloudUserIdParams extends JumpCloudAuthParams {
  userId: string
}

export interface JumpCloudSearchParams extends JumpCloudAuthParams, JumpCloudPageParams {
  searchTerm?: string
  searchFields?: string
  filter?: string
}

export interface JumpCloudSearchUsersResponse extends ToolResponse {
  output: { users: JumpCloudUser[]; totalCount: number | null }
}

export interface JumpCloudUserResponse extends ToolResponse {
  output: { user: JumpCloudUser }
}

export interface JumpCloudUserFields {
  username?: string
  email?: string
  firstname?: string
  lastname?: string
  displayname?: string
  department?: string
  jobTitle?: string
  employeeIdentifier?: string
  company?: string
  location?: string
  manager?: string
  alternateEmail?: string
}

export interface JumpCloudCreateUserParams extends JumpCloudAuthParams, JumpCloudUserFields {
  username: string
  email: string
  state?: string
}

export interface JumpCloudUpdateUserParams extends JumpCloudUserIdParams, JumpCloudUserFields {
  state?: string
}

export interface JumpCloudActivateUserParams extends JumpCloudUserIdParams {
  sendEmail?: string
  emailAddress?: string
}

export interface JumpCloudResetUserMfaParams extends JumpCloudUserIdParams {
  exclusionDays?: number
  exclusionUntil?: string
}

export interface JumpCloudUserActionResponse extends ToolResponse {
  output: { userId: string; success: boolean }
}

export interface JumpCloudListUserGroupsParams extends JumpCloudAuthParams, JumpCloudPageParams {
  filter?: string
}

export interface JumpCloudListUserGroupsResponse extends ToolResponse {
  output: { groups: JumpCloudGroup[]; count: number }
}

export interface JumpCloudGroupIdPageParams extends JumpCloudAuthParams, JumpCloudPageParams {
  groupId: string
}

export interface JumpCloudUserIdPageParams extends JumpCloudUserIdParams, JumpCloudPageParams {}

export interface JumpCloudDeviceIdPageParams extends JumpCloudAuthParams, JumpCloudPageParams {
  deviceId: string
}

export interface JumpCloudGraphListResponse extends ToolResponse {
  output: { items: JumpCloudGraphObject[]; count: number }
}

export interface JumpCloudGroupMemberParams extends JumpCloudAuthParams {
  groupId: string
  userId: string
}

export interface JumpCloudGroupMemberResponse extends ToolResponse {
  output: { groupId: string; userId: string; success: boolean }
}

export interface JumpCloudSearchDevicesResponse extends ToolResponse {
  output: { devices: JumpCloudDevice[]; totalCount: number | null }
}

export interface JumpCloudGetDeviceParams extends JumpCloudAuthParams {
  deviceId: string
}

export interface JumpCloudDeviceActionParams extends JumpCloudGetDeviceParams {
  /** Six-digit PIN; JumpCloud requires one to lock or erase a Mac. */
  pin?: string
}

export interface JumpCloudDeviceUserParams extends JumpCloudGetDeviceParams {
  userId: string
}

export interface JumpCloudDeviceUserResponse extends ToolResponse {
  output: { deviceId: string; userId: string; success: boolean }
}

export interface JumpCloudDeviceResponse extends ToolResponse {
  output: { device: JumpCloudDevice }
}

export interface JumpCloudQueryEventsParams extends JumpCloudAuthParams {
  services: string
  startTime: string
  endTime?: string
  searchTerm?: string
  sort?: string
  limit?: number
  searchAfter?: string
}

export interface JumpCloudQueryEventsResponse extends ToolResponse {
  output: {
    events: Record<string, unknown>[]
    count: number
    hasMore: boolean
    searchAfter: unknown[] | null
  }
}

export interface JumpCloudDeviceActionResponse extends ToolResponse {
  output: { deviceId: string; success: boolean }
}

export interface JumpCloudRunCommandParams extends JumpCloudAuthParams {
  commandId: string
  deviceIds: string
}

export interface JumpCloudRunCommandResponse extends ToolResponse {
  output: { deviceIds: string[]; queueIds: string[]; workflowInstanceId: string | null }
}

export interface JumpCloudDeleteUserParams extends JumpCloudUserIdParams {
  cascadeManager?: boolean | string
}

export interface JumpCloudResendActivationEmailParams extends JumpCloudUserIdParams {
  emailAddress?: string
}

type JumpCloudCommandResult = ReturnType<typeof mapJumpCloudCommandResult>

export interface JumpCloudSearchCommandsResponse extends ToolResponse {
  output: {
    commands: {
      id: string | null
      name: string | null
      description: string | null
      commandType: string | null
      launchType: string | null
      trigger: string | null
      schedule: string | null
      scheduleRepeatType: string | null
      managedBy: string | null
      createdAt: string | null
      updatedAt: string | null
    }[]
    totalCount: number | null
  }
}

export interface JumpCloudSearchCommandResultsResponse extends ToolResponse {
  output: { results: JumpCloudCommandResult[]; totalCount: number | null }
}

export interface JumpCloudGetCommandResultParams extends JumpCloudAuthParams {
  commandResultId: string
}

export interface JumpCloudCommandResultResponse extends ToolResponse {
  output: { result: JumpCloudCommandResult }
}

export interface JumpCloudListApplicationsParams extends JumpCloudAuthParams, JumpCloudPageParams {
  filter?: string
}

export interface JumpCloudListApplicationsResponse extends ToolResponse {
  output: { applications: ReturnType<typeof mapJumpCloudApplication>[]; totalCount: number | null }
}

export interface JumpCloudApplicationIdParams extends JumpCloudAuthParams {
  applicationId: string
}

export interface JumpCloudApplicationIdPageParams
  extends JumpCloudApplicationIdParams,
    JumpCloudPageParams {}

export interface JumpCloudApplicationGroupParams extends JumpCloudApplicationIdParams {
  groupId: string
}

export interface JumpCloudApplicationGroupResponse extends ToolResponse {
  output: { applicationId: string; groupId: string; success: boolean }
}

export interface JumpCloudApplicationUserParams extends JumpCloudApplicationIdParams {
  userId: string
}

export interface JumpCloudApplicationUserResponse extends ToolResponse {
  output: { applicationId: string; userId: string; success: boolean }
}
