'use client'

import { useState } from 'react'
import { Avatar, Badge, Chip, ChipConfirmModal, ChipModalError, toast } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import type {
  CredentialGroup,
  CredentialGroupEnrollmentDetail,
} from '@/lib/api/contracts/credential-groups'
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
  useInviteOrganizationAccountPeople,
  useOrganizationAccountPeople,
  useOrganizationAccounts,
  useResendOrganizationAccountInvitation,
  useRevokeOrganizationAccountEnrollment,
} from '@/hooks/queries/organization-accounts'
import { useDebounce } from '@/hooks/use-debounce'
import { useOrganizationAccountPeopleSearch } from '@/hooks/use-organization-account-people-search'

interface OrganizationAccountPeopleProps {
  organizationId: string
}

const PERSON_STATUS_BADGES = {
  revoked: { label: 'Revoked', variant: 'gray' },
  delivery_failed: { label: 'Email failed', variant: 'red' },
  needs_reconnect: { label: 'Needs reconnect', variant: 'amber' },
  connected: { label: 'Connected', variant: 'green' },
  not_connected: { label: 'Not connected', variant: 'gray' },
  expired: { label: 'Expired', variant: 'orange' },
  requested: { label: 'Requested', variant: 'blue' },
  invited: { label: 'Invited', variant: 'blue' },
} as const

type PersonStatus = keyof typeof PERSON_STATUS_BADGES

/**
 * Collapses an enrollment and its connections into the one status an admin
 * acts on. A failed email matters only until the person accepts the request.
 * A broken connection outranks a working one so it is never hidden.
 * Once the person accepted (the enrollment is bound or has progressed), it is
 * Not connected until an account is. A request nobody accepted is Expired past
 * its expiry (the same `expired` the connect page refuses on), Invited once Sim
 * emailed it, Requested when only a workflow asked, and Not connected otherwise.
 */
function getPersonStatus(person: CredentialGroupEnrollmentDetail): PersonStatus {
  if (person.status === 'revoked') return 'revoked'
  if (person.status === 'delivery_failed' && !person.bound) return 'delivery_failed'
  const connections = [...person.connections, ...person.mcpConnections]
  if (connections.some((connection) => connection.status === 'needs_reauth')) {
    return 'needs_reconnect'
  }
  if (connections.some((connection) => connection.status === 'active')) return 'connected'
  if (person.status === 'in_progress' || person.status === 'completed' || person.bound) {
    return 'not_connected'
  }
  if (person.expired) return 'expired'
  if (person.sentAt) return 'invited'
  return person.requestedByWorkflow ? 'requested' : 'not_connected'
}

/** Whether some account the group collects is still missing for this person. */
function lacksConnection(
  person: CredentialGroupEnrollmentDetail,
  group: Pick<CredentialGroup, 'options' | 'mcpServers'> | null | undefined
): boolean {
  if (!group) return true
  const connected = new Set(
    person.connections
      .filter((connection) => connection.status === 'active')
      .map((connection) => connection.provider)
  )
  const connectedServers = new Set(
    person.mcpConnections
      .filter((connection) => connection.status === 'active')
      .map((connection) => connection.mcpServerId)
  )
  return (
    group.options.some((option) => option.status === 'active' && !connected.has(option.provider)) ||
    group.mcpServers.some((server) => server.enabled && !connectedServers.has(server.id))
  )
}

export function OrganizationAccountPeople({ organizationId }: OrganizationAccountPeopleProps) {
  const resend = useResendOrganizationAccountInvitation()
  const reinvite = useInviteOrganizationAccountPeople()
  const revoke = useRevokeOrganizationAccountEnrollment()
  const group = useOrganizationAccounts(organizationId).data?.credentialGroup
  const [peopleSearch, setPeopleSearch] = useOrganizationAccountPeopleSearch()
  const search = useDebounce(peopleSearch.trim(), SEARCH_DEBOUNCE_MS)
  const people = useOrganizationAccountPeople(organizationId, search)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [revokingPerson, setRevokingPerson] = useState<{ id: string; email: string } | null>(null)
  const error = resend.error ?? reinvite.error
  const pending = resend.isPending || reinvite.isPending || revoke.isPending
  const enrollments = people.data?.pages.flatMap((page) => page.enrollments) ?? []
  return (
    <SettingsPanel
      search={{ value: peopleSearch, onChange: setPeopleSearch, placeholder: 'Search people…' }}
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
      {people.isPending && <SettingsEmptyState variant='inline'>Loading…</SettingsEmptyState>}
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
              {search ? 'No people match your search' : 'No connection requests yet'}
            </SettingsEmptyState>
          ) : (
            <div className={RESOURCE_LIST_STACK}>
              {enrollments.map((person) => {
                const personStatus = getPersonStatus(person)
                const status = PERSON_STATUS_BADGES[personStatus]
                const remindable =
                  personStatus === 'needs_reconnect' || lacksConnection(person, group)
                return (
                  <SettingsResourceRow
                    key={person.id}
                    icon={<Avatar size='xs' name={person.email} aria-hidden />}
                    iconVariant='custom'
                    title={person.email}
                    description={<OrganizationPersonConnections person={person} />}
                    badge={
                      <>
                        {person.requestedByWorkflow && (
                          <Badge variant='gray-secondary' size='sm'>
                            Requested by workflow
                          </Badge>
                        )}
                        <Badge variant={status.variant} size='sm' dot>
                          {status.label}
                        </Badge>
                      </>
                    }
                    trailing={
                      <RowActionsMenu
                        label={`${person.email} actions`}
                        actions={
                          personStatus === 'revoked'
                            ? [
                                {
                                  label: 'Re-invite',
                                  disabled: pending,
                                  onSelect: () =>
                                    reinvite.mutate(
                                      { organizationId, emails: [person.email] },
                                      {
                                        onSuccess: ({ results: [result] }) => {
                                          if (result && !result.success) toast.error(result.error)
                                          else toast.success('Invitation sent')
                                        },
                                      }
                                    ),
                                },
                              ]
                            : [
                                ...(remindable
                                  ? [
                                      {
                                        label: person.sentAt ? 'Send reminder' : 'Send email',
                                        disabled: pending,
                                        onSelect: () =>
                                          resend.mutate(
                                            { organizationId, enrollmentId: person.id },
                                            {
                                              onSuccess: () =>
                                                toast.success(
                                                  person.sentAt ? 'Reminder sent' : 'Email sent'
                                                ),
                                            }
                                          ),
                                      },
                                    ]
                                  : []),
                                {
                                  label: 'Revoke',
                                  destructive: true,
                                  disabled: pending,
                                  onSelect: () => {
                                    revoke.reset()
                                    setRevokingPerson({ id: person.id, email: person.email })
                                  },
                                },
                              ]
                        }
                      />
                    }
                  />
                )
              })}
            </div>
          )}
          {people.hasNextPage && !people.isFetchNextPageError && (
            <Chip disabled={people.isFetchingNextPage} onClick={() => void people.fetchNextPage()}>
              {people.isFetchingNextPage ? 'Loading…' : 'Load more'}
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
