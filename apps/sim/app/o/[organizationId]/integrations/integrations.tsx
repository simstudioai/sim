'use client'

import type { SearchConnectionTarget } from '@/lib/knowledge/search/connection-target'
import { LiveMemberIntegrations } from '@/app/o/[organizationId]/integrations/live-member-integrations'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { SearchIntegrationConnection } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags/search-integration-connection'
import { SlackSearchActions } from '@/ee/slack-search/components/slack-search-actions'
import { useLegacySearchParam } from '@/hooks/use-legacy-search-param'
import { useDesktopOAuthConnectListener, useOAuthReturnRouter } from '@/hooks/use-oauth-return'

interface OrganizationIntegrationsProps {
  connectionRequest?: { target: SearchConnectionTarget; userId: string }
  slackOnboarding?: { token: string; userId: string }
}

export function OrganizationIntegrations({
  slackOnboarding,
  connectionRequest,
}: OrganizationIntegrationsProps = {}) {
  useOAuthReturnRouter()
  useDesktopOAuthConnectListener()
  const { organization } = useOrganizationContext()
  useLegacySearchParam()

  return (
    <LiveMemberIntegrations
      organizationId={organization.id}
      action={
        slackOnboarding && (
          <SlackSearchActions organizationId={organization.id} {...slackOnboarding} />
        )
      }
      intro={
        connectionRequest && (
          <SearchIntegrationConnection
            organizationId={organization.id}
            {...connectionRequest}
            controlId='integrations-link'
          />
        )
      }
    />
  )
}
