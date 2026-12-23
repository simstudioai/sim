'use client'

import { type ComponentType, useMemo, useRef, useState } from 'react'
import { ActivityRow, ChipDropdown, EmptyLine } from '@sim/emcn'
import { useParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import {
  PermissionAccessBoundary,
  useWorkspaceAccessRequestFeatures,
} from '@/components/access-requests/permission-access-boundary'
import { RequestAccessModal } from '@/components/access-requests/request-access-action'
import { ResourceLoadError, ResourceNoResults } from '@/components/resource-states'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
import {
  blockTypeToIconMap,
  formatIntegrationType,
  type Integration,
  INTEGRATIONS,
  resolveCredentialDisplay,
} from '@/lib/integrations'
import { isIntegrationPermitted } from '@/lib/integrations/access'
import { IntegrationTabsHeader } from '@/app/workspace/[workspaceId]/components/integration-tabs-header'
import { ResourceOptions } from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { READING_OPTIONS_CLASS } from '@/app/workspace/[workspaceId]/components/resource/reading-column'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { IntegrationSection } from '@/app/workspace/[workspaceId]/integrations/components/integration-section'
import { useSavedTokenExpiryLabel } from '@/app/workspace/[workspaceId]/integrations/hooks/use-saved-token-expiry-label'
import { useScrollRestoration } from '@/app/workspace/[workspaceId]/integrations/hooks/use-scroll-restoration'
import {
  ALL_CATEGORY,
  integrationsParsers,
  integrationsUrlKeys,
} from '@/app/workspace/[workspaceId]/integrations/search-params'
import { BrandIcon } from '@/blocks/brand-icon'
import { useWorkspaceCredentials, type WorkspaceCredential } from '@/hooks/queries/credentials'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useIntegrationAccess } from '@/hooks/use-integration-access'

/** Every catalogued integration, A–Z: the Available section before access, category and search. */
const CATALOG: readonly Integration[] = [...INTEGRATIONS].sort((a, b) =>
  a.name.localeCompare(b.name)
)

/** The category filter's choices, A–Z, from the integrations' types. */
const CATEGORIES: readonly string[] = [
  ...new Set(CATALOG.map((integration) => integration.integrationType)),
].sort((a, b) => a.localeCompare(b))

interface IntegrationItemProps {
  slug: string
  workspaceId: string
  name: string
  description?: string | null
  icon: ComponentType<{ className?: string }>
  unavailable?: boolean
  restricted?: boolean
  /** Set for an integration the viewer's policy restricts but lets them request. */
  onRequestAccess?: () => void
}

function IntegrationItem({
  slug,
  workspaceId,
  name,
  description,
  icon: Icon,
  unavailable = false,
  restricted = false,
  onRequestAccess,
}: IntegrationItemProps) {
  const row = {
    leading: <BrandIcon icon={Icon} />,
    title: name,
    detail: unavailable
      ? 'Unavailable in this deployment. Ask your admin'
      : description || undefined,
    textMetadata: restricted ? 'Restricted' : undefined,
    disabled: unavailable,
  } as const
  return onRequestAccess ? (
    <ActivityRow {...row} onOpen={onRequestAccess} aria-label={`Request access to ${name}`} />
  ) : (
    <ActivityRow {...row} href={`/workspace/${workspaceId}/integrations/${slug}`} />
  )
}

interface ConnectedDisplayItem {
  credential: WorkspaceCredential
  name: string
  description: string
  /**
   * Extra haystack for the search box: the service name plus every integration
   * the credential authenticates, so searching "jira" surfaces an Atlassian
   * service account even when the user has replaced its description.
   */
  searchText: string
  integrationType: string | null
  slug: string
  icon: ComponentType<{ className?: string }>
}

interface ConnectedItemProps {
  href: string
  name: string
  description: string
  icon: ComponentType<{ className?: string }>
  /** ISO time the saved token stops working, when its vendor stated one. */
  expiresAt?: string
  /** The provider revoked the connection; only its owner reconnecting restores it. */
  needsReconnect?: boolean
}

function ConnectedItem({
  href,
  name,
  description,
  icon: Icon,
  expiresAt,
  needsReconnect,
}: ConnectedItemProps) {
  const expiryLabel = useSavedTokenExpiryLabel(expiresAt)
  return (
    <ActivityRow
      leading={<BrandIcon icon={Icon} />}
      title={name}
      detail={description}
      textMetadata={needsReconnect ? 'Reconnect needed' : expiryLabel || undefined}
      href={href}
    />
  )
}

export function Integrations() {
  return (
    <PermissionAccessBoundary configKey='hideIntegrationsTab'>
      <IntegrationsContent />
    </PermissionAccessBoundary>
  )
}

function IntegrationsContent() {
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const params = useParams()
  const workspaceId = (params?.workspaceId as string) || ''
  const {
    getAccess,
    isReady: isAccessReady,
    isAvailabilityFetching,
    availabilityError,
    refetchAvailability,
  } = useIntegrationAccess(workspaceId)
  const accessRequestsEnabled = useWorkspaceAccessRequestFeatures().data?.enabled === true
  const [requestedIntegration, setRequestedIntegration] = useState<Integration | null>(null)

  const [{ category: urlCategory, search: urlSearchTerm }, setIntegrationFilters] = useQueryStates(
    integrationsParsers,
    integrationsUrlKeys
  )

  /**
   * The input is controlled directly by the instant nuqs value; only the URL
   * write is debounced. The raw value is written (trimming happens on read in
   * the filters below) so trailing spaces stay typable mid-word. Filtering is
   * cheap in-memory over a static list, so it reads the instant value too.
   */
  const setSearchTerm = useDebouncedSearchSetter((value, options) =>
    setIntegrationFilters({ search: value }, options)
  )

  const credentialsQuery = useWorkspaceCredentials({
    workspaceId,
    enabled: Boolean(workspaceId),
  })
  const {
    isPending: credentialsLoading,
    error: credentialsError,
    isFetching: isCredentialsFetching,
    refetch: refetchCredentials,
  } = credentialsQuery
  const credentials = readableData(credentialsQuery) ?? []

  useScrollRestoration(scrollContainerRef, { ready: !credentialsLoading })

  const oauthCredentials = useMemo(
    () =>
      credentials.filter(
        (c) => c.type === 'oauth' || c.type === 'service_account' || c.type === 'personal_token'
      ),
    [credentials]
  )

  /**
   * A credential is listed while one integration it authenticates is usable
   * here; one tied to no catalog integration is not governed by the allowlist.
   * Nothing is listed until the access policy has loaded.
   */
  const connectedItems = useMemo<ConnectedDisplayItem[]>(() => {
    if (!isAccessReady) return []
    return oauthCredentials.flatMap((credential) => {
      const display = resolveCredentialDisplay(credential)
      if (!display.service || !display.icon) return []
      const isUsable =
        display.coveredIntegrations.length === 0 ||
        display.coveredIntegrations.some((integration) =>
          isIntegrationPermitted(getAccess(integration.type))
        )
      if (!isUsable) return []
      return [
        {
          credential,
          name: credential.displayName,
          description: credential.description || display.subtitle,
          searchText: [
            display.familyName,
            display.service.name,
            ...display.coveredIntegrations.map((i) => i.name),
          ]
            .filter(Boolean)
            .join(' '),
          integrationType: display.integration?.integrationType ?? null,
          slug: display.integration?.slug ?? '',
          icon: display.icon,
        },
      ]
    })
  }, [oauthCredentials, isAccessReady, getAccess])

  /**
   * Usable and unconfigured integrations are listed, the latter as unavailable;
   * a requestable one stays listed as a locked row while requests are paused.
   * Nothing is listed until the access policy has loaded.
   */
  const listedIntegrations = useMemo(
    () =>
      CATALOG.filter((integration) => {
        const access = getAccess(integration.type)
        return isIntegrationPermitted(access) || access === 'requestable'
      }),
    [getAccess]
  )

  const categoryOptions = [
    ALL_CATEGORY,
    ...CATEGORIES.filter((category) =>
      listedIntegrations.some((integration) => integration.integrationType === category)
    ),
  ]

  /**
   * A category the viewer's integration policy leaves empty is not offered, so a link or a
   * policy change that points at one, or at no category at all, falls back to All.
   */
  const selectedCategory = categoryOptions.includes(urlCategory) ? urlCategory : ALL_CATEGORY
  const isAllCategorySelected = selectedCategory === ALL_CATEGORY
  const normalizedSearch = urlSearchTerm.trim().toLowerCase()

  const visibleIntegrations = listedIntegrations.filter(
    (integration) =>
      (isAllCategorySelected || integration.integrationType === selectedCategory) &&
      (!normalizedSearch ||
        integration.name.toLowerCase().includes(normalizedSearch) ||
        integration.description.toLowerCase().includes(normalizedSearch))
  )

  const visibleConnectedItems = connectedItems.filter(
    (item) =>
      (isAllCategorySelected || item.integrationType === selectedCategory) &&
      (!normalizedSearch ||
        item.name.toLowerCase().includes(normalizedSearch) ||
        item.description.toLowerCase().includes(normalizedSearch) ||
        item.searchText.toLowerCase().includes(normalizedSearch))
  )

  const showNoResults =
    isAccessReady &&
    Boolean(normalizedSearch || !isAllCategorySelected) &&
    visibleIntegrations.length === 0 &&
    visibleConnectedItems.length === 0

  return (
    <div className='flex h-full flex-col bg-[var(--bg)]'>
      <IntegrationTabsHeader active='integrations' workspaceId={workspaceId} />
      {requestedIntegration && accessRequestsEnabled && (
        <RequestAccessModal
          key={requestedIntegration.type}
          scope={{ kind: 'workspace', workspaceId }}
          target={{ kind: 'integration', id: requestedIntegration.type }}
          label={requestedIntegration.name}
          onClose={() => setRequestedIntegration(null)}
        />
      )}
      <Resource.Body width='reading' ref={scrollContainerRef} className='gap-6 pt-4'>
        <div className={READING_OPTIONS_CLASS}>
          <ResourceOptions
            inset={false}
            search={{
              value: urlSearchTerm,
              onChange: setSearchTerm,
              placeholder: 'Search integrations…',
              fixedWidth: true,
            }}
            asideEnd={
              <ChipDropdown
                variant='ghost'
                align='end'
                options={categoryOptions.map((category) => ({
                  value: category,
                  label: category === ALL_CATEGORY ? category : formatIntegrationType(category),
                }))}
                value={selectedCategory}
                onChange={(category) => void setIntegrationFilters({ category })}
              />
            }
          />
        </div>
        <div className='flex flex-col gap-8'>
          {visibleConnectedItems.length > 0 && (
            <IntegrationSection label='Connected'>
              {visibleConnectedItems.map((item) => (
                <ConnectedItem
                  key={item.credential.id}
                  href={`/workspace/${workspaceId}/integrations/connected/${item.credential.id}`}
                  name={item.name}
                  description={item.description}
                  icon={item.icon}
                  expiresAt={item.credential.expiresAt}
                  needsReconnect={item.credential.needsReconnect}
                />
              ))}
            </IntegrationSection>
          )}

          {credentialsError && (
            <ResourceLoadError
              message={getUserFacingErrorMessage(
                credentialsError,
                "Couldn't load connected accounts"
              )}
              isRetrying={isCredentialsFetching}
              onRetry={() => void refetchCredentials()}
            />
          )}

          {availabilityError && (
            <ResourceLoadError
              message={getUserFacingErrorMessage(availabilityError, "Couldn't load integrations")}
              isRetrying={isAvailabilityFetching}
              onRetry={() => void refetchAvailability()}
            />
          )}

          {visibleIntegrations.length > 0 && (
            <IntegrationSection label='Available'>
              {visibleIntegrations.map((integration) => {
                const Icon = blockTypeToIconMap[integration.type]
                if (!Icon) return null
                const access = getAccess(integration.type)
                return (
                  <IntegrationItem
                    key={integration.type}
                    slug={integration.slug}
                    workspaceId={workspaceId}
                    name={integration.name}
                    description={integration.description}
                    icon={Icon}
                    unavailable={access === 'unconfigured'}
                    restricted={access === 'requestable'}
                    onRequestAccess={
                      access === 'requestable' && accessRequestsEnabled
                        ? () => setRequestedIntegration(integration)
                        : undefined
                    }
                  />
                )
              })}
            </IntegrationSection>
          )}

          {showNoResults && (
            <EmptyLine>
              <ResourceNoResults
                noun='integrations'
                search={urlSearchTerm}
                filterCount={isAllCategorySelected ? 0 : 1}
                onClear={() => void setIntegrationFilters({ search: '', category: ALL_CATEGORY })}
              />
            </EmptyLine>
          )}
        </div>
      </Resource.Body>
    </div>
  )
}
