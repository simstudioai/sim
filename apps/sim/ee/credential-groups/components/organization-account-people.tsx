'use client'

import { useState } from 'react'
import {
  Avatar,
  Badge,
  Chip,
  ChipConfirmModal,
  ChipModalError,
  chipVariants,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  toast,
  writeTextToClipboard,
} from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import type { CredentialGroupEnrollmentDetail } from '@/lib/api/contracts/credential-groups'
import type { OrganizationAccountsSettings } from '@/lib/api/contracts/organization-accounts'
import { buildCredentialGroupConnectUrl } from '@/lib/credential-groups/connect-url'
import {
  type CredentialGroupProvider,
  getCredentialGroupProviderId,
  getCredentialGroupProviderService,
} from '@/lib/credential-groups/providers'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { OrganizationAccountInviteModal } from '@/ee/credential-groups/components/organization-account-invite-modal'
import { OrganizationPersonConnections } from '@/ee/credential-groups/components/organization-person-connections'
import {
  useOrganizationAccountPeople,
  useResendOrganizationAccountInvitation,
  useRevokeOrganizationAccountEnrollment,
} from '@/hooks/queries/organization-accounts'
import { useDebounce } from '@/hooks/use-debounce'
import { useOrganizationAccountPeopleSearch } from '@/hooks/use-organization-account-people-search'

interface OrganizationAccountPeopleProps {
  organizationId: string
  group: NonNullable<OrganizationAccountsSettings['credentialGroup']>
}

interface CopyConnectLinkMenuProps {
  publicId: string
  providers: CredentialGroupProvider[]
}

/**
 * Copies the stable connect URL for one integration. The URL carries no secret: whoever opens it
 * signs in and only reaches their own enrollment.
 */
function CopyConnectLinkMenu({ publicId, providers }: CopyConnectLinkMenuProps) {
  const copy = (provider: CredentialGroupProvider) =>
    writeTextToClipboard(
      buildCredentialGroupConnectUrl({ publicId, provider: getCredentialGroupProviderId(provider) })
    ).then(
      () => toast.success('Link copied'),
      () => toast.error('Could not copy the link')
    )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type='button' className={chipVariants()}>
          Copy connect link
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end'>
        {providers.map((provider) => (
          <DropdownMenuItem key={provider} onSelect={() => void copy(provider)}>
            {getCredentialGroupProviderService(provider).name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const PERSON_STATUS_BADGES = {
  revoked: { label: 'Revoked', variant: 'gray' },
  delivery_failed: { label: 'Email failed', variant: 'red' },
  needs_reconnect: { label: 'Needs reconnect', variant: 'amber' },
  connected: { label: 'Connected', variant: 'green' },
  expired: { label: 'Expired', variant: 'orange' },
  invited: { label: 'Invited', variant: 'blue' },
} as const

/**
 * Collapses an enrollment and its connections into the one status an admin
 * acts on. A broken connection outranks a working one so it is never hidden,
 * and an expired invitation only matters while no account is connected.
 */
function getPersonStatus(
  person: CredentialGroupEnrollmentDetail
): keyof typeof PERSON_STATUS_BADGES {
  if (person.status === 'revoked') return 'revoked'
  if (person.status === 'delivery_failed') return 'delivery_failed'
  const connections = [...person.connections, ...person.mcpConnections]
  if (connections.some((connection) => connection.status === 'needs_reauth')) {
    return 'needs_reconnect'
  }
  if (connections.some((connection) => connection.status === 'active')) return 'connected'
  if (person.expired && person.status === 'invited') return 'expired'
  return 'invited'
}

export function OrganizationAccountPeople({
  organizationId,
  group,
}: OrganizationAccountPeopleProps) {
  const resend = useResendOrganizationAccountInvitation()
  const revoke = useRevokeOrganizationAccountEnrollment()
  const [peopleSearch, setPeopleSearch] = useOrganizationAccountPeopleSearch()
  const search = useDebounce(peopleSearch.trim(), SEARCH_DEBOUNCE_MS)
  const people = useOrganizationAccountPeople(organizationId, search)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [revokingPerson, setRevokingPerson] = useState<{ id: string; email: string } | null>(null)
  const error = resend.error ?? revoke.error
  const pending = resend.isPending || revoke.isPending
  const enrollments = people.data?.pages.flatMap((page) => page.enrollments) ?? []
  const connectProviders = [
    ...new Set(
      group.options.filter((option) => option.status === 'active').map((option) => option.provider)
    ),
  ]
  return (
    <SettingsPanel
      search={{ value: peopleSearch, onChange: setPeopleSearch, placeholder: 'Search people...' }}
      actions={[
        {
          text: 'Request connections',
          icon: Plus,
          variant: 'primary',
          disabled: pending,
          onSelect: () => setInviteOpen(true),
        },
      ]}
    >
      {connectProviders.length > 0 && (
        <div className='flex justify-end'>
          <CopyConnectLinkMenu publicId={group.publicId} providers={connectProviders} />
        </div>
      )}
      {people.isPending && (
        <SettingsEmptyState variant='inline'>Loading people…</SettingsEmptyState>
      )}
      {people.error && !people.isFetchNextPageError && (
        <SettingsQueryErrorState
          error={people.error}
          fallback='Could not load people'
          isRetrying={people.isFetching}
          onRetry={() => void people.refetch()}
          variant='inline'
        />
      )}
      {error && (
        <p role='alert' className='text-[var(--text-error)] text-caption'>
          {error.message}
        </p>
      )}
      {!people.isPending && (!people.error || people.isFetchNextPageError) && (
        <>
          {enrollments.length === 0 ? (
            <SettingsEmptyState variant='inline'>
              {search ? 'No people match your search' : 'No people invited yet'}
            </SettingsEmptyState>
          ) : (
            <div className={RESOURCE_LIST_STACK}>
              {enrollments.map((person) => {
                const status = PERSON_STATUS_BADGES[getPersonStatus(person)]
                const revoked = person.status === 'revoked'
                return (
                  <SettingsResourceRow
                    key={person.id}
                    icon={<Avatar size='xs' name={person.email} aria-hidden />}
                    iconVariant='custom'
                    title={person.email}
                    description={<OrganizationPersonConnections person={person} />}
                    badge={
                      <Badge variant={status.variant} size='sm' dot>
                        {status.label}
                      </Badge>
                    }
                    trailing={
                      <RowActionsMenu
                        label={`${person.email} actions`}
                        actions={[
                          ...(revoked || person.status === 'completed'
                            ? []
                            : [
                                {
                                  label: 'Send reminder',
                                  disabled: pending,
                                  onSelect: () =>
                                    resend.mutate(
                                      { organizationId, enrollmentId: person.id },
                                      { onSuccess: () => toast.success('Reminder sent') }
                                    ),
                                },
                              ]),
                          {
                            label: 'Revoke',
                            destructive: true,
                            disabled: pending || revoked,
                            onSelect: () => {
                              revoke.reset()
                              setRevokingPerson({ id: person.id, email: person.email })
                            },
                          },
                        ]}
                      />
                    }
                  />
                )
              })}
            </div>
          )}
          {people.hasNextPage && !people.isFetchNextPageError && (
            <Chip disabled={people.isFetchingNextPage} onClick={() => void people.fetchNextPage()}>
              {people.isFetchingNextPage ? 'Loading...' : 'Load more'}
            </Chip>
          )}
        </>
      )}
      {people.isFetchNextPageError && (
        <SettingsQueryErrorState
          error={people.error}
          fallback='Could not load more people'
          isRetrying={people.isFetchingNextPage}
          onRetry={() => void people.fetchNextPage()}
          variant='inline'
        />
      )}
      {inviteOpen && (
        <OrganizationAccountInviteModal
          organizationId={organizationId}
          onClose={() => setInviteOpen(false)}
        />
      )}
      {revokingPerson && (
        <ChipConfirmModal
          open
          onOpenChange={(open) => {
            if (!open && !revoke.isPending) setRevokingPerson(null)
          }}
          title={`Revoke ${revokingPerson.email}`}
          text='This removes all accounts contributed by this person from organization workflows and Search. It does not remove their organization membership.'
          defaultAction='none'
          confirm={{
            label: 'Revoke',
            pendingLabel: 'Revoking…',
            pending: revoke.isPending,
            variant: 'destructive',
            onClick: () =>
              revoke.mutate(
                { organizationId, enrollmentId: revokingPerson.id },
                {
                  onSuccess: () => {
                    setRevokingPerson(null)
                    toast.success('Access revoked')
                  },
                }
              ),
          }}
        >
          <ChipModalError>{revoke.error?.message}</ChipModalError>
        </ChipConfirmModal>
      )}
    </SettingsPanel>
  )
}
