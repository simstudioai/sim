import {
  PERMISSION_GROUP_FIELDS,
  type PermissionGroupConfig,
  type PermissionGroupConfigKey,
  type PermissionGroupFields,
  type PlatformFeatureMeta,
} from '@/lib/permission-groups/fields'

/** The boolean keys that withhold access; a grant is boolean too, but means the opposite. */
export type BooleanPermissionGroupConfigKey = {
  [
    Key in PermissionGroupConfigKey
  ]: PermissionGroupFields[Key]['kind'] extends 'boolean-restriction' ? Key : never
}[PermissionGroupConfigKey]

export interface PermissionGroupPlatformFeature extends PlatformFeatureMeta {
  configKey: BooleanPermissionGroupConfigKey
}

/**
 * The config that decides which pages open. A group that withholds API keys still leaves a person
 * the page when they have keys of their own to manage.
 */
export function pageAccessConfig<
  Config extends Partial<Pick<PermissionGroupConfig, 'hideApiKeysTab'>> | null | undefined,
>(config: Config, managesPersonalApiKeys: boolean): Config {
  return config?.hideApiKeysTab && managesPersonalApiKeys
    ? { ...config, hideApiKeysTab: false }
    : config
}

/**
 * Whether a group editor can decide this key at all.
 *
 * An `organization`-scoped key is read from the organization's default group, so
 * on any other group a value set there would never be read. The editor leaves
 * those rows out of every other group, and so out of every bulk action, from
 * this one predicate.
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
  'Privacy',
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
