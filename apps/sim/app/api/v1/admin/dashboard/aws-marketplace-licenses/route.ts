import {
  linkAwsMarketplaceLicenseUseCase,
  listAwsMarketplaceLicensesUseCase,
  requireAwsMarketplace,
} from '@/lib/admin/dashboard-enterprise'
import {
  adminDashboardLinkAwsMarketplaceLicenseContract,
  adminDashboardListAwsMarketplaceLicensesContract,
} from '@/lib/api/contracts/v1/admin/dashboard'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardListAwsMarketplaceLicensesContract,
  operation: listAwsMarketplaceLicensesUseCase.operation,
  useCase: listAwsMarketplaceLicensesUseCase,
  beforeParse: requireAwsMarketplace,
  errorPolicy: adminErrorPolicy('Failed to list licenses', { exposeUnclassified: true }),
  mapInput: ({ query }) => ({ limit: query.limit, offset: query.offset }),
})

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardLinkAwsMarketplaceLicenseContract,
  operation: linkAwsMarketplaceLicenseUseCase.operation,
  useCase: linkAwsMarketplaceLicenseUseCase,
  beforeParse: requireAwsMarketplace,
  errorPolicy: adminErrorPolicy('Failed to link the license', { exposeUnclassified: true }),
  mapInput: ({ body }) => body,
})
