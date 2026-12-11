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
