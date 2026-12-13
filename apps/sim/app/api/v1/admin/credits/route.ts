import { issueAdminCredits } from '@/lib/admin/credits/application'
import { adminV1IssueCreditsContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1IssueCreditsContract,
  operation: issueAdminCredits.operation,
  useCase: issueAdminCredits,
  errorPolicy: adminErrorPolicy('Failed to issue credits'),
  mapInput: ({ body }) => body,
})
