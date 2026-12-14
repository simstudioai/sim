import { toDashboardProvisioning } from '@/lib/admin/dashboard'
import { adminDashboardOperations } from '@/lib/admin/dashboard-operations'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import {
  linkAwsMarketplaceLicenseAsAdmin,
  listUnlinkedAwsMarketplaceLicenses,
} from '@/lib/billing/aws-marketplace/application/admin'
import { isAwsMarketplaceEnabled } from '@/lib/billing/aws-marketplace/config'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import {
  getEnterpriseIssuancePreflight,
  type IssueEnterpriseProvisioningInput,
  issueEnterpriseProvisioning,
  retryEnterpriseFollowUpJob,
  retryEnterpriseInvitation,
  retryEnterpriseProvisioning,
  retryEnterpriseWorkspaceMove,
  reviewEnterpriseProvisioning,
} from '@/lib/billing/enterprise-provisioning'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import { asOrchestrationError, OrchestrationError } from '@/lib/core/orchestration/types'

/** An Enterprise issue as the dashboard requests it: the usage limit in dollars. */
type EnterpriseIssueRequest = Omit<
  IssueEnterpriseProvisioningInput,
  'requestedByEmail' | 'requestedByUserId' | 'requestedByName' | 'usageLimitCredits'
> & { usageLimitDollars?: number }

function toIssueInput({ usageLimitDollars, ...request }: EnterpriseIssueRequest) {
  return {
    ...request,
    usageLimitCredits:
      usageLimitDollars === undefined ? undefined : dollarsToCredits(usageLimitDollars),
  }
}

/** An issued-subscription refusal is the operator's to fix: a 400 with its own message. */
async function refusingIssuedSubscriptionErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof IssuedSubscriptionError) {
      throw new OrchestrationError('validation', error.message, { cause: error })
    }
    throw error
  }
}

export const getEnterprisePreflightUseCase = defineAdminUseCase(
  adminDashboardOperations.getEnterprisePreflight,
  async ({ input }: AdminUseCaseArgs<Parameters<typeof getEnterpriseIssuancePreflight>[0]>) => ({
    data: await getEnterpriseIssuancePreflight(input),
  })
)

export const reviewEnterpriseUseCase = defineAdminUseCase(
  adminDashboardOperations.reviewEnterprise,
  async ({ input }: AdminUseCaseArgs<EnterpriseIssueRequest>) => ({
    data: await refusingIssuedSubscriptionErrors(() =>
      reviewEnterpriseProvisioning(toIssueInput(input))
    ),
  })
)

export const issueEnterpriseUseCase = defineAdminUseCase(
  adminDashboardOperations.issueEnterprise,
  async ({ input, actor: resolveActor }: AdminUseCaseArgs<EnterpriseIssueRequest>) => {
    const actor = await resolveActor()
    const view = await refusingIssuedSubscriptionErrors(() =>
      issueEnterpriseProvisioning({
        ...toIssueInput(input),
        requestedByEmail: actor.email ?? 'admin-api',
        requestedByUserId: actor.id,
        requestedByName: actor.name,
      })
    )
    return { data: toDashboardProvisioning(view) }
  }
)

export const retryEnterpriseUseCase = defineAdminUseCase(
  adminDashboardOperations.retryEnterprise,
  async ({ input, actor: resolveActor }: AdminUseCaseArgs<{ provisioningId: string }>) => {
    const actor = await resolveActor()
    const view = await refusingIssuedSubscriptionErrors(() =>
      retryEnterpriseProvisioning(input.provisioningId, actor)
    )
    return { data: toDashboardProvisioning(view) }
  }
)

interface ProvisioningStepInput {
  provisioningId: string
  stepId: string
}

export const retryEnterpriseWorkspaceMoveUseCase = defineAdminUseCase(
  adminDashboardOperations.retryEnterpriseWorkspaceMove,
  async ({ input, actor }: AdminUseCaseArgs<ProvisioningStepInput>) => ({
    data: toDashboardProvisioning(
      await retryEnterpriseWorkspaceMove(input.provisioningId, input.stepId, await actor())
    ),
  })
)

export const retryEnterpriseInvitationUseCase = defineAdminUseCase(
  adminDashboardOperations.retryEnterpriseInvitation,
  async ({ input, actor }: AdminUseCaseArgs<ProvisioningStepInput>) => ({
    data: toDashboardProvisioning(
      await retryEnterpriseInvitation(input.provisioningId, input.stepId, await actor())
    ),
  })
)

export const retryEnterpriseFollowUpJobUseCase = defineAdminUseCase(
  adminDashboardOperations.retryEnterpriseFollowUpJob,
  async ({ input, actor }: AdminUseCaseArgs<ProvisioningStepInput>) => ({
    data: toDashboardProvisioning(
      await retryEnterpriseFollowUpJob(input.provisioningId, input.stepId, await actor())
    ),
  })
)

/** Refuses when this deployment does not sell through AWS Marketplace. */
export function requireAwsMarketplace(): void {
  if (!isAwsMarketplaceEnabled()) {
    throw new OrchestrationError('not_found', 'AWS Marketplace not found')
  }
}

/** The Marketplace licenses no organization holds yet. */
export const listAwsMarketplaceLicensesUseCase = defineAdminUseCase(
  adminDashboardOperations.listAwsMarketplaceLicenses,
  async ({ input }: AdminUseCaseArgs<{ limit: number; offset: number }>) => {
    requireAwsMarketplace()
    const { total, licenses } = await listUnlinkedAwsMarketplaceLicenses(input)
    return {
      data: licenses,
      pagination: {
        total,
        limit: input.limit,
        offset: input.offset,
        hasMore: input.offset + licenses.length < total,
      },
    }
  }
)

/** Links a Marketplace license to an organization once the team has provisioned it. */
export const linkAwsMarketplaceLicenseUseCase = defineAdminUseCase(
  adminDashboardOperations.linkAwsMarketplaceLicense,
  async ({
    input,
    actor: resolveActor,
  }: AdminUseCaseArgs<{ licenseId: string; organizationId: string }>) => {
    requireAwsMarketplace()
    const actor = await resolveActor()
    try {
      return { data: await linkAwsMarketplaceLicenseAsAdmin(input, actor) }
    } catch (error) {
      // The license use cases name the missing resource; the Admin API says it is not found.
      const refusal = asOrchestrationError(error)
      if (refusal?.code === 'not_found') {
        throw new OrchestrationError('not_found', `${refusal.message} not found`, { cause: error })
      }
      throw error
    }
  }
)
