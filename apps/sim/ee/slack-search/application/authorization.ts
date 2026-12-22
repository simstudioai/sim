import type { Principal, SlackInstallationPrincipal } from '@sim/auth/principal'
import type { ApplicationOperation, OperationUseCase } from '@/lib/core/application/operation'
import { isOutboundRoutingEnabled } from '@/lib/core/network/config.server'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { findSlackSearchInstallation } from '@/lib/credentials/slack-search-installation'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import { loadSlackSearchCredential } from '@/lib/slack-search/application/repository'
import { requireSlackSearchAppAvailable } from '@/lib/slack-search/shared-app'
import type { SlackSearchInstallation } from '@/ee/slack-search/application/repository'
import { findSharedSlackSearchInstallation } from '@/ee/slack-search/lib/shared-app'

export function requireSlackInstallationPrincipal(
  principal: Principal
): asserts principal is SlackInstallationPrincipal {
  if (principal.kind !== 'slack_installation')
    throw new OrchestrationError('forbidden', 'Slack installation authority is required')
  const receivedAt = principal.receivedAt.getTime()
  if (
    !Number.isFinite(receivedAt) ||
    receivedAt > Date.now() ||
    receivedAt < Date.now() - 24 * 60 * 60 * 1000
  )
    throw new OrchestrationError('forbidden', 'Slack delivery has expired')
}

/**
 * Runs a Slack installation use case in the outbound scope of the organization that owns the
 * principal's installation, so its Slack API calls leave through that organization's egress.
 * An unknown credential runs unscoped; the use case's own authorization rejects it.
 */
export function withSlackSearchOutboundScope<O extends ApplicationOperation, I, R>(
  useCase: OperationUseCase<O, I, R>
): OperationUseCase<O, I, R> {
  return {
    ...useCase,
    async execute(args) {
      requireSlackInstallationPrincipal(args.principal)
      if (!isOutboundRoutingEnabled()) return useCase.execute(args)
      const installation = await findSlackSearchInstallation(args.principal.credentialId)
      if (!installation) return useCase.execute(args)
      return runWithOutboundOrganization(installation.organizationId, () => useCase.execute(args))
    },
  }
}

/** Rechecks the binding and exact authenticated secret on every lifecycle boundary. */
export async function authorizeSlackSearchInstallation(
  principal: Principal,
  expected?: { installationId: string; revision: string }
) {
  requireSlackInstallationPrincipal(principal)
  const installation = await findSlackSearchInstallation(principal.credentialId)
  if (!installation || !installation.enabled) return null
  return authorizeSlackSearchBinding(principal, installation, expected)
}

async function authorizeSlackSearchBinding(
  principal: SlackInstallationPrincipal,
  installation: SlackSearchInstallation,
  expected?: { installationId: string; revision: string }
) {
  if (
    installation.appId !== principal.appId ||
    installation.teamId !== principal.teamId ||
    installation.credentialVersion !== principal.credentialVersion ||
    (expected &&
      (expected.installationId !== installation.id || expected.revision !== installation.revision))
  ) {
    throw new OrchestrationError('forbidden', 'Slack Search binding is no longer valid')
  }
  await requireOrganizationSearchAvailable(installation.organizationId)
  await requireSlackSearchAppAvailable(installation.appId, installation.organizationId)
  const secret = await loadSlackSearchCredential(
    installation.credentialId,
    installation.organizationId
  )
  if (secret.version !== installation.credentialVersion)
    throw new OrchestrationError('forbidden', 'Slack bot requires revalidation')
  return { installation, secret }
}

/** A retired custom bot may only point to the active shared app in the same organization and team. */
export async function authorizeSlackSearchRedirect(
  principal: Principal,
  expected?: { installationId: string; revision: string }
) {
  requireSlackInstallationPrincipal(principal)
  const installation = await findSlackSearchInstallation(principal.credentialId)
  if (!installation || installation.enabled) return null
  const context = await authorizeSlackSearchBinding(principal, installation, expected)
  if (context.secret.appKind !== 'custom') return null
  const replacement = await findSharedSlackSearchInstallation(installation.organizationId)
  if (
    !replacement ||
    replacement.organizationId !== installation.organizationId ||
    replacement.teamId !== installation.teamId ||
    replacement.appId === installation.appId
  )
    return null
  const secret = await loadSlackSearchCredential(
    replacement.credentialId,
    installation.organizationId
  )
  if (secret.version !== replacement.credentialVersion)
    throw new OrchestrationError('forbidden', 'Slack bot requires revalidation')
  return { ...context, replacement }
}
