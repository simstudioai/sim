'use client'

import { useState } from 'react'
import { Chip, ChipConfirmModal, toast } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { organizationRoutes } from '@/lib/navigation/paths'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { CredentialDetailHeading } from '@/app/workspace/[workspaceId]/components/credential-detail'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsField } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { CustomSourceConnectionModal } from '@/ee/sim-search/components/custom-sources/connection-modal'
import { RemoveCustomSourceModal } from '@/ee/sim-search/components/custom-sources/remove-modal'
import { CustomSourceIcon } from '@/ee/sim-search/components/custom-sources/source-icon'
import { CUSTOM_SOURCE_STATUS_LABELS } from '@/ee/sim-search/components/custom-sources/source-row'
import { CustomSourceSearch } from '@/ee/sim-search/components/custom-sources/source-search'
import { CustomSourceTools } from '@/ee/sim-search/components/custom-sources/source-tools'
import {
  useCustomSource,
  useRefreshCustomSourceTools,
  useSetCustomSourceOn,
} from '@/ee/sim-search/hooks/custom-sources'
import {
  useConnectOrganizationAccount,
  useReconnectPersonalOrganizationAccount,
} from '@/hooks/queries/organization-accounts'

type Dialog = 'connection' | 'turn-on' | 'turn-off' | 'remove'

interface CustomSourceSettingsProps {
  sourceId: string
}

/** One custom source: where an admin finishes setting it up, and changes it later. */
export function CustomSourceSettings({ sourceId }: CustomSourceSettingsProps) {
  const { organization, viewer } = useOrganizationContext()
  const router = useRouter()
  const query = useCustomSource(viewer.isAdmin ? organization.id : '', sourceId)
  const connect = useConnectOrganizationAccount()
  const reconnect = useReconnectPersonalOrganizationAccount()
  const refreshTools = useRefreshCustomSourceTools(organization.id, sourceId)
  const setOn = useSetCustomSourceOn(organization.id, sourceId)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  if (!viewer.isAdmin) return null

  const source = query.data
  const leave = () =>
    router.push(organizationRoutes(organization.id).settingsSection('integrations'))
  const back = { text: 'Sources', icon: ArrowLeft, onSelect: leave }
  if (!source)
    return (
      <SettingsPanel back={back}>
        {query.error ? (
          <SettingsQueryErrorState
            error={query.error}
            fallback='Could not load source'
            isRetrying={query.isFetching}
            onRetry={() => void query.refetch()}
            variant='inline'
          />
        ) : (
          <SettingsEmptyState variant='inline'>Loading source</SettingsEmptyState>
        )}
      </SettingsPanel>
    )

  const { account } = source
  const signingIn = connect.isPending || reconnect.isPending
  const hasSortedTools = source.tools.some((tool) => tool.effect !== null)
  const onError = (error: Error) => toast.error(error.message)
  const signIn = () => {
    if (account) reconnect.mutate(account.credentialId, { onError })
    else
      connect.mutate({ organizationId: organization.id, mcpServerId: source.serverId }, { onError })
  }
  const closeDialog = () => {
    if (!setOn.isPending) setDialog(null)
  }
  const switchTo = (on: boolean) => setOn.mutate(on, { onSuccess: () => setDialog(null), onError })

  const actions: SettingsAction[] = [
    {
      id: 'refresh-tools',
      text: refreshTools.isPending ? 'Checking...' : 'Check for new tools',
      disabled: refreshTools.isPending || account?.status !== 'active',
      tooltip: account?.status === 'active' ? undefined : 'Sign in first.',
      onSelect: () => refreshTools.mutate(undefined, { onError }),
    },
    { id: 'delete', text: 'Remove source', onSelect: () => setDialog('remove') },
    source.status === 'on'
      ? { id: 'turn-off', text: 'Turn off', onSelect: () => setDialog('turn-off') }
      : {
          id: 'turn-on',
          text: 'Turn on',
          variant: 'primary',
          disabled: !hasSortedTools,
          tooltip: hasSortedTools ? undefined : 'Sign in and add at least one tool first.',
          onSelect: () => setDialog('turn-on'),
        },
  ]

  return (
    <>
      <SettingsPanel
        back={back}
        title=''
        docsLink='https://docs.sim.ai/search/custom-mcp'
        actions={actions}
      >
        <div className='flex flex-col gap-7'>
          <CredentialDetailHeading
            leading={<CustomSourceIcon organizationId={organization.id} source={source} />}
            title={source.name}
            subtitle={CUSTOM_SOURCE_STATUS_LABELS[source.status]}
          />
          <SettingsSection label='Your account'>
            <div className='flex flex-wrap items-center justify-between gap-3'>
              {account ? (
                <SettingsField
                  label={account.status === 'active' ? 'Connected' : 'Reconnect needed'}
                  breakAll
                >
                  {account.displayName}
                </SettingsField>
              ) : (
                <p className='text-sm text-[var(--text-body)]'>
                  Sign in to see the tools this server offers.
                </p>
              )}
              {account?.status !== 'active' && (
                <Chip variant='primary' disabled={signingIn} onClick={signIn}>
                  {signingIn ? 'Signing in' : account ? 'Reconnect' : 'Sign in'}
                </Chip>
              )}
            </div>
          </SettingsSection>
          <CustomSourceTools
            organizationId={organization.id}
            sourceId={sourceId}
            tools={source.tools}
          />
          {account?.status === 'active' && source.tools.length === 0 && (
            <SettingsEmptyState variant='inline'>This server lists no tools</SettingsEmptyState>
          )}
          {(source.tools.length > 0 || source.status !== 'setup') && (
            <CustomSourceSearch
              source={source}
              blockedReason={
                account?.status !== 'active'
                  ? 'Sign in first.'
                  : source.tools.some((tool) => tool.effect === 'read')
                    ? null
                    : 'Add at least one read tool first.'
              }
            />
          )}
          <SettingsSection
            label='Connection'
            action={<Chip onClick={() => setDialog('connection')}>Edit</Chip>}
          >
            <div className='flex flex-col gap-4'>
              <SettingsField label='Server address' breakAll>
                {source.url}
              </SettingsField>
              <SettingsField label='People sign in with OAuth at' breakAll>
                {source.authorizationServer}
              </SettingsField>
              {source.headerNames.length > 0 && (
                <SettingsField label='Headers' breakAll>
                  {source.headerNames.join(', ')}
                </SettingsField>
              )}
              {source.oauthClientId && (
                <SettingsField label='OAuth client ID' breakAll>
                  {source.oauthClientId}
                </SettingsField>
              )}
            </div>
          </SettingsSection>
        </div>
      </SettingsPanel>
      {dialog === 'connection' && (
        <CustomSourceConnectionModal
          organizationId={organization.id}
          source={source}
          onClose={() => setDialog(null)}
          onSaved={(result) => {
            setDialog(null)
            if (result.reconnect) toast.success('Saved. Everyone needs to reconnect their account.')
          }}
        />
      )}
      {dialog === 'remove' && (
        <RemoveCustomSourceModal
          organizationId={organization.id}
          source={source}
          onClose={() => setDialog(null)}
          onRemoved={leave}
        />
      )}
      <ChipConfirmModal
        open={dialog === 'turn-on'}
        onOpenChange={(open) => {
          if (!open) closeDialog()
        }}
        title={`Turn on ${source.name}?`}
        text='Everyone in your organization can connect their account. Searches and tool calls sent to this server can include text from your other sources.'
        confirm={{
          label: 'Turn on',
          variant: 'primary',
          pending: setOn.isPending,
          onClick: () => switchTo(true),
        }}
      />
      <ChipConfirmModal
        open={dialog === 'turn-off'}
        onOpenChange={(open) => {
          if (!open) closeDialog()
        }}
        title={`Turn off ${source.name}?`}
        text='Nobody can use this source until you turn it on again. Accounts stay connected.'
        confirm={{
          label: 'Turn off',
          pending: setOn.isPending,
          onClick: () => switchTo(false),
        }}
      />
    </>
  )
}
