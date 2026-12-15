/** The saved Duo credential, filled by the executor after it authorizes the connection. */
export interface DuoAuthParams {
  /** Secret key. */
  accessToken: string
  /** API hostname. */
  domain: string
  /** Integration key. */
  providerWorkspaceId: string
}

export interface DuoConfirmation {
  verified: boolean
  prompted: boolean
  result: string
  status: string | null
  statusMessage: string | null
  txid: string | null
  verificationCode: string | null
}

export interface DuoPasscodeCheck {
  accepted: boolean
  checked: boolean
  result: string
  status: string | null
  statusMessage: string | null
}

export interface DuoGetAuthStatusParams extends DuoAuthParams {
  txid: string
}

export interface DuoPreauthParams extends DuoAuthParams {
  username?: string
  userId?: string
  ipAddress?: string
}

export interface DuoSendVerificationPushParams extends DuoAuthParams {
  userId: string
  phoneId: string
}

export interface DuoGetVerificationPushParams extends DuoAuthParams {
  userId: string
  pushId: string
}

export interface DuoListUsersParams extends DuoAuthParams {
  limit?: number
  offset?: number
}

export interface DuoFindUserParams extends DuoAuthParams {
  username?: string
  email?: string
}

export interface DuoGetUserParams extends DuoAuthParams {
  userId: string
}

export interface DuoCreateUserParams extends DuoAuthParams {
  username: string
  email?: string
  realname?: string
  firstname?: string
  lastname?: string
  notes?: string
  alias1?: string
  alias2?: string
  alias3?: string
  alias4?: string
}

export interface DuoUpdateUserParams extends DuoAuthParams {
  userId: string
  newUsername?: string
  email?: string
  realname?: string
  firstname?: string
  lastname?: string
  status?: string
  notes?: string
  alias1?: string
  alias2?: string
  alias3?: string
  alias4?: string
}

export interface DuoDeleteUserParams extends DuoAuthParams {
  userId: string
}

export interface DuoTrashUsersParams extends DuoAuthParams {
  userIds: unknown
}

export interface DuoRestoreUsersParams extends DuoAuthParams {
  userIds: unknown
}

export interface DuoEnrollUserParams extends DuoAuthParams {
  username: string
  email: string
  validSecs?: number
}

export type DuoListDirectorySyncsParams = DuoAuthParams

export interface DuoSyncUserParams extends DuoAuthParams {
  directoryKey: string
  username: string
}

export interface DuoCreateBypassCodesParams extends DuoAuthParams {
  userId: string
  count?: number
  validSecs?: number
  reuseCount?: number
  replaceExisting?: boolean
}

export interface DuoListBypassCodesParams extends DuoAuthParams {
  limit?: number
  offset?: number
}

export interface DuoListUserBypassCodesParams extends DuoAuthParams {
  userId: string
  limit?: number
  offset?: number
}

export interface DuoDeleteBypassCodeParams extends DuoAuthParams {
  bypassCodeId: string
}

export interface DuoListGroupsParams extends DuoAuthParams {
  limit?: number
  offset?: number
}

export interface DuoListUserGroupsParams extends DuoAuthParams {
  userId: string
  limit?: number
  offset?: number
}

export interface DuoListGroupMembersParams extends DuoAuthParams {
  groupId: string
  limit?: number
  offset?: number
}

export interface DuoCreateGroupParams extends DuoAuthParams {
  name: string
  description?: string
  groupStatus?: string
}

export interface DuoUpdateGroupParams extends DuoAuthParams {
  groupId: string
  name?: string
  description?: string
  groupStatus?: string
}

export interface DuoDeleteGroupParams extends DuoAuthParams {
  groupId: string
}

export interface DuoAddUserToGroupParams extends DuoAuthParams {
  userId: string
  groupId: string
}

export interface DuoRemoveUserFromGroupParams extends DuoAuthParams {
  userId: string
  groupId: string
}

export interface DuoListPhonesParams extends DuoAuthParams {
  limit?: number
  offset?: number
}

export interface DuoListUserPhonesParams extends DuoAuthParams {
  userId: string
  limit?: number
  offset?: number
}

export interface DuoGetPhoneParams extends DuoAuthParams {
  phoneId: string
}

export interface DuoCreatePhoneParams extends DuoAuthParams {
  number?: string
  name?: string
  extension?: string
  phoneType?: string
  platform?: string
}

export interface DuoUpdatePhoneParams extends DuoAuthParams {
  phoneId: string
  number?: string
  name?: string
  extension?: string
  phoneType?: string
  platform?: string
}

export interface DuoDeletePhoneParams extends DuoAuthParams {
  phoneId: string
}

export interface DuoAddPhoneToUserParams extends DuoAuthParams {
  userId: string
  phoneId: string
}

export interface DuoRemovePhoneFromUserParams extends DuoAuthParams {
  userId: string
  phoneId: string
}

export interface DuoCreateActivationCodeParams extends DuoAuthParams {
  phoneId: string
  validSecs?: number
  install?: boolean
}

export interface DuoSendActivationSmsParams extends DuoAuthParams {
  phoneId: string
  validSecs?: number
  install?: boolean
}

export interface DuoSendSmsPasscodesParams extends DuoAuthParams {
  phoneId: string
}

export interface DuoSetPhoneQuarantineParams extends DuoAuthParams {
  phoneId: string
  quarantined: boolean
  reason?: string
}

export interface DuoListHardwareTokensParams extends DuoAuthParams {
  tokenType?: string
  serial?: string
  limit?: number
  offset?: number
}

export interface DuoListUserHardwareTokensParams extends DuoAuthParams {
  userId: string
  limit?: number
  offset?: number
}

export interface DuoGetHardwareTokenParams extends DuoAuthParams {
  tokenId: string
}

export interface DuoCreateHardwareTokenParams extends DuoAuthParams {
  tokenType: string
  serial: string
  hotpSecret?: string
  counter?: number
  privateIdSecret?: string
  aesKeySecret?: string
}

export interface DuoDeleteHardwareTokenParams extends DuoAuthParams {
  tokenId: string
}

export interface DuoResyncHardwareTokenParams extends DuoAuthParams {
  tokenId: string
  code1: string
  code2: string
  code3: string
}

export interface DuoAddHardwareTokenToUserParams extends DuoAuthParams {
  userId: string
  tokenId: string
}

export interface DuoRemoveHardwareTokenFromUserParams extends DuoAuthParams {
  userId: string
  tokenId: string
}

export interface DuoListWebauthnCredentialsParams extends DuoAuthParams {
  limit?: number
  offset?: number
}

export interface DuoListUserWebauthnCredentialsParams extends DuoAuthParams {
  userId: string
}

export interface DuoDeleteWebauthnCredentialParams extends DuoAuthParams {
  webauthnKey: string
}

export interface DuoListUserDesktopAuthenticatorsParams extends DuoAuthParams {
  userId: string
  limit?: number
  offset?: number
}

export interface DuoDeleteDesktopAuthenticatorParams extends DuoAuthParams {
  dakey: string
}

export interface DuoListEndpointsParams extends DuoAuthParams {
  limit?: number
  offset?: number
}

export interface DuoGetEndpointParams extends DuoAuthParams {
  epkey: string
}

export interface DuoListRegisteredDevicesParams extends DuoAuthParams {
  limit?: number
  offset?: number
}

export interface DuoBlockDevicesParams extends DuoAuthParams {
  compkeys: unknown
}

export interface DuoUnblockDevicesParams extends DuoAuthParams {
  compkeys: unknown
}

export interface DuoListIntegrationsParams extends DuoAuthParams {
  limit?: number
  offset?: number
}

export interface DuoGetIntegrationParams extends DuoAuthParams {
  integrationKey: string
}

export interface DuoListPoliciesParams extends DuoAuthParams {
  limit?: number
  offset?: number
}

export interface DuoGetPolicyParams extends DuoAuthParams {
  policyKey: string
}

export interface DuoGetEffectivePolicyParams extends DuoAuthParams {
  userId: string
  integrationKey: string
}

export interface DuoListAdminsParams extends DuoAuthParams {
  limit?: number
  offset?: number
}

export interface DuoGetAdminParams extends DuoAuthParams {
  adminId: string
}

export type DuoGetAccountSummaryParams = DuoAuthParams

export interface DuoGetAuthenticationLogsParams extends DuoAuthParams {
  mintime: string
  maxtime: string
  limit?: number
  nextOffset?: string
  sort?: string
  users?: unknown
  applications?: unknown
}

export interface DuoGetActivityLogsParams extends DuoAuthParams {
  mintime: string
  maxtime: string
  limit?: number
  nextOffset?: string
  sort?: string
}

export interface DuoGetTelephonyLogsParams extends DuoAuthParams {
  mintime: string
  maxtime: string
  limit?: number
  nextOffset?: string
  sort?: string
  logUsername?: string
}

export interface DuoStartIdentityVerificationParams extends DuoAuthParams {
  userId: string
}

export interface DuoGetIdentityVerificationParams extends DuoAuthParams {
  userId: string
  inquiryId?: string
}

export interface DuoCancelIdentityVerificationParams extends DuoAuthParams {
  userId: string
  inquiryId: string
}

export interface DuoSendPushParams extends DuoAuthParams {
  username?: string
  userId?: string
  factor?: string
  device?: string
  waitForResponse?: boolean
  pushType?: string
  pushInfo?: unknown
  displayUsername?: string
  ipAddress?: string
}

export interface DuoVerifyPasscodeParams extends DuoAuthParams {
  username?: string
  userId?: string
  passcodeSecret: string
  ipAddress?: string
}
