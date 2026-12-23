'use client'

import { useEffect, useRef } from 'react'
import { ChipModalField, EmptyLine, toast } from '@sim/emcn'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { useQueryState, useQueryStates } from 'nuqs'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { useSession } from '@/lib/auth/client'
import {
  type ResourceScope,
  resourceScopeFields,
  resourceScopeKey,
} from '@/lib/core/resource-scope'
import { getSearchConnectionLabels } from '@/lib/knowledge/connectors/connection-labels'
import { getConnectorAccessAvailability } from '@/lib/knowledge/connectors/search-connectors'
import {
  managedSourceParam,
  searchSetupAccessParam,
  searchSetupParam,
} from '@/lib/knowledge/connectors/search-setup-params'
import { defaultLiveSearchPolicy } from '@/lib/knowledge/live/policy-schema'
import { organizationRoutes } from '@/lib/navigation/paths'
import { allowlistDenies } from '@/lib/permission-groups/capabilities'
import { SourceSetupModal } from '@/app/o/[organizationId]/settings/components/integrations/source-setup-modal'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import { useUpdateSearchIntegration } from '@/ee/sim-search/hooks/search-integrations'
import { usePrepareSearchSource, useSearchIndex } from '@/hooks/queries/kb/connectors'
import { usePermissionConfig } from '@/hooks/use-permission-config'

const AddConnectorModal = dynamic(
  () =>
    import('@/app/workspace/[workspaceId]/knowledge/[id]/components/add-connector-modal').then(
      (module) => module.AddConnectorModal
    ),
  { ssr: false }
)
interface SearchSourceSetupProps {
  scope: Extract<ResourceScope, { kind: 'organization' }>
  canAdmin: boolean
  /** The organization policy's connector allowlist; `null` allows any connector. */
  allowedConnectors: string[] | null
  canConnectAccount: boolean
  memberAccessAvailable: boolean
  mirroredAccessAvailable: boolean
}

/** Owns admin setup and existing source management, including bookmarked OAuth return URLs. */
export function SearchSourceSetup({
  scope,
  canAdmin,
  allowedConnectors,
  canConnectAccount,
  memberAccessAvailable,
  mirroredAccessAvailable,
}: SearchSourceSetupProps) {
  const { data: session } = useSession()
  const {
    integrationAvailability,
    oauthServiceAvailability,
    isIntegrationAvailabilityReady,
    isIntegrationAvailabilityFetching,
    isIntegrationAvailabilityLoading,
    integrationAvailabilityError,
    refetchIntegrationAvailability,
  } = usePermissionConfig()
  const [setup, setSetup] = useQueryStates(
    {
      [searchSetupParam.key]: searchSetupParam.parser,
      [searchSetupAccessParam.key]: searchSetupAccessParam.parser,
    },
    { history: 'replace' }
  )
  const selectedType = setup.addConnector
  const setSelectedType = (type: typeof selectedType) =>
    setSetup({ addConnector: type, ...(type === null ? { 'source-access': null } : {}) })
  const [managedSource, setManagedSource] = useQueryState(
    managedSourceParam.key,
    managedSourceParam.parser.withOptions({ history: 'replace' })
  )
  const attemptedPreparation = useRef<string | null>(null)
  const router = useRouter()
  const prepare = usePrepareSearchSource()
  const updateSearchIntegration = useUpdateSearchIntegration()
  const { mutate: prepareSource, isPending: preparing } = prepare
  const selectedMeta = selectedType ? CONNECTOR_META_REGISTRY[selectedType] : undefined
  const redirectPersonalSetup = Boolean(
    canAdmin &&
    selectedMeta &&
    setup['source-access'] !== 'members' &&
    !selectedMeta.mirrorsSourceAcls &&
    selectedType !== 'slack' &&
    selectedType !== 'github'
  )
  const redirectManagement = canAdmin && managedSource !== null && selectedType === null
  const { organizationId } = scope
  useEffect(() => {
    if (redirectPersonalSetup && organizationId) {
      router.replace(organizationRoutes(organizationId).integrations)
    }
  }, [redirectPersonalSetup, organizationId, router])
  useEffect(() => {
    if (!redirectManagement || !organizationId || managedSource === null) return
    const routes = organizationRoutes(organizationId)
    if (!managedSource || CONNECTOR_META_REGISTRY[managedSource]) {
      void setManagedSource(null, { history: 'replace', scroll: false })
    } else {
      router.replace(routes.searchSource(managedSource))
    }
  }, [redirectManagement, organizationId, managedSource, router, setManagedSource])
  /** An empty `addConnector` names no source, so it opens nothing; the header's Add source picks one. */
  const open = Boolean(selectedType) || managedSource !== null
  const index = useSearchIndex(scope, {
    enabled: canAdmin && open && !redirectManagement && !redirectPersonalSetup,
  })
  const knowledgeBaseId = index.data?.knowledgeBaseId ?? undefined

  const close = () => {
    if (prepare.isPending) return
    if (selectedType !== null) void setSelectedType(null)
    if (managedSource !== null) void setManagedSource(null)
  }
  const failedQuery = isBlockingQueryError(index) ? index : null
  const initialMode = (type: string) =>
    type === 'github' || type === 'slack' || setup['source-access'] === 'members'
      ? ('members' as const)
      : ('admin' as const)

  const selectedAccessMode = selectedType ? initialMode(selectedType) : undefined
  const selectedAvailability = selectedMeta
    ? getConnectorAccessAvailability(selectedMeta, integrationAvailability, {
        memberAccessAvailable,
        mirroredAccessAvailable,
        oauthServiceAvailability,
        isIntegrationAvailabilityReady,
      })
    : undefined
  const selectedAllowed = selectedType === null || !allowlistDenies(allowedConnectors, selectedType)
  const selectedAvailable =
    selectedAvailability && selectedAllowed
      ? selectedAccessMode === 'admin'
        ? selectedAvailability.admin
        : selectedAvailability.members
      : false
  const canPrepareSelected =
    canAdmin &&
    open &&
    !redirectManagement &&
    !redirectPersonalSetup &&
    !index.isPending &&
    !index.isError &&
    !integrationAvailabilityError &&
    selectedAvailable
  const userId = session?.user?.id

  /** A known provider only needs the canonical index prepared, not another selection step. */
  useEffect(() => {
    if (!selectedType || knowledgeBaseId) {
      attemptedPreparation.current = null
      return
    }
    if (!canPrepareSelected || !selectedAccessMode || !userId || preparing) return
    const requestKey = `${userId}:${resourceScopeKey(scope)}:${selectedType}:${selectedAccessMode}`
    if (attemptedPreparation.current === requestKey) return
    attemptedPreparation.current = requestKey
    prepareSource({
      ...resourceScopeFields(scope),
      connectorType: selectedType,
      accessMode: selectedAccessMode,
    })
  }, [
    selectedType,
    knowledgeBaseId,
    canPrepareSelected,
    selectedAccessMode,
    userId,
    preparing,
    scope,
    prepareSource,
  ])

  if (!canAdmin || !open || redirectManagement || redirectPersonalSetup) return null

  if (
    !failedQuery &&
    knowledgeBaseId &&
    selectedAllowed &&
    (isIntegrationAvailabilityReady || integrationAvailability.size > 0)
  ) {
    if (selectedType && session?.user?.id) {
      const accessMode = initialMode(selectedType)
      const setupMode = accessMode
      return (
        <AddConnectorModal
          key={`${session.user.id}:${knowledgeBaseId}:${selectedType}:${setupMode}:${accessMode}`}
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) void setSelectedType(null)
          }}
          knowledgeBaseId={knowledgeBaseId}
          scope={scope}
          isSearchIndex
          initialConnectorType={selectedType}
          initialAccessMode={accessMode}
          lockConnectorType
          canConnectAccount={canConnectAccount}
          lockedAccessMode={setupMode}
          setupDraftKey={`${session.user.id}:${resourceScopeKey(scope)}:${knowledgeBaseId}:${selectedType}:${setupMode}`}
          onConnectorTypeChange={(type) =>
            void setSelectedType(type !== null ? searchSetupParam.parser.parse(type) : null)
          }
          onCreated={async (type, connector) => {
            await setSelectedType(null)
            const destination = organizationRoutes(scope.organizationId).searchSource(connector.id)
            if (accessMode === 'admin' && type !== 'gitlab') {
              updateSearchIntegration.mutate(
                {
                  organizationId: scope.organizationId,
                  connectorType: type,
                  approved: true,
                  policy: {
                    ...defaultLiveSearchPolicy(type),
                    accessMode: 'service_account',
                    sourceId: connector.id,
                  },
                },
                {
                  onSuccess: () => router.push(destination),
                  onError: (error) => {
                    toast.error("Couldn't get search ready", {
                      description:
                        `The source was added. ${getUserFacingErrorMessage(error, '')}`.trim(),
                    })
                    router.push(destination)
                  },
                }
              )
            } else {
              router.push(destination)
            }
          }}
        />
      )
    }
  }

  if (
    selectedType &&
    !failedQuery &&
    !integrationAvailabilityError &&
    !prepare.error &&
    (!isIntegrationAvailabilityReady || selectedAvailable)
  ) {
    return null
  }

  return (
    <SourceSetupModal
      title={
        selectedType
          ? getSearchConnectionLabels(selectedType, selectedAccessMode).title
          : 'Add source'
      }
      srTitle='Add source'
      onClose={close}
      pending={prepare.isPending}
      footer={false}
    >
      {failedQuery ? (
        <ChipModalField type='custom' title='Source setup'>
          <SettingsQueryErrorState
            error={failedQuery.error}
            fallback="Couldn't load source setup"
            isRetrying={failedQuery.isFetching}
            onRetry={() => void failedQuery.refetch()}
          />
        </ChipModalField>
      ) : integrationAvailabilityError ? (
        <ChipModalField type='custom' title='Connection availability'>
          <SettingsQueryErrorState
            error={integrationAvailabilityError}
            isRetrying={isIntegrationAvailabilityFetching}
            fallback="Couldn't load connection availability"
            onRetry={() => void refetchIntegrationAvailability()}
          />
        </ChipModalField>
      ) : isIntegrationAvailabilityLoading ? null : managedSource ? (
        index.isPending ? null : (
          <ChipModalField type='custom' title='Source'>
            <EmptyLine>Source not found</EmptyLine>
          </ChipModalField>
        )
      ) : selectedType ? (
        <ChipModalField type='custom' title='Source setup'>
          {!selectedAvailable ? (
            <EmptyLine>Not available in this {scope.kind}</EmptyLine>
          ) : prepare.error ? (
            <SettingsQueryErrorState
              error={prepare.error}
              fallback="Couldn't prepare source setup"
              isRetrying={preparing}
              onRetry={() => {
                if (!canPrepareSelected || !selectedAccessMode || !userId || preparing) return
                prepareSource({
                  ...resourceScopeFields(scope),
                  connectorType: selectedType,
                  accessMode: selectedAccessMode,
                })
              }}
            />
          ) : null}
        </ChipModalField>
      ) : null}
    </SourceSetupModal>
  )
}
