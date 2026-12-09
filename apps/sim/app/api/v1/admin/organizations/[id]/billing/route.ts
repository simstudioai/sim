/**
 * GET /api/v1/admin/organizations/[id]/billing
 *
 * Get organization billing summary including usage, seats, and member data.
 *
 * Response: AdminSingleResponse<AdminOrganizationBillingSummary>
 *
 * PATCH /api/v1/admin/organizations/[id]/billing
 *
 * Update organization billing settings.
 *
 * Body:
 *   - orgUsageLimit?: number - New usage limit (null to clear)
 *
 * Response: AdminSingleResponse<{ success: true, orgUsageLimit: string | null }>
 */

import { db, dbReplica } from '@sim/db'
import { member, organization } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { count, eq } from 'drizzle-orm'
import {
  adminV1GetOrganizationBillingContract,
  adminV1UpdateOrganizationBillingContract,
} from '@/lib/api/contracts/v1/admin'
import { parseRequest } from '@/lib/api/server'
import { getOrganizationBillingPolicy } from '@/lib/billing/core/billing-policy'
import { getOrganizationBillingData } from '@/lib/billing/core/organization'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { SPONSORED_TEAM_LIMIT_EDIT_REFUSAL } from '@/lib/billing/sponsorships/records'
import { isBillingEnabled } from '@/lib/core/config/env-flags'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { withAdminAuthParams } from '@/app/api/v1/admin/middleware'
import {
  adminBadRequestResponse,
  adminInternalErrorResponse,
  adminInvalidJsonResponse,
  adminNotFoundResponse,
  adminValidationErrorResponse,
  singleResponse,
} from '@/app/api/v1/admin/responses'
import type { AdminOrganizationBillingSummary } from '@/app/api/v1/admin/types'

const logger = createLogger('AdminOrganizationBillingAPI')

interface RouteParams {
  id: string
}

export const GET = withRouteHandler(
  withAdminAuthParams<RouteParams>(async (request, context) => {
    const parsed = await parseRequest(adminV1GetOrganizationBillingContract, request, context, {
      validationErrorResponse: adminValidationErrorResponse,
    })
    if (!parsed.success) return parsed.response

    const { id: organizationId } = parsed.data.params

    try {
      if (!isBillingEnabled) {
        const [[orgData], [memberCount]] = await Promise.all([
          db
            .select({ id: organization.id, name: organization.name })
            .from(organization)
            .where(eq(organization.id, organizationId))
            .limit(1),
          db
            .select({ count: count() })
            .from(member)
            .where(eq(member.organizationId, organizationId)),
        ])

        if (!orgData) {
          return adminNotFoundResponse('Organization')
        }

        const data: AdminOrganizationBillingSummary = {
          organizationId: orgData.id,
          organizationName: orgData.name,
          subscriptionPlan: 'none',
          subscriptionStatus: 'none',
          totalSeats: Number.MAX_SAFE_INTEGER,
          usedSeats: memberCount?.count || 0,
          availableSeats: Number.MAX_SAFE_INTEGER,
          totalCurrentUsage: 0,
          totalUsageLimit: Number.MAX_SAFE_INTEGER,
          minimumBillingAmount: 0,
          averageUsagePerMember: 0,
          usagePercentage: 0,
          billingPeriodStart: null,
          billingPeriodEnd: null,
          membersOverLimit: 0,
          membersNearLimit: 0,
        }

        logger.info(
          `Admin API: Retrieved billing summary for organization ${organizationId} (billing disabled)`
        )

        return singleResponse(data)
      }

      const billingData = await getOrganizationBillingData(organizationId, dbReplica)

      if (!billingData) {
        return adminNotFoundResponse('Organization or subscription')
      }

      const usagePercentage =
        billingData.totalUsageLimit > 0
          ? Math.round((billingData.totalCurrentUsage / billingData.totalUsageLimit) * 10000) / 100
          : 0

      const data: AdminOrganizationBillingSummary = {
        organizationId: billingData.organizationId,
        organizationName: billingData.organizationName,
        subscriptionPlan: billingData.subscriptionPlan,
        subscriptionStatus: billingData.subscriptionStatus,
        totalSeats: billingData.totalSeats,
        usedSeats: billingData.usedSeats,
        availableSeats: billingData.totalSeats - billingData.usedSeats,
        totalCurrentUsage: billingData.totalCurrentUsage,
        totalUsageLimit: billingData.totalUsageLimit,
        minimumBillingAmount: billingData.minimumBillingAmount,
        averageUsagePerMember: billingData.averageUsagePerMember,
        usagePercentage,
        billingPeriodStart: billingData.billingPeriodStart?.toISOString() ?? null,
        billingPeriodEnd: billingData.billingPeriodEnd?.toISOString() ?? null,
        membersOverLimit: billingData.membersOverLimit,
        membersNearLimit: billingData.membersNearLimit,
      }

      logger.info(`Admin API: Retrieved billing summary for organization ${organizationId}`)

      return singleResponse(data)
    } catch (error) {
      logger.error('Admin API: Failed to get organization billing', { error, organizationId })
      return adminInternalErrorResponse('Failed to get organization billing')
    }
  })
)

export const PATCH = withRouteHandler(
  withAdminAuthParams<RouteParams>(async (request, context) => {
    const routeParams = await context.params
    const { id: organizationId } = routeParams

    try {
      const parsed = await parseRequest(
        adminV1UpdateOrganizationBillingContract,
        request,
        { params: routeParams },
        {
          validationErrorResponse: adminValidationErrorResponse,
          invalidJsonResponse: adminInvalidJsonResponse,
        }
      )
      if (!parsed.success) return parsed.response

      const [orgData] = await db
        .select()
        .from(organization)
        .where(eq(organization.id, organizationId))
        .limit(1)

      if (!orgData) {
        return adminNotFoundResponse('Organization')
      }

      const { orgUsageLimit } = parsed.data.body

      if (orgUsageLimit !== undefined) {
        let newLimit: string | null = null

        if (orgUsageLimit === null) {
          newLimit = null
        } else {
          newLimit = orgUsageLimit.toFixed(2)
        }

        const updated = await db.transaction(async (tx) => {
          // A sponsored Team's limit follows its allowance and credit; a direct write would let
          // it spend past what the credit funds.
          await acquireOrganizationMutationLock(tx, organizationId)
          const { policy } = await getOrganizationBillingPolicy(tx, organizationId)
          if (policy.sponsorship === 'team') return false
          await tx
            .update(organization)
            .set({
              orgUsageLimit: newLimit,
              updatedAt: new Date(),
            })
            .where(eq(organization.id, organizationId))
          return true
        })
        if (!updated) {
          return adminBadRequestResponse(
            `${SPONSORED_TEAM_LIMIT_EDIT_REFUSAL} with POST /api/v1/admin/dashboard/organizations/${organizationId}/credits`
          )
        }

        logger.info(`Admin API: Updated usage limit for organization ${organizationId}`, {
          newLimit,
        })

        return singleResponse({
          success: true,
          orgUsageLimit: newLimit,
        })
      }

      return adminBadRequestResponse('No valid fields to update')
    } catch (error) {
      logger.error('Admin API: Failed to update organization billing', { error, organizationId })
      return adminInternalErrorResponse('Failed to update organization billing')
    }
  })
)
