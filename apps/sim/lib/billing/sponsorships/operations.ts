import { defineAdminOperation } from '@/lib/admin/operation'

/** The application operations an admin uses to issue and change a sponsorship. */
export const sponsorshipOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  issue: defineAdminOperation({
    id: 'admin.sponsorships.issue',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  extend: defineAdminOperation({
    id: 'admin.sponsorships.extend',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  end: defineAdminOperation({
    id: 'admin.sponsorships.end',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  convert: defineAdminOperation({
    id: 'admin.sponsorships.convert',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
} as const
