import {
  PERMISSION_GROUP_FIELDS,
  type PermissionGroupCapabilityScope,
  type PermissionGroupConfig,
  type PermissionGroupConfigKey,
} from '@/lib/permission-groups/fields'

export type BooleanPermissionGroupConfigKey = {
  [Key in keyof PermissionGroupConfig]: PermissionGroupConfig[Key] extends boolean ? Key : never
}[keyof PermissionGroupConfig]

export interface PermissionGroupPlatformFeature {
  id: string
  label: string
  category: string
  configKey: BooleanPermissionGroupConfigKey
  hint: string
  /** See {@link PermissionGroupCapabilityScope}. */
  scope: PermissionGroupCapabilityScope
}

/**
 * The note a group editor shows beside an organization-scoped row.
 *
 * One sentence, in one place, so the editor and any other surface that has to
 * explain the row say the same thing.
 */
export const ORGANIZATION_SCOPED_FEATURE_NOTE =
  "Read from the organization's default group, so it applies organization-wide no matter which group sets it."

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
