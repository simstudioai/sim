import { defineAdminOperation } from '@/lib/admin/operation'

export const adminFolderOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  export: defineAdminOperation({
    id: 'admin.folders.export',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
} as const
