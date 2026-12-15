import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toArray, toRecord } from '@sim/utils/object'
import { redactApiKeys } from '@/lib/core/security/redaction'
import {
  DUO_USER_SUMMARY_PROPERTIES,
  DUO_USER_WEBAUTHN_PROPERTIES,
  duoRecords,
  duoStrings,
  mapDuoUserSummary,
  mapDuoUserWebauthnCredential,
  requireDuoId,
} from '@/tools/duo/utils'
import type { OutputProperty } from '@/tools/types'

type DuoProperties = Record<string, OutputProperty>

export function mapDuoHardwareToken(token: Record<string, unknown>) {
  return {
    tokenId: requireDuoId(token, 'token_id'),
    type: toStringOrNull(token.type),
    serial: toStringOrNull(token.serial),
    users: duoRecords(token.users).map(mapDuoUserSummary),
    admins: duoRecords(token.admins).map((admin) => ({
      adminId: toStringOrNull(admin.admin_id),
      name: toStringOrNull(admin.name),
      email: toStringOrNull(admin.email),
    })),
  }
}

export const DUO_HARDWARE_TOKEN_PROPERTIES = {
  tokenId: { type: 'string', description: 'Hardware token ID' },
  type: {
    type: 'string',
    description: 'h6 (HOTP-6), h8 (HOTP-8), yk (YubiKey AES), or d1 (Duo-D100)',
    nullable: true,
  },
  serial: { type: 'string', description: 'Serial number', nullable: true },
  users: {
    type: 'array',
    description: 'Users of the token, when listing every token',
    items: { type: 'object', properties: DUO_USER_SUMMARY_PROPERTIES },
  },
  admins: {
    type: 'array',
    description: 'Administrators of the token, when listing every token',
    items: {
      type: 'object',
      properties: {
        adminId: { type: 'string', description: 'Administrator ID', nullable: true },
        name: { type: 'string', description: 'Name', nullable: true },
        email: { type: 'string', description: 'Email', nullable: true },
      },
    },
  },
} as const satisfies DuoProperties

export function mapDuoWebauthnCredential(credential: Record<string, unknown>) {
  const user = isRecordLike(credential.user) ? mapDuoUserSummary(credential.user) : null
  const admin = toRecord(credential.admin)
  return {
    ...mapDuoUserWebauthnCredential(credential),
    registeredAs: toStringOrNull(credential.registered_as),
    userVerificationCapable: toBooleanOrNull(credential.uv_capable),
    backupEligible: toBooleanOrNull(credential.backup_eligible),
    user,
    adminId: toStringOrNull(admin.admin_id),
  }
}

export const DUO_WEBAUTHN_PROPERTIES = {
  ...DUO_USER_WEBAUTHN_PROPERTIES,
  registeredAs: {
    type: 'string',
    description: 'platform, cross-platform, or unknown',
    nullable: true,
  },
  userVerificationCapable: {
    type: 'boolean',
    description: 'Whether it can verify the person itself, allowing passwordless sign-in',
    nullable: true,
  },
  backupEligible: {
    type: 'boolean',
    description: 'Whether it can be used from several devices (a synced passkey)',
    nullable: true,
  },
  user: {
    type: 'object',
    description: 'Its user, or null when it belongs to an administrator',
    nullable: true,
    properties: DUO_USER_SUMMARY_PROPERTIES,
  },
  adminId: {
    type: 'string',
    description: 'Its administrator, when it belongs to one',
    nullable: true,
  },
} as const satisfies DuoProperties

export function mapDuoDesktopAuthenticator(authenticator: Record<string, unknown>) {
  return {
    dakey: requireDuoId(authenticator, 'dakey'),
    deviceName: toStringOrNull(authenticator.device_name),
    osFamily: toStringOrNull(authenticator.os_family),
    duoDesktopVersion: toStringOrNull(authenticator.duo_desktop_version),
  }
}

export const DUO_DESKTOP_AUTHENTICATOR_PROPERTIES = {
  dakey: { type: 'string', description: 'Authenticator key, used to delete it' },
  deviceName: { type: 'string', description: 'Hostname', nullable: true },
  osFamily: { type: 'string', description: 'Operating system', nullable: true },
  duoDesktopVersion: { type: 'string', description: 'Duo Desktop version', nullable: true },
} as const satisfies DuoProperties

export function mapDuoEndpoint(endpoint: Record<string, unknown>) {
  return {
    epkey: requireDuoId(endpoint, 'epkey'),
    deviceName: toStringOrNull(endpoint.device_name),
    username: toStringOrNull(endpoint.username),
    email: toStringOrNull(endpoint.email),
    type: toStringOrNull(endpoint.type),
    model: toStringOrNull(endpoint.model),
    osFamily: toStringOrNull(endpoint.os_family),
    osVersion: toStringOrNull(endpoint.os_version),
    osSoftwareStatus: toStringOrNull(endpoint.os_software_status),
    trustedEndpoint: toStringOrNull(endpoint.trusted_endpoint),
    diskEncryptionStatus: toStringOrNull(endpoint.disk_encryption_status),
    firewallStatus: toStringOrNull(endpoint.firewall_status),
    passwordStatus: toStringOrNull(endpoint.password_status),
    duoDesktopVersion: toStringOrNull(endpoint.health_app_client_version),
    lastUpdated: toNumberOrNull(endpoint.last_updated),
    browsers: duoRecords(endpoint.browsers).map((browser) => ({
      family: toStringOrNull(browser.browser_family),
      version: toStringOrNull(browser.browser_version),
      lastUsed: toNumberOrNull(browser.last_used),
    })),
    securityAgents: duoRecords(endpoint.security_agents).map((agent) => ({
      name: toStringOrNull(agent.security_agent),
      version: toStringOrNull(agent.version),
    })),
  }
}

export const DUO_ENDPOINT_PROPERTIES = {
  epkey: { type: 'string', description: 'Endpoint key' },
  deviceName: { type: 'string', description: 'Hostname', nullable: true },
  username: { type: 'string', description: 'Duo username of its user', nullable: true },
  email: { type: 'string', description: 'Email of its user', nullable: true },
  type: { type: 'string', description: 'Device class', nullable: true },
  model: { type: 'string', description: 'Device model', nullable: true },
  osFamily: { type: 'string', description: 'Operating system', nullable: true },
  osVersion: { type: 'string', description: 'Operating system version', nullable: true },
  osSoftwareStatus: {
    type: 'string',
    description: 'up-to-date, out-of-date, end-of-life, and similar',
    nullable: true,
  },
  trustedEndpoint: {
    type: 'string',
    description: 'Whether Duo manages it: yes, no, or unknown',
    nullable: true,
  },
  diskEncryptionStatus: { type: 'string', description: 'On, Off, or Unknown', nullable: true },
  firewallStatus: { type: 'string', description: 'On, Off, or Unknown', nullable: true },
  passwordStatus: { type: 'string', description: 'Set, Unset, or Unknown', nullable: true },
  duoDesktopVersion: { type: 'string', description: 'Duo Desktop version', nullable: true },
  lastUpdated: {
    type: 'number',
    description: 'Last access to Duo (Unix seconds)',
    nullable: true,
  },
  browsers: {
    type: 'array',
    description: 'Browsers seen on it',
    items: {
      type: 'object',
      properties: {
        family: { type: 'string', description: 'Browser', nullable: true },
        version: { type: 'string', description: 'Version', nullable: true },
        lastUsed: { type: 'number', description: 'Last used (Unix seconds)', nullable: true },
      },
    },
  },
  securityAgents: {
    type: 'array',
    description: 'Security agents found on it (Duo Premier)',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Agent', nullable: true },
        version: { type: 'string', description: 'Version', nullable: true },
      },
    },
  },
} as const satisfies DuoProperties

export function mapDuoRegisteredDevice(device: Record<string, unknown>) {
  return {
    compkey: requireDuoId(device, 'compkey'),
    deviceName: toStringOrNull(device.device_name),
    deviceOs: toStringOrNull(device.device_os),
    identifier: toStringOrNull(device.identifier),
    users: duoRecords([device.user].flat()).map(mapDuoUserSummary),
  }
}

export const DUO_REGISTERED_DEVICE_PROPERTIES = {
  compkey: { type: 'string', description: 'Device key, used to block or unblock it' },
  deviceName: { type: 'string', description: 'Hostname', nullable: true },
  deviceOs: { type: 'string', description: 'Operating system', nullable: true },
  identifier: { type: 'string', description: 'Device identifier', nullable: true },
  users: {
    type: 'array',
    description: 'Its users',
    items: { type: 'object', properties: DUO_USER_SUMMARY_PROPERTIES },
  },
} as const satisfies DuoProperties

/**
 * An application's settings. Its secret key is left out even though Duo masks all but four
 * characters, and so is anything only legacy integrations use.
 */
export function mapDuoIntegration(integration: Record<string, unknown>) {
  const permissions = Object.fromEntries(
    Object.entries(integration)
      .filter(([key, value]) => key.startsWith('adminapi_') && typeof value === 'number')
      .map(([key, value]) => [key.slice('adminapi_'.length), value === 1])
  )
  return {
    integrationKey: requireDuoId(integration, 'integration_key'),
    name: toStringOrNull(integration.name),
    type: toStringOrNull(integration.type),
    notes: toStringOrNull(integration.notes),
    userAccess: toStringOrNull(integration.user_access),
    groupsAllowed: duoStrings(integration.groups_allowed),
    policyKey: toStringOrNull(integration.policy_key),
    sensitivityLevel: toStringOrNull(integration.sensitivity_level),
    complianceRequirements: duoStrings(integration.compliance_requirements),
    networksForApiAccess: toStringOrNull(integration.networks_for_api_access),
    selfServiceAllowed:
      integration.self_service_allowed === 1 || integration.self_service_allowed === true,
    permissions,
  }
}

export const DUO_INTEGRATION_PROPERTIES = {
  integrationKey: { type: 'string', description: 'Integration key' },
  name: { type: 'string', description: 'Name', nullable: true },
  type: { type: 'string', description: 'Application type, such as adminapi', nullable: true },
  notes: { type: 'string', description: 'Description', nullable: true },
  userAccess: {
    type: 'string',
    description: 'ALL_USERS, NO_USERS, or PERMITTED_GROUPS',
    nullable: true,
  },
  groupsAllowed: {
    type: 'array',
    description: 'Group IDs allowed in, when access is limited to groups',
    items: { type: 'string' },
  },
  policyKey: { type: 'string', description: 'Custom policy attached to it', nullable: true },
  sensitivityLevel: {
    type: 'string',
    description: 'Critical, High, Medium, or Low',
    nullable: true,
  },
  complianceRequirements: {
    type: 'array',
    description: 'Frameworks such as SOX or HIPAA',
    items: { type: 'string' },
  },
  networksForApiAccess: {
    type: 'string',
    description: 'Networks allowed to call it, for Admin API applications',
    nullable: true,
  },
  selfServiceAllowed: {
    type: 'boolean',
    description: 'Whether people can manage their own devices from its prompt',
  },
  permissions: {
    type: 'json',
    description:
      'Admin API permissions by name (read_log, read_resource, write_resource, integrations, …), true when granted',
  },
} as const satisfies DuoProperties

export function mapDuoPolicy(policy: Record<string, unknown>) {
  return {
    policyKey: requireDuoId(policy, 'policy_key'),
    name: toStringOrNull(policy.policy_name),
    isGlobal: toBooleanOrNull(policy.is_global_policy),
    appliesTo: toArray(policy.policy_applies_to),
    sections: toRecord(policy.sections),
    createdAt: toNumberOrNull(policy.created_at),
    updatedAt: toNumberOrNull(policy.updated_at),
  }
}

export const DUO_POLICY_PROPERTIES = {
  policyKey: { type: 'string', description: 'Policy key, or global' },
  name: { type: 'string', description: 'Name', nullable: true },
  isGlobal: { type: 'boolean', description: 'Whether it is the global policy', nullable: true },
  appliesTo: {
    type: 'json',
    description: 'Applications, and groups within them, it applies to',
  },
  sections: {
    type: 'json',
    description:
      'Settings by section (authentication_methods, new_user, remembered_devices, …). Which sections exist depends on the Duo edition',
  },
  createdAt: { type: 'number', description: 'Created (Unix seconds)', nullable: true },
  updatedAt: { type: 'number', description: 'Last changed (Unix seconds)', nullable: true },
} as const satisfies DuoProperties

/** An administrator, without the activation link Duo returns for a pending one. */
export function mapDuoAdmin(admin: Record<string, unknown>) {
  return {
    adminId: requireDuoId(admin, 'admin_id'),
    name: toStringOrNull(admin.name),
    email: toStringOrNull(admin.email),
    phone: toStringOrNull(admin.phone),
    role: toStringOrNull(admin.role),
    status: toStringOrNull(admin.status),
    created: toNumberOrNull(admin.created),
    lastLogin: toNumberOrNull(admin.last_login),
    lastDirectorySync: toNumberOrNull(admin.last_directory_sync),
    passwordChangeRequired: toBooleanOrNull(admin.password_change_required),
    restrictedByAdminUnits: toBooleanOrNull(admin.restricted_by_admin_units),
    adminUnits: duoStrings(admin.admin_units),
  }
}

export const DUO_ADMIN_PROPERTIES = {
  adminId: { type: 'string', description: 'Administrator ID' },
  name: { type: 'string', description: 'Name', nullable: true },
  email: { type: 'string', description: 'Email', nullable: true },
  phone: { type: 'string', description: 'Phone number', nullable: true },
  role: {
    type: 'string',
    description: 'Owner, Administrator, User Manager, Help Desk, and so on',
    nullable: true,
  },
  status: {
    type: 'string',
    description: 'Active, Disabled, Expired, Pending Activation, and so on',
    nullable: true,
  },
  created: { type: 'number', description: 'Created (Unix seconds)', nullable: true },
  lastLogin: { type: 'number', description: 'Last sign-in (Unix seconds)', nullable: true },
  lastDirectorySync: {
    type: 'number',
    description: 'Last directory sync (Unix seconds)',
    nullable: true,
  },
  passwordChangeRequired: {
    type: 'boolean',
    description: 'Whether they must change their password',
    nullable: true,
  },
  restrictedByAdminUnits: {
    type: 'boolean',
    description: 'Whether administrative units limit what they manage',
    nullable: true,
  },
  adminUnits: {
    type: 'array',
    description: 'Administrative unit IDs',
    items: { type: 'string' },
  },
} as const satisfies DuoProperties

export function mapDuoAuthLog(log: Record<string, unknown>) {
  const application = toRecord(log.application)
  const user = toRecord(log.user)
  const accessDevice = toRecord(log.access_device)
  const authDevice = toRecord(log.auth_device)
  return {
    txid: toStringOrNull(log.txid),
    timestamp: toNumberOrNull(log.timestamp),
    isoTimestamp: toStringOrNull(log.isotimestamp),
    eventType: toStringOrNull(log.event_type),
    result: toStringOrNull(log.result),
    reason: toStringOrNull(log.reason),
    factor: toStringOrNull(log.factor),
    userId: toStringOrNull(user.key),
    username: toStringOrNull(user.name),
    email: toStringOrNull(log.email),
    alias: toStringOrNull(log.alias),
    groups: duoStrings(user.groups),
    applicationKey: toStringOrNull(application.key),
    applicationName: toStringOrNull(application.name),
    accessDevice,
    authDevice,
    trustedEndpointStatus: toStringOrNull(log.trusted_endpoint_status),
  }
}

export const DUO_AUTH_LOG_PROPERTIES = {
  txid: { type: 'string', description: 'Transaction ID', nullable: true },
  timestamp: { type: 'number', description: 'When (Unix seconds)', nullable: true },
  isoTimestamp: { type: 'string', description: 'When (ISO 8601)', nullable: true },
  eventType: { type: 'string', description: 'authentication or enrollment', nullable: true },
  result: {
    type: 'string',
    description: 'success, denied, failure, error, or fraud',
    nullable: true,
  },
  reason: { type: 'string', description: 'Why it had that result', nullable: true },
  factor: { type: 'string', description: 'Method used, such as duo_push', nullable: true },
  userId: { type: 'string', description: 'User ID', nullable: true },
  username: { type: 'string', description: 'Username', nullable: true },
  email: { type: 'string', description: 'Email', nullable: true },
  alias: { type: 'string', description: 'Alias used to sign in', nullable: true },
  groups: { type: 'array', description: "The user's groups", items: { type: 'string' } },
  applicationKey: { type: 'string', description: 'Application key', nullable: true },
  applicationName: { type: 'string', description: 'Application name', nullable: true },
  accessDevice: {
    type: 'json',
    description:
      'Device used to sign in (browser, os, ip, location, hostname, epkey, and health details)',
  },
  authDevice: {
    type: 'json',
    description: 'Device used to approve (name, type, ip, location, key)',
  },
  trustedEndpointStatus: {
    type: 'string',
    description: 'Whether the device passed a trust check',
    nullable: true,
  },
} as const satisfies DuoProperties

function namedEntity(value: unknown) {
  const entity = toRecord(value)
  return {
    key: toStringOrNull(entity.key),
    name: toStringOrNull(entity.name),
    type: toStringOrNull(entity.type),
    details: redactApiKeys(entity.details ?? null),
  }
}

const NAMED_ENTITY_PROPERTIES = {
  key: { type: 'string', description: 'ID', nullable: true },
  name: { type: 'string', description: 'Name', nullable: true },
  type: { type: 'string', description: 'Kind, such as user or admin', nullable: true },
  details: { type: 'json', description: 'Properties Duo recorded for it', nullable: true },
} as const satisfies DuoProperties

export function mapDuoActivity(activity: Record<string, unknown>) {
  const action = toRecord(activity.action)
  return {
    activityId: toStringOrNull(activity.activity_id),
    ts: toStringOrNull(activity.ts),
    action: toStringOrNull(action.name),
    actionDetails: redactApiKeys(action.details ?? null),
    actor: namedEntity(activity.actor),
    target: isRecordLike(activity.target) ? namedEntity(activity.target) : null,
    application: isRecordLike(activity.application) ? namedEntity(activity.application) : null,
    outcome: toStringOrNull(toRecord(activity.outcome).result),
    accessDevice: toRecord(activity.access_device),
  }
}

export const DUO_ACTIVITY_PROPERTIES = {
  activityId: { type: 'string', description: 'Event ID', nullable: true },
  ts: { type: 'string', description: 'When (ISO 8601)', nullable: true },
  action: { type: 'string', description: 'What happened, such as bypass_create', nullable: true },
  actionDetails: { type: 'json', description: 'More about the action', nullable: true },
  actor: { type: 'object', description: 'Who did it', properties: NAMED_ENTITY_PROPERTIES },
  target: {
    type: 'object',
    description: 'What it was done to, when anything',
    nullable: true,
    properties: NAMED_ENTITY_PROPERTIES,
  },
  application: {
    type: 'object',
    description: 'Application used, when any',
    nullable: true,
    properties: NAMED_ENTITY_PROPERTIES,
  },
  outcome: { type: 'string', description: 'SUCCESS or FAILURE, for sign-ins', nullable: true },
  accessDevice: {
    type: 'json',
    description: 'Device used (browser, os, ip, location, epkey)',
  },
} as const satisfies DuoProperties

export function mapDuoTelephonyLog(log: Record<string, unknown>) {
  const user = toRecord(log.user)
  return {
    telephonyId: toStringOrNull(log.telephony_id),
    ts: toStringOrNull(log.ts),
    type: toStringOrNull(log.type),
    context: toStringOrNull(log.context),
    phone: toStringOrNull(log.phone),
    credits: toNumberOrNull(log.credits),
    countryName: toStringOrNull(log.country_name),
    regionCode: toStringOrNull(log.region_code),
    txid: toStringOrNull(log.txid),
    userId: toStringOrNull(user.key),
    username: toStringOrNull(user.name),
  }
}

export const DUO_TELEPHONY_LOG_PROPERTIES = {
  telephonyId: { type: 'string', description: 'Event ID', nullable: true },
  ts: { type: 'string', description: 'When (ISO 8601)', nullable: true },
  type: { type: 'string', description: 'sms or phone', nullable: true },
  context: { type: 'string', description: 'What it was for', nullable: true },
  phone: { type: 'string', description: 'Phone number', nullable: true },
  credits: { type: 'number', description: 'Telephony credits used', nullable: true },
  countryName: { type: 'string', description: 'Country', nullable: true },
  regionCode: { type: 'string', description: 'ISO country code', nullable: true },
  txid: { type: 'string', description: 'Related sign-in', nullable: true },
  userId: { type: 'string', description: 'User ID, when a user was involved', nullable: true },
  username: { type: 'string', description: 'Username, when a user was involved', nullable: true },
} as const satisfies DuoProperties

export function mapDuoIdentityVerification(verification: Record<string, unknown>) {
  const status = toStringOrNull(verification.status)
  return {
    inquiryId: requireDuoId(verification, 'inquiry_id'),
    verified: status === 'verified',
    status,
    flowType: toStringOrNull(verification.flow_type),
    expiresAt: toStringOrNull(verification.expires_at),
    updatedAt: toStringOrNull(verification.updated_at),
  }
}

export const DUO_IDENTITY_VERIFICATION_PROPERTIES = {
  inquiryId: { type: 'string', description: 'Verification (Persona inquiry) ID' },
  verified: {
    type: 'boolean',
    description: "True only when Duo reports the person's identity confirmed",
  },
  status: {
    type: 'string',
    description: 'created, started, expired, verified, failed, or unknown',
    nullable: true,
  },
  flowType: { type: 'string', description: 'web or mobile', nullable: true },
  expiresAt: { type: 'string', description: 'When it expires', nullable: true },
  updatedAt: { type: 'string', description: 'Last update', nullable: true },
} as const satisfies DuoProperties
