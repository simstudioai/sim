import { adminConvertSponsorshipContract } from '@/lib/api/contracts/v1/admin/sponsorship-lifecycle'
import { parseRequest } from '@/lib/api/server'
import { convertSponsorship } from '@/lib/billing/sponsorships/lifecycle'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { getAdminAuditActor } from '@/app/api/v1/admin/dashboard/actor'
import { sponsorshipLifecycleErrorResponse } from '@/app/api/v1/admin/dashboard/sponsored-organizations/[organizationId]/lifecycle-response'
import { withAdminAuthParams } from '@/app/api/v1/admin/middleware'
import {
  adminInvalidJsonResponse,
  adminValidationErrorResponse,
  singleResponse,
} from '@/app/api/v1/admin/responses'

export const POST = withRouteHandler(
  withAdminAuthParams<{ organizationId: string }>(async (request, context) => {
    const parsed = await parseRequest(adminConvertSponsorshipContract, request, context, {
      validationErrorResponse: adminValidationErrorResponse,
      invalidJsonResponse: adminInvalidJsonResponse,
    })
    if (!parsed.success) return parsed.response
    try {
      return singleResponse(
        await convertSponsorship({
          organizationId: parsed.data.params.organizationId,
          enterprise: parsed.data.body.enterprise,
          actor: await getAdminAuditActor(request),
        })
      )
    } catch (error) {
      return sponsorshipLifecycleErrorResponse(error, 'convert')
    }
  })
)
