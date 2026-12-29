import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'

/**
 * A config as the read contracts present it. `disableLogExport` governed the removed logs export;
 * it stays on reads, always `false`, for one release, because clients built against the earlier
 * schema require it.
 */
export function presentPermissionGroupConfig<C extends PermissionGroupConfig>(config: C) {
  return { ...config, disableLogExport: false as const }
}

/** Serializes domain timestamps and the config without changing the resource projection. */
export function presentPermissionGroup<
  T extends { createdAt: Date; updatedAt: Date; config: PermissionGroupConfig },
>(group: T) {
  return {
    ...group,
    config: presentPermissionGroupConfig(group.config),
    createdAt: group.createdAt.toISOString(),
    updatedAt: group.updatedAt.toISOString(),
  }
}

/** A caller's effective permission config, with its config presented for the read contracts. */
export function presentUserPermissionConfig<T extends { config: PermissionGroupConfig | null }>(
  result: T
) {
  return { ...result, config: result.config && presentPermissionGroupConfig(result.config) }
}
