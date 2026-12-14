'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { Tooltip } from '@sim/emcn/tooltip'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import {
  ActionRow,
  DetailHeader,
  ResourceList,
  SectionStack,
} from '@/app/(product)/_components/settings-parts/settings-parts'
import { CONNECTOR_META_REGISTRY } from '@/app/(product)/_lib/data/knowledge/connectors'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import {
  allowlistDenies,
  getConnectorAccessAvailability,
  getSearchConnectionLabels,
  SEARCH_DEBOUNCE_MS,
  searchSetupAccessParam,
  searchSetupParam,
  useProviderConnections,
  useSearchAvailability,
  useSearchFilterValue,
  useSettingsSearch,
} from '@/app/(product)/_lib/data/search-sources'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { ExternalLink } from '@/app/(product)/o/[organizationId]/settings/_components/section-parts/external-link'
import { sourceTypeMeta } from '@/app/(product)/o/[organizationId]/settings/_components/sections/integrations/model'
import { SourceSetup } from '@/app/(product)/o/[organizationId]/settings/_components/sections/integrations/source-setup-host'

interface ProviderDetailProps {
  connectorType: string
}

export function ProviderDetail({ connectorType }: ProviderDetailProps) {
  const { organization, viewer, searchAccess } = useOrganization()
  const router = useRouter()
  const meta = CONNECTOR_META_REGISTRY[connectorType]
  const [search, setSearch] = useSettingsSearch()
  const sourceSearch = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const [removingSlackAccounts, setRemovingSlackAccounts] = useState(false)
  const scope = { kind: 'organization', organizationId: organization.id } as const
  const connections = useProviderConnections(organization.id, connectorType, {
    search: sourceSearch,
    isAdmin: viewer.isAdmin,
  })
  const { overview, sources, accounts, provider, listed, needsSlackSetup, canRemoveSlackSetup } =
    connections
  const availability = useSearchAvailability()
  const surface = useSurfaceScope()
  const [, setSetup] = useQueryStates(
    {
      [searchSetupParam.key]: searchSetupParam.parser,
      [searchSetupAccessParam.key]: searchSetupAccessParam.parser,
    },
    { history: 'replace' }
  )
  const approved = provider?.approved === true
  const sourcesHref = surfaceHref(surface, '/settings/integrations')
  const slackHref = surfaceHref(surface, '/settings/search-slack')
  if (!viewer.isAdmin || !meta) return null
  const labels = getSearchConnectionLabels(connectorType)
  const access = getConnectorAccessAvailability(meta, availability.integrationAvailability, {
    memberAccessAvailable: searchAccess.memberScoped,
    mirroredAccessAvailable: searchAccess.sourceMirrored,
    oauthServiceAvailability: availability.oauthServiceAvailability,
    isIntegrationAvailabilityReady: availability.isIntegrationAvailabilityReady,
  })
  const unavailable =
    availability.isIntegrationAvailabilityReady && !access.admin && !access.members
  const typeMeta = sourceTypeMeta(connectorType)
  const description =
    approved && unavailable
      ? 'Unavailable in this deployment'
      : provider
        ? typeMeta.serviceScope === 'Service account'
          ? 'Service account connections'
          : typeMeta.serviceScope
        : undefined
  const pending =
    overview.isPending || overview.isError || !availability.isIntegrationAvailabilityReady
  const connectorAllowed = !allowlistDenies(viewer.allowedKnowledgeConnectors, connectorType)
  const startSource = () =>
    void setSetup({
      addConnector: searchSetupParam.parser.parse(connectorType),
      'source-access': access.admin ? null : 'members',
    })
  const header = (actions?: ReactNode) => (
    <DetailHeader
      backLabel='Sources'
      onBack={() => router.push(sourcesHref)}
      title={meta.name}
      description={description}
    >
      {meta.searchDocsUrl && <ExternalLink href={meta.searchDocsUrl} label='Docs' />}
      {actions}
    </DetailHeader>
  )
  // The header stays on screen through every state, and the read gates more than this list.
  if (overview.isError)
    return (
      <SectionStack>
        {header()}
        <FailureNotice
          message={getErrorMessage(overview.error, 'Could not load integration')}
          retrying={overview.isFetching}
          onRetry={() => void overview.refetch()}
        />
      </SectionStack>
    )
  if (overview.isPending) return <SectionStack>{header()}</SectionStack>
  return (
    <SourceSetup
      scope={scope}
      backLabel={meta.name}
      canAdmin={viewer.isAdmin}
      allowedConnectors={viewer.allowedKnowledgeConnectors}
      canConnectAccount={viewer.canConnectPersonalCredentials}
      memberAccessAvailable={searchAccess.memberScoped}
      mirroredAccessAvailable={searchAccess.sourceMirrored}
    >
      <SectionStack>
        {header(
          <>
            {approved ? (
              (needsSlackSetup ||
                (connectorAllowed &&
                  (access.admin || (typeMeta.appInstallation && access.members)))) && (
                <Button
                  variant='primary'
                  size='sm'
                  iconLeft='I074'
                  disabled={
                    pending || (typeMeta.slackApp && (accounts.isPending || accounts.isError))
                  }
                  href={needsSlackSetup ? slackHref : undefined}
                  onClick={needsSlackSetup ? undefined : startSource}
                >
                  {needsSlackSetup
                    ? 'Set up Slack app'
                    : (typeMeta.addConnection ??
                      getSearchConnectionLabels(connectorType, access.admin ? 'admin' : 'members')
                        .add)}
                </Button>
              )
            ) : (
              <Tooltip
                label='This integration is unavailable in this deployment'
                enabled={unavailable}
              >
                <span>
                  <Button
                    variant='primary'
                    size='sm'
                    disabled={pending || (!access.admin && !access.members)}
                    onClick={() => router.push(sourcesHref)}
                  >
                    View sources
                  </Button>
                </span>
              </Tooltip>
            )}
            {canRemoveSlackSetup && (
              <Button
                variant='destructive'
                size='sm'
                disabled={accounts.isFetching}
                onClick={() => {
                  connections.resetSlackRemoval()
                  setRemovingSlackAccounts(true)
                }}
              >
                Remove app setup
              </Button>
            )}
          </>
        )}
        {(Boolean(listed?.length) || search !== '') && (
          <ControlBar
            search={
              <SearchField
                variant='quiet'
                label='Search connections'
                placeholder={labels.searchPlaceholder}
                value={search}
                onValueChange={setSearch}
              />
            }
          />
        )}
        {availability.integrationAvailabilityError && (
          <FailureNotice
            message={getErrorMessage(
              availability.integrationAvailabilityError,
              'Could not load connection availability'
            )}
            retrying={availability.isIntegrationAvailabilityFetching}
            onRetry={() => void availability.refetchIntegrationAvailability()}
          />
        )}
        {typeMeta.slackApp && accounts.isError && (
          <FailureNotice
            message={getErrorMessage(accounts.error, 'Could not load account connections')}
            retrying={accounts.isFetching}
            onRetry={() => void accounts.refetch()}
          />
        )}
        {sources.isError && (
          <FailureNotice
            message={getErrorMessage(
              sources.error,
              sources.isFetchNextPageError
                ? 'Could not load more connections'
                : 'Could not load connections'
            )}
            retrying={sources.isFetching}
            onRetry={() =>
              void (sources.isFetchNextPageError ? sources.fetchNextPage() : sources.refetch())
            }
          />
        )}
        {sources.data && (
          <SettingsList
            title='Connections'
            empty={
              !listed?.length && !sources.hasNextPage
                ? {
                    title: sourceSearch
                      ? 'No matching connections'
                      : unavailable
                        ? `${meta.name} must be configured for this deployment before you can add a connection`
                        : !approved
                          ? 'Activate this integration to add a connection'
                          : labels.empty,
                  }
                : undefined
            }
          >
            <ResourceList>
              {listed?.map((source) => (
                <ActivityRow
                  density='comfortable'
                  key={source.connectorId}
                  title={source.sourceDescription || meta.name}
                  detail={!approved ? 'Unavailable' : !source.enabled ? 'Paused' : undefined}
                  href={surfaceHref(
                    surface,
                    `/settings/integrations/sources/${encodeURIComponent(source.connectorId)}`
                  )}
                />
              ))}
            </ResourceList>
            {sources.hasNextPage && !sources.isFetchNextPageError && (
              <ActionRow>
                <Button
                  size='sm'
                  disabled={sources.isFetchingNextPage}
                  onClick={() => void sources.fetchNextPage()}
                >
                  {sources.isFetchingNextPage ? 'Loading…' : 'Load more'}
                </Button>
              </ActionRow>
            )}
          </SettingsList>
        )}
        {removingSlackAccounts && connections.removeSlackSetup && (
          <AlertDialog
            target
            onClose={() => setRemovingSlackAccounts(false)}
            title='Remove Slack app setup'
            description='Your organization’s Slack accounts disconnect and their saved app configuration is cleared. Remove any connections using these accounts first'
            confirmLabel='Remove'
            pendingLabel='Removing…'
            onConfirm={connections.removeSlackSetup}
          />
        )}
      </SectionStack>
    </SourceSetup>
  )
}
