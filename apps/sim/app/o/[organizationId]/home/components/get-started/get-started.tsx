'use client'

import { type ReactNode, useEffect } from 'react'
import { cn, Section } from '@sim/emcn'
import { Circle, CircleCheck } from '@sim/emcn/icons'
import { OAUTH_SEARCH_READ_SCOPE, oauthScopeSatisfies } from '@/lib/auth/oauth-provider'
import {
  liveSearchProviderForCredential,
  supportsLiveSearchMode,
} from '@/lib/knowledge/search/live-provider-catalog'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { HomeActionRow } from '@/app/workspace/[workspaceId]/home/components/suggested-actions'
import { useAuthorizedApps } from '@/hooks/queries/oauth-provider'
import { useOrganizationAccounts } from '@/hooks/queries/organization-accounts'
import { useSearchIntegrations } from '@/hooks/queries/search-integrations'

type StepId = 'connect-integration' | 'connect-sim-search'

interface GetStartedStep {
  id: StepId
  label: string
}

/** The onboarding steps, in the order a new organization works through them. */
const STEPS: readonly GetStartedStep[] = [
  { id: 'connect-integration', label: 'Connect an integration' },
  { id: 'connect-sim-search', label: 'Connect Sim Search MCP' },
]

interface StartStep extends GetStartedStep {
  href: string
  complete: boolean
}

/**
 * The organization's onboarding steps the viewer can act on, while any is still to do: once all
 * are done there are none, and `null` until the state that decides them has loaded. Each leads to
 * the page that completes it, and reads as done from the organization's real state: a configured
 * integration and an OAuth app authorized to use Search.
 */
function useStartSteps(): StartStep[] | null {
  const { organization, viewer, searchAccess, connectedAccountsAvailable } =
    useOrganizationContext()
  const routes = organizationRoutes(organization.id)
  const canConnectIntegrations =
    searchAccess.memberScoped && viewer.canConnectSearchIntegrations && connectedAccountsAvailable
  const canUseSearchMcp = searchAccess.memberScoped && viewer.canUseSearchMcp
  const { data: accounts, isPending: accountsPending } = useOrganizationAccounts(
    canConnectIntegrations ? organization.id : undefined
  )
  const { data: integrations, isPending: integrationsPending } = useSearchIntegrations(
    organization.id,
    {
      enabled: canConnectIntegrations,
    }
  )
  const {
    data: authorizedApps,
    isPending: authorizedAppsPending,
    fetchNextPage,
    hasNextPage,
    isFetching,
    isError,
  } = useAuthorizedApps('', { enabled: canUseSearchMcp })
  const hasSearchAuthorization =
    authorizedApps?.pages.some((page) =>
      page.apps.some((app) => oauthScopeSatisfies(app.scopes, OAUTH_SEARCH_READ_SCOPE))
    ) ?? false
  const approvedProviders = new Set(
    integrations
      ?.filter((integration) => integration.approved && integration.available !== false)
      .map((integration) => integration.connectorType)
  )
  const readyOptions = new Set(
    accounts?.credentialGroup?.options
      .filter((option) => {
        const provider = liveSearchProviderForCredential(option.provider)
        return (
          option.status === 'active' &&
          option.configurationStatus === 'ready' &&
          provider &&
          supportsLiveSearchMode(provider, 'member') &&
          approvedProviders.has(provider)
        )
      })
      .map((option) => option.id)
  )
  const readyMcpServers = new Set(
    accounts?.credentialGroup?.mcpServers
      .filter((server) => {
        const provider = liveSearchProviderForCredential(`mcp:${server.managedConnectorId}`)
        return (
          server.enabled &&
          provider &&
          approvedProviders.has(provider) &&
          accounts.availableMcpConnectors.some((id) => id === server.managedConnectorId)
        )
      })
      .map((server) => server.id)
  )
  const hasSearchConnection =
    accounts?.credentialGroup?.status === 'active' &&
    (accounts.viewerAccounts?.some(
      (account) => account.status === 'active' && readyOptions.has(account.optionId)
    ) ||
      accounts.viewerMcpAccounts?.some(
        (account) => account.status === 'active' && readyMcpServers.has(account.mcpServerId)
      ))

  const hrefs: Record<StepId, string> = {
    'connect-integration': viewer.isAdmin
      ? routes.settingsSection('integrations')
      : routes.integrations,
    'connect-sim-search': routes.settingsSection('search-mcp'),
  }
  const completed: Record<StepId, boolean> = {
    'connect-integration': Boolean(
      hasSearchConnection ||
      integrations?.some(
        (integration) =>
          integration.approved &&
          integration.available !== false &&
          integration.configuredServiceSource
      )
    ),
    'connect-sim-search': hasSearchAuthorization,
  }
  const steps = STEPS.filter((step) =>
    step.id === 'connect-sim-search' ? canUseSearchMcp : canConnectIntegrations
  )

  useEffect(() => {
    if (canUseSearchMcp && !hasSearchAuthorization && hasNextPage && !isFetching && !isError) {
      void fetchNextPage()
    }
  }, [canUseSearchMcp, hasSearchAuthorization, hasNextPage, isFetching, isError, fetchNextPage])

  // Read before shown, so a finished organization never flashes steps it has already done.
  const settled =
    (!canConnectIntegrations || (!accountsPending && !integrationsPending)) &&
    (!canUseSearchMcp ||
      (!authorizedAppsPending && (hasSearchAuthorization || !hasNextPage || isError)))
  if (!settled) return null
  if (steps.every((step) => completed[step.id])) return []
  return steps.map((step) => ({ ...step, href: hrefs[step.id], complete: completed[step.id] }))
}

interface GetStartedProps {
  /** What the section gives way to once every step is done, such as the mode's suggested actions. */
  done?: ReactNode
}

/**
 * The organization's starter section: the onboarding steps alone while any is open, then `done`.
 * Nothing shows until the steps are read, so a finished organization never flashes them.
 */
export function GetStarted({ done = null }: GetStartedProps) {
  const steps = useStartSteps()
  if (steps === null) return null
  if (steps.length === 0) return done
  return (
    <div className='mt-8'>
      <Section label='Get started' empty={null}>
        {steps.map((step) => {
          const Mark = step.complete ? CircleCheck : Circle
          return (
            <HomeActionRow
              key={step.id}
              href={step.href}
              label={step.label}
              done={step.complete}
              icon={
                <Mark
                  aria-hidden
                  className={cn(
                    'size-4 shrink-0',
                    step.complete ? 'text-[var(--brand-blue)]' : 'text-[var(--text-icon)]'
                  )}
                />
              }
            />
          )
        })}
      </Section>
    </div>
  )
}
