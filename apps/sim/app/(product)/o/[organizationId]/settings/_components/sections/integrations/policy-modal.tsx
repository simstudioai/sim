'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { Combobox } from '@sim/emcn/combobox'
import { Dialog } from '@sim/emcn/dialog'
import { FieldFrame } from '@sim/emcn/field'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import { ToggleGroup } from '@sim/emcn/toggle-group'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import { toast } from '@/lib/toast/sink'
import { ConnectorMark } from '@/app/(product)/_components/connector-mark/connector-mark'
import { ActionRow, Muted } from '@/app/(product)/_components/settings-parts/settings-parts'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import {
  connectorDisplayName,
  defaultLiveSearchPolicy,
  LIVE_SEARCH_SERVICE_PROVIDERS,
  type LiveSearchPolicy,
  normalizeLiveSearchPolicy,
  type SearchIntegrationApproval,
  searchSetupParam,
  serializeSearchSetup,
  useSearchPolicySave,
  useServiceAccountConnections,
} from '@/app/(product)/_lib/data/search-sources'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

interface PolicyModalProps {
  organizationId: string
  integration: SearchIntegrationApproval
  onClose: () => void
}

export function PolicyModal({ organizationId, integration, onClose }: PolicyModalProps) {
  const update = useSearchPolicySave(organizationId)
  const router = useRouter()
  const surface = useSurfaceScope()
  const providerHref = surfaceHref(
    surface,
    `/settings/integrations/providers/${encodeURIComponent(integration.connectorType)}`
  )
  const provider = integration.connectorType
  const [accessMode, setAccessMode] = useState<NonNullable<LiveSearchPolicy['accessMode']>>(
    provider === 'gitlab' ? 'service_account' : (integration.policy?.accessMode ?? 'member')
  )
  const [sourceId, setSourceId] = useState(integration.policy?.sourceId ?? '')
  const [error, setError] = useState('')
  const supportsServiceAccount = LIVE_SEARCH_SERVICE_PROVIDERS.includes(provider)
  const managesOnProviderPage = provider === 'github' || provider === 'gitlab'
  const needsServiceSetup =
    accessMode === 'service_account' &&
    (provider === 'github'
      ? !integration.approved || integration.policy?.accessMode !== 'service_account'
      : provider === 'gitlab'
        ? !integration.approved
        : !sourceId)

  async function save(openSetup = needsServiceSetup) {
    if (update.pending) return
    let policy: LiveSearchPolicy
    try {
      policy = normalizeLiveSearchPolicy(provider, {
        ...defaultLiveSearchPolicy(),
        accessMode,
        ...(accessMode === 'service_account' &&
        provider !== 'gitlab' &&
        provider !== 'github' &&
        sourceId
          ? { sourceId }
          : {}),
      })
    } catch (failure) {
      setError(getErrorMessage(failure, 'Choose a service account connection and try again.'))
      return
    }
    setError('')
    if (!(await update.save(provider, policy))) return
    onClose()
    if (openSetup)
      router.push(
        serializeSearchSetup(providerHref, {
          addConnector: searchSetupParam.parser.parse(provider),
          'source-access': null,
        })
      )
    else toast.success('Search settings saved')
  }

  const message = error || update.error
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !update.pending) onClose()
      }}
      title={connectorDisplayName(provider)}
      leading={<ConnectorMark type={provider} />}
      footerStartAction={
        accessMode === 'service_account' && managesOnProviderPage && integration.approved
          ? {
              label:
                provider === 'github' ? 'Manage GitHub repositories' : 'Manage GitLab connections',
              onClick: () => router.push(providerHref),
            }
          : undefined
      }
      confirmLabel={
        update.pending
          ? 'Saving…'
          : needsServiceSetup
            ? provider === 'github'
              ? 'Add repository'
              : provider === 'gitlab'
                ? 'Add project'
                : 'Add connection'
            : 'Save settings'
      }
      confirmDisabled={update.pending}
      pending={update.pending}
      onConfirm={async () => {
        await save()
        return false
      }}
    >
      <FieldFrame label='Account mode'>
        {provider === 'gitlab' ? (
          <Muted>Service account</Muted>
        ) : supportsServiceAccount ? (
          <ToggleGroup
            label='Account mode'
            value={accessMode}
            onSelect={(value) => {
              setAccessMode(value)
              setError('')
            }}
            options={[
              { value: 'member', label: 'Member accounts' },
              {
                value: 'service_account',
                label: provider === 'github' ? 'GitHub App' : 'Service account',
              },
            ]}
          />
        ) : (
          <Muted>Member accounts</Muted>
        )}
      </FieldFrame>
      {accessMode === 'service_account' && !managesOnProviderPage && (
        <ServiceAccountSource
          organizationId={organizationId}
          sourceHref={(sourceId) =>
            surfaceHref(surface, `/settings/integrations/sources/${encodeURIComponent(sourceId)}`)
          }
          provider={provider}
          sourceId={sourceId}
          onChange={setSourceId}
          canManage={integration.approved}
          onAdd={() => save(true)}
          disabled={update.pending}
        />
      )}
      {message && <InlineNotice intent='danger' message={message} />}
    </Dialog>
  )
}

interface ServiceAccountSourceProps {
  organizationId: string
  sourceHref: (sourceId: string) => string
  provider: string
  sourceId: string
  onChange: (sourceId: string) => void
  canManage: boolean
  onAdd: () => void
  disabled: boolean
}

function ServiceAccountSource({
  organizationId,
  sourceHref,
  provider,
  sourceId,
  onChange,
  canManage,
  onAdd,
  disabled,
}: ServiceAccountSourceProps) {
  const { sources, options } = useServiceAccountConnections(organizationId, provider)
  if (
    !sourceId &&
    !sources.isPending &&
    !sources.isError &&
    !options.length &&
    !sources.hasNextPage
  )
    return null
  return (
    <>
      {(sourceId || options.length > 0 || sources.isPending) && (
        <Combobox
          label='Service account connection'
          searchLabel='Search connections'
          options={options}
          value={sourceId || null}
          onValueChange={(value) => onChange(value ?? '')}
          placeholder='Select a connection'
          selectedLabel={
            sourceId && !options.some((option) => option.value === sourceId)
              ? 'Configured connection'
              : undefined
          }
          disabled={disabled || sources.isPending || sources.isError || !options.length}
        />
      )}
      {sources.isError && !sources.isFetchNextPageError && (
        <FailureNotice
          message={getErrorMessage(sources.error, 'Failed to load connections')}
          retrying={sources.isFetching}
          onRetry={() => void sources.refetch()}
        />
      )}
      {sources.isFetchNextPageError ? (
        <FailureNotice
          message={getErrorMessage(sources.error, 'Failed to load more connections')}
          retrying={sources.isFetchingNextPage}
          onRetry={() => void sources.fetchNextPage()}
        />
      ) : sources.hasNextPage ? (
        <div>
          <Button
            size='sm'
            disabled={sources.isFetchingNextPage}
            onClick={() => void sources.fetchNextPage()}
          >
            {sources.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      ) : null}
      {sourceId && (
        <ActionRow>
          {canManage && (
            <Button width='full' href={sourceHref(sourceId)}>
              Edit connection
            </Button>
          )}
          <Button size='sm' iconLeft='I074' disabled={disabled} onClick={onAdd}>
            Add connection
          </Button>
        </ActionRow>
      )}
    </>
  )
}
