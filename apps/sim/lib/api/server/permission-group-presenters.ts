import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'

/** Serializes domain timestamps without changing the resource projection. */
export function presentPermissionGroup<
  T extends { createdAt: Date; updatedAt: Date; config: PermissionGroupConfig },
>(group: T) {
  return {
    ...group,
    createdAt: group.createdAt.toISOString(),
    updatedAt: group.updatedAt.toISOString(),
  }
}
