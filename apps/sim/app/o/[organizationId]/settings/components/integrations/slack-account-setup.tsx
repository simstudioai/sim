'use client'

import { useEffect } from 'react'
import { ChipModalField } from '@sim/emcn'
import { useQueryState } from 'nuqs'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import {
  searchSetupParam,
  searchSetupReturnParam,
} from '@/lib/knowledge/connectors/search-setup-params'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { connectedAccountsParam } from '@/app/o/[organizationId]/settings/components/integrations/search-params'
import { SourceSetupModal } from '@/app/o/[organizationId]/settings/components/integrations/source-setup-modal'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SlackManagedUsersModal } from '@/ee/credential-groups/components/slack-managed-users-modal'
import {
  useEnsureOrganizationAccounts,
  useOrganizationAccounts,
} from '@/hooks/queries/organization-accounts'

/** Slack's provider verification returns to the source form that started setup. */
export function OrganizationSlackAccountSetup() {
  const { organization, viewer } = useOrganizationContext()
  const [provider, setProvider] = useQueryState(
    connectedAccountsParam.key,
    connectedAccountsParam.parser.withOptions({ history: 'replace' })
  )
  const [returnSource, setReturnSource] = useQueryState(
    searchSetupReturnParam.key,
    searchSetupReturnParam.parser
  )
  const [, setSelectedType] = useQueryState(searchSetupParam.key, searchSetupParam.parser)
  const open = provider === 'slack' && viewer.isAdmin
  const accounts = useOrganizationAccounts(open ? organization.id : undefined)
  const {
    mutate: ensureAccounts,
    data: preparedAccounts,
    error: setupError,
    isIdle: setupIdle,
    isPending: setupPending,
  } = useEnsureOrganizationAccounts()
  const prepared = preparedAccounts?.credentialGroup
  const group = isBlockingQueryError(accounts)
    ? undefined
    : (accounts.data?.credentialGroup ??
      (prepared?.organizationId === organization.id ? prepared : undefined))
  const needsSetup = open && accounts.isSuccess && !group
  useEffect(() => {
    if (needsSetup && setupIdle) ensureAccounts({ organizationId: organization.id })
  }, [ensureAccounts, needsSetup, setupIdle, organization.id])

  const close = () => {
    void setProvider(null)
    void setReturnSource(null, { history: 'replace' })
    if (returnSource)
      void setSelectedType(returnSource === 'search' ? null : returnSource, { history: 'replace' })
  }
  if (!open) return null
  if (group)
    return (
      <>
        {accounts.error && (
          <SettingsQueryErrorState
            error={accounts.error}
            fallback="Couldn't load Slack setup"
            isRetrying={accounts.isFetching}
            onRetry={() => void accounts.refetch()}
          />
        )}
        <SlackManagedUsersModal
          open
          organizationId={organization.id}
          credentialGroupId={group.id}
          bots={[]}
          isLoading={false}
          error={null}
          initialCredentialId={
            group.options.find((option) => option.provider === 'slack')?.slackBotCredentialId ??
            undefined
          }
          initialRequiredScopes={
            group.options.find((option) => option.provider === 'slack')?.requiredScopes
          }
          onOpenChange={(next) => {
            if (!next) close()
          }}
        />
      </>
    )
  const error = accounts.error ?? setupError
  if (!error) return null
  return (
    <SourceSetupModal title='Set up Slack app' srTitle='Set up Slack app' onClose={close}>
      <ChipModalField type='custom' title='Slack app'>
        <SettingsQueryErrorState
          error={error}
          fallback="Couldn't load Slack setup"
          isRetrying={accounts.isFetching || setupPending}
          onRetry={() =>
            accounts.error
              ? void accounts.refetch()
              : ensureAccounts({ organizationId: organization.id })
          }
        />
      </ChipModalField>
    </SourceSetupModal>
  )
}
