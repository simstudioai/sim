import { accessRequestOperations } from '@/lib/access-requests/application/operations'
import { previewAccessRequest } from '@/lib/access-requests/application/review'
import { v2PreviewOrganizationAccessRequestContract } from '@/lib/api/contracts/v2/access-requests'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2AccessRequestErrorPolicy } from '@/lib/api/server/routes/access-requests'

export const GET = defineV2JsonRoute({
  contract: v2PreviewOrganizationAccessRequestContract,
  auth: v2ApiKeyAuth,
  operation: accessRequestOperations.preview,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2AccessRequestErrorPolicy,
  mapInput: ({ params, query }) => ({ ...params, ...query }),
  useCase: previewAccessRequest,
  present: (preview) => ({ data: preview }),
})
