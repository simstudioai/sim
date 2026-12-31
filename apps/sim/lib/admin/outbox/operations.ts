import { defineAdminOperation } from '@/lib/admin/operation'

export const adminOutboxOperations = {
  // `write`: returns raw outbox payloads
  // permission-group-exempt: platform administration has no human or workspace membership
  list: defineAdminOperation({
    id: 'admin.outbox.list',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  requeue: defineAdminOperation({
    id: 'admin.outbox.requeue',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  resolve: defineAdminOperation({
    id: 'admin.outbox.resolve',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
} as const
