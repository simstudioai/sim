import {
  PERMISSION_GROUP_FIELDS,
  type PermissionGroupConfig,
  type PermissionGroupConfigKey,
  type PlatformFeatureMeta,
} from '@/lib/permission-groups/fields'

export type BooleanPermissionGroupConfigKey = {
  [Key in keyof PermissionGroupConfig]: PermissionGroupConfig[Key] extends boolean ? Key : never
}[keyof PermissionGroupConfig]

export interface PermissionGroupPlatformFeature extends PlatformFeatureMeta {
  configKey: BooleanPermissionGroupConfigKey
}

/**
 * The sentence a group editor adds to a row's hint when the group in front of
 * the admin does not decide the whole key: an `organization` key is read only
 * from the default group, and a `workspace-or-organization` key is read from it
 * for every act that names no workspace (signing in to an app, approving a CLI
 * login, minting a personal key).
 *
 * The default group decides both paths, so its rows carry no note.
 */
export function featureScopeNote(
  feature: PermissionGroupPlatformFeature,
  groupIsDefault: boolean
): string | null {
  if (groupIsDefault) return null
  if (feature.scope === 'organization') return "Set in the organization's default group."
  if (feature.scope === 'workspace-or-organization') {
    return "Actions outside a workspace, like signing in, follow the organization's default group."
  }
  return null
}

/**
 * Whether a group editor can decide this key at all.
 *
 * An `organization`-scoped key is read from the organization's default group, so
 * on any other group the checkbox writes a value nothing will ever read. The
 * editor renders those rows inert and every bulk action skips them, both from
 * this one predicate — a second copy is how the row and the "Select All" it sits
 * under would come to disagree.
 */
export function isFeatureInertForGroup(
  feature: PermissionGroupPlatformFeature,
  groupIsDefault: boolean
): boolean {
  return feature.scope === 'organization' && !groupIsDefault
}

/**
 * Render order for the platform-feature category sections; unlisted ones follow.
 *
 * Named after what a group withholds rather than after the surface the key once
 * hid, for the reason `PlatformFeatureMeta.hint` in `fields.ts` gives at length.
 */
export const PLATFORM_CATEGORY_ORDER: readonly string[] = [
  'Modules',
  'Knowledge Base',
  'Tables',
  'Files',
  'Deployment',
  'Tools',
  'Logs',
  'Collaboration',
  'Credentials & Access',
] as const

const FIELD_ENTRIES = Object.entries(PERMISSION_GROUP_FIELDS) as Array<
  [PermissionGroupConfigKey, (typeof PERMISSION_GROUP_FIELDS)[PermissionGroupConfigKey]]
>

/**
 * The boolean toggles the Access Control editor renders, in registry order.
 *
 * Derived rather than listed, so a boolean key cannot reach the config without
 * reaching the editor — an unrendered key is one an admin can neither set nor
 * see, which is how a restriction ends up applying with nothing to explain it.
 */
export const PLATFORM_FEATURES: readonly PermissionGroupPlatformFeature[] = FIELD_ENTRIES.flatMap(
  ([key, field]) =>
    field.kind === 'boolean-restriction'
      ? [{ ...field.feature, configKey: key as BooleanPermissionGroupConfigKey }]
      : []
)
