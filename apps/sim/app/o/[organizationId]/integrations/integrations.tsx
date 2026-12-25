'use client'

import { useQueryStates } from 'nuqs'
import type { SearchConnectionTarget } from '@/lib/knowledge/search/connection-target'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { LiveMemberIntegrations } from '@/app/o/[organizationId]/integrations/live-member-integrations'
import {
  connectionsSearchParsers,
  connectionsSearchUrlKeys,
} from '@/app/o/[organizationId]/integrations/search-params'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { SearchIntegrationConnection } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags/search-integration-connection'
import { SlackSearchActions } from '@/ee/slack-search/components/slack-search-actions'
import { useDebounce } from '@/hooks/use-debounce'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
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
  const [{ search, category }, setFilters] = useQueryStates(
    connectionsSearchParsers,
    connectionsSearchUrlKeys
  )
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setFilters({ search: value }, options)
  )
  const sourceSearch = useDebounce(search.trim(), SEARCH_DEBOUNCE_MS)

  return (
    <LiveMemberIntegrations
      organizationId={organization.id}
      search={sourceSearch}
      navigationSearch={search}
      onSearchChange={setSearch}
      category={category}
      onCategoryChange={(next) => void setFilters({ category: next })}
      onClearFilters={() => void setFilters({ search: '', category: null })}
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
