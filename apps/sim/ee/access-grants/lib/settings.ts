import { LIST_FIELD_LABELS } from '@/lib/access-requests/targets'
import type { BooleanPermissionGroupConfigKey } from '@/lib/permission-groups/features'
import {
  PERMISSION_GROUP_FIELDS,
  type PermissionGroupConfigKey,
} from '@/lib/permission-groups/fields'

/**
 * Names for the settings that are not a platform feature's on/off switch: the list settings
 * approval changes, named as request review names them, and the rest.
 */
const LIST_SETTING_LABELS: Record<
  Exclude<PermissionGroupConfigKey, BooleanPermissionGroupConfigKey>,
  string
> = {
  ...LIST_FIELD_LABELS,
  deniedPartialAccessProjectIssues: 'Hidden project issues',
  defaultAgentModel: 'Default agent model',
  deniedAccessRequests: 'Withheld from requests',
  allowedOAuthApps: 'Allowed OAuth apps',
  invitationApproval: 'Invite approval',
  allowSearchApi: 'Search API',
  allowedSearchSources: 'Allowed Sim Search sources',
}

type SettingValue = boolean | string[] | string | null

function isConfigKey(key: string): key is PermissionGroupConfigKey {
  return Object.hasOwn(PERMISSION_GROUP_FIELDS, key)
}

/** A setting's name and its value in words, as the access views list them. */
export function describeSetting(
  key: string,
  value: SettingValue
): { label: string; value: string } {
  if (!isConfigKey(key)) return { label: key, value: String(value) }
  const field = PERMISSION_GROUP_FIELDS[key]
  if (field.kind === 'boolean-restriction')
    return { label: field.feature.label, value: value === true ? 'Off' : 'On' }
  const label = LIST_SETTING_LABELS[key as keyof typeof LIST_SETTING_LABELS]
  if (key === 'allowSearchApi') return { label, value: value === true ? 'On' : 'Off' }
  if (key === 'invitationApproval')
    return { label, value: value === 'required' ? 'Required' : 'Not required' }
  if (key === 'defaultAgentModel')
    return { label, value: typeof value === 'string' ? value : 'Platform default' }
  if (!Array.isArray(value)) return { label, value: field.kind === 'allowlist' ? 'All' : 'None' }
  if (value.length === 0) return { label, value: 'None' }
  return {
    label,
    value: field.kind === 'allowlist' ? `${value.length} allowed` : `${value.length} blocked`,
  }
}
