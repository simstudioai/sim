'use client'

import { type ReactNode, useState } from 'react'
import { Badge, ChipConfirmModal, EmptyLine, toast } from '@sim/emcn'
import { Mail, Plus, Send } from '@sim/emcn/icons'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { toastError } from '@/lib/api/client/error-toast'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type {
  CredentialGroup,
  CredentialGroupEnrollmentDetail,
} from '@/lib/api/contracts/credential-groups'
import { getCredentialGroupProviderService } from '@/lib/credential-groups/providers'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { MemberRow } from '@/app/workspace/[workspaceId]/settings/components/member-row'
import type { RowAction } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { OrganizationAccountInviteModal } from '@/ee/credential-groups/components/organization-account-invite-modal'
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
  /** The page's view tabs, drawn under its title. */
  tabs?: ReactNode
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

/**
 * The accounts a person has connected, as one caption line (`Slack, GitHub (2), Linear: needs
 * reconnect`). Revoked connections, and every connection of a revoked person, are left out.
 */
function describeConnections(person: CredentialGroupEnrollmentDetail): string | null {
  if (person.status === 'revoked') return null
  const accounts = [
    ...person.connections
      .filter((connection) => connection.status !== 'revoked')
      .map((connection) => ({
        name:
          connection.provider === 'gitlab'
            ? 'GitLab'
            : getCredentialGroupProviderService(connection.provider).name,
        count: connection.count,
        needsReconnect: connection.status === 'needs_reauth',
      })),
    ...person.mcpConnections
      .filter((connection) => connection.status !== 'revoked')
      .map((connection) => ({
        name: connection.name,
        count: connection.count,
        needsReconnect: connection.status === 'needs_reauth',
      })),
  ]
  if (accounts.length === 0) return null
  return accounts
    .map(({ name, count, needsReconnect }) => {
      const label = count > 1 ? `${name} (${count})` : name
      return needsReconnect ? `${label}: needs reconnect` : label
    })
    .join(', ')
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

/** A failed row action, in the settings toast form. */
function toastMutationError(title: string) {
  return (error: unknown) => toastError(title, error)
}

export function OrganizationAccountPeople({
  organizationId,
  tabs,
}: OrganizationAccountPeopleProps) {
  const resend = useResendOrganizationAccountInvitation()
  const reinvite = useInviteOrganizationAccountPeople()
  const revoke = useRevokeOrganizationAccountEnrollment()
  const group = useOrganizationAccounts(organizationId).data?.credentialGroup
  const [peopleSearch, setPeopleSearch] = useOrganizationAccountPeopleSearch()
  const search = useDebounce(peopleSearch.trim(), SEARCH_DEBOUNCE_MS)
  const people = useOrganizationAccountPeople(organizationId, search)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [revokingPerson, setRevokingPerson] = useState<{ id: string; email: string } | null>(null)
  const pending = resend.isPending || reinvite.isPending || revoke.isPending
  const peopleBlocked = isBlockingQueryError(people)
  const peopleData = peopleBlocked ? undefined : people.data
  const enrollments = peopleData?.pages.flatMap((page) => page.enrollments) ?? []
  return (
    <SettingsPanel
      tabs={tabs}
      search={{ value: peopleSearch, onChange: setPeopleSearch, placeholder: 'Search people…' }}
      actions={
        peopleData
          ? [
              {
                label: 'Request connections',
                icon: Plus,
                variant: 'primary',
                disabled: pending,
                onSelect: () => setInviteOpen(true),
              },
            ]
          : []
      }
    >
      {people.error && (peopleBlocked || !people.isFetchNextPageError) && (
        <QueryLoadError query={people} fallback="Couldn't load people" />
      )}
      {peopleData && (
        <>
          {search && enrollments.length === 0 && !people.hasNextPage ? (
            <EmptyLine>No matching people</EmptyLine>
          ) : (
            <SettingsList empty='No connection requests yet'>
              {enrollments.map((person) => {
                const personStatus = getPersonStatus(person)
                const status = PERSON_STATUS_BADGES[personStatus]
                const remindable =
                  personStatus === 'needs_reconnect' || lacksConnection(person, group)
                const actions: RowAction[] =
                  personStatus === 'revoked'
                    ? [
                        {
                          label: 'Re-invite',
                          icon: Send,
                          primary: true,
                          disabled: pending,
                          onSelect: () =>
                            reinvite.mutate(
                              { organizationId, emails: [person.email] },
                              {
                                onSuccess: ({ results: [result] }) => {
                                  if (result && !result.success)
                                    toast.error("Couldn't send invitation", {
                                      description: result.error,
                                    })
                                  else toast.success('Invitation sent')
                                },
                                onError: toastMutationError("Couldn't send invitation"),
                              }
                            ),
                        },
                      ]
                    : [
                        deleteAction(
                          () => setRevokingPerson({ id: person.id, email: person.email }),
                          { label: 'Revoke', disabled: pending }
                        ),
                        ...(remindable
                          ? [
                              {
                                label: person.sentAt ? 'Send reminder' : 'Send email',
                                icon: Mail,
                                primary: true,
                                disabled: pending,
                                onSelect: () =>
                                  resend.mutate(
                                    { organizationId, enrollmentId: person.id },
                                    {
                                      onSuccess: () =>
                                        toast.success(
                                          person.sentAt ? 'Reminder sent' : 'Email sent'
                                        ),
                                      onError: toastMutationError("Couldn't send email"),
                                    }
                                  ),
                              },
                            ]
                          : []),
                      ]
                return (
                  <MemberRow
                    key={person.id}
                    email={person.email}
                    status={describeConnections(person)}
                    badges={
                      <>
                        {person.requestedByWorkflow && <Badge>Requested by workflow</Badge>}
                        <Badge variant={status.variant} dot>
                          {status.label}
                        </Badge>
                      </>
                    }
                    actions={actions}
                  />
                )
              })}
            </SettingsList>
          )}
          <SettingsListPagination
            hasNextPage={people.hasNextPage}
            isFetchingNextPage={people.isFetchingNextPage}
            isFetchNextPageError={people.isFetchNextPageError}
            error={people.error}
            fetchNextPage={people.fetchNextPage}
            fallback="Couldn't load more people"
          />
        </>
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
            if (!open) setRevokingPerson(null)
          }}
          title={`Revoke ${revokingPerson.email}`}
          text='This removes all accounts contributed by this person from organization workflows and Search. It does not remove their organization membership'
          defaultAction='none'
          confirm={{
            label: 'Revoke',
            pendingLabel: 'Revoking…',
            onClick: async () => {
              await revoke.mutateAsync({ organizationId, enrollmentId: revokingPerson.id })
              toast.success('Access revoked')
            },
          }}
        />
      )}
    </SettingsPanel>
  )
}
