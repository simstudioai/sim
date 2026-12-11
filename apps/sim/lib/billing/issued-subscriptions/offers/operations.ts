import { defineAdminOperation } from '@/lib/admin/operation'
import { defineOperation } from '@/lib/core/application'

/**
 * The offer's recipient claims it as themselves: no workspace or organization exists yet to
 * scope the operation, so its whole policy is a signed-in session.
 */
export const subscriptionOfferOperations = {
  // permission-group-exempt: the recipient has no organization until the claim creates it
  view: defineOperation({
    id: 'subscription_offers.view',
    principalKinds: ['session'],
    capability: 'none',
  }),
  // permission-group-exempt: the recipient has no organization until the claim creates it
  accept: defineOperation({
    id: 'subscription_offers.accept',
    principalKinds: ['session'],
    capability: 'none',
  }),
  // permission-group-exempt: lists only offers addressed to the caller's own verified email
  listPending: defineOperation({
    id: 'subscription_offers.list_pending',
    principalKinds: ['session'],
    capability: 'none',
  }),
} as const

export const adminSubscriptionOfferOperations = {
  // permission-group-exempt: platform administration has no human or workspace membership
  issue: defineAdminOperation({
    id: 'admin.subscription_offers.issue',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  review: defineAdminOperation({
    id: 'admin.subscription_offers.review',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  list: defineAdminOperation({
    id: 'admin.subscription_offers.list',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'read',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  revoke: defineAdminOperation({
    id: 'admin.subscription_offers.revoke',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
  // permission-group-exempt: platform administration has no human or workspace membership
  resend: defineAdminOperation({
    id: 'admin.subscription_offers.resend',
    capability: 'none',
    authority: 'admin',
    principalKinds: ['admin'],
    access: 'write',
  }),
} as const
