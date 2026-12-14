'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { Dialog } from '@sim/emcn/dialog'
import { EmptyState } from '@sim/emcn/empty-state'
import { Menu } from '@sim/emcn/menu'
import { LoadMoreFooter } from '@sim/emcn/scroll-area/load-more-footer'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice, StatusTag } from '@sim/emcn/status'
import { RecipientField } from '@sim/emcn-platform/workspace-fields'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import {
  ActionRow,
  FieldStack,
  SectionStack,
} from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  SettingsRow,
  SettingsSurface,
} from '@/app/(product)/_components/settings-parts/settings-section'
import type { CredentialGroupActions } from '@/app/(product)/_lib/data/credential-group-actions'
import { useCredentialGroupPeopleSearch } from '@/app/(product)/_lib/data/credential-group-people'
import {
  CREDENTIAL_GROUP_PERSON_STATUSES,
  type CredentialGroupPeople,
  type CredentialGroupPerson,
} from '@/app/(product)/_lib/data/models/connected-accounts'

function personDetail(person: CredentialGroupPerson): string | undefined {
  const parts = [
    ...(person.requestedByWorkflow ? ['Requested by workflow'] : []),
    ...person.accounts,
  ]
  return parts.length ? parts.join(', ') : undefined
}

interface GroupPeopleProps {
  /** The rows its source has paged in, already matching the search. */
  people: CredentialGroupPeople
  actions: CredentialGroupActions
}

/** The tab names the list, so the rows sit in a surface without a heading of their own. */
export function GroupPeople({ people, actions }: GroupPeopleProps) {
  const [search, setSearch] = useCredentialGroupPeopleSearch()
  const [invite, setInvite] = useState(false)
  const [revoking, setRevoking] = useState<CredentialGroupPerson>()
  const [recipients, setRecipients] = useState<{ address: string; invalid?: boolean }[]>([])
  const searching = search.trim().length > 0
  const requestConnections = (
    <Button
      size='sm'
      onClick={() => {
        setRecipients([])
        setInvite(true)
      }}
    >
      Request connections
    </Button>
  )
  return (
    <SectionStack>
      {(people.rows.length > 0 || searching) && (
        <ControlBar
          search={
            <SearchField
              variant='quiet'
              label='Search people'
              placeholder='Search people…'
              value={search}
              onValueChange={(value) => void setSearch(value)}
            />
          }
        />
      )}
      {people.failure ? (
        <FailureNotice message={people.failure.message} onRetry={people.failure.retry} />
      ) : people.pending ? null : people.rows.length === 0 ? (
        searching ? (
          <EmptyState title='No matching people' />
        ) : (
          <EmptyState
            title='No people invited yet'
            description='Ask people to connect their accounts to this pool'
            action={requestConnections}
          />
        )
      ) : (
        <SettingsSurface>
          {people.rows.map((person) => {
            const status = CREDENTIAL_GROUP_PERSON_STATUSES[person.status]
            const revoked = person.status === 'revoked'
            return (
              <SettingsRow
                key={person.id}
                label={person.email}
                leading={<Avatar name={person.email} size='inline' />}
                description={personDetail(person)}
              >
                <ActionRow>
                  <StatusTag label={status.label} intent={status.intent} />
                  <Menu
                    icon='I108'
                    label={`${person.email} actions`}
                    actions={
                      revoked
                        ? [
                            {
                              id: 'reinvite',
                              label: 'Re-invite',
                              onSelect: () => void actions.reinvite(person.email.toLowerCase()),
                            },
                          ]
                        : [
                            ...(person.remindable
                              ? [
                                  {
                                    id: 'remind',
                                    label: person.emailed ? 'Send reminder' : 'Send email',
                                    onSelect: () => void actions.resend(person.id, person.emailed),
                                  },
                                ]
                              : []),
                            {
                              id: 'revoke',
                              label: 'Revoke',
                              destructive: true,
                              separatorBefore: person.remindable,
                              onSelect: () => setRevoking(person),
                            },
                          ]
                    }
                  />
                </ActionRow>
              </SettingsRow>
            )
          })}
          {people.loadMore && <LoadMoreFooter state={people.loadMore} />}
          <SettingsRow
            label='Request account connections'
            description='Ask people to connect their accounts to this pool'
          >
            {requestConnections}
          </SettingsRow>
        </SettingsSurface>
      )}
      <Dialog
        open={invite}
        onOpenChange={setInvite}
        title='Request account connections'
        confirmLabel='Send requests'
        confirmDisabled={!recipients.some((item) => !item.invalid)}
        onConfirm={async () => {
          // The valid addresses go out and an invalid one stays to be corrected.
          const invalid = recipients.filter((item) => item.invalid)
          const failure = await actions.invite([
            ...new Set(
              recipients.filter((item) => !item.invalid).map((item) => item.address.toLowerCase())
            ),
          ])
          if (failure) {
            setRecipients([...failure.failed.map((address) => ({ address })), ...invalid])
            throw new Error(failure.notice)
          }
          if (!invalid.length) return
          setRecipients(invalid)
          return false
        }}
      >
        <FieldStack>
          <RecipientField
            label='Emails'
            placeholder='name@company.com'
            recipients={recipients}
            onRecipientsChange={setRecipients}
            submitsWithInvalid
          />
        </FieldStack>
      </Dialog>
      <AlertDialog
        target={revoking}
        onClose={() => setRevoking(undefined)}
        title={({ email }) => `Revoke ${email}`}
        description='This removes every account they contributed from organization workflows and Search. Their organization membership remains active.'
        confirmLabel='Revoke'
        pendingLabel='Revoking…'
        onConfirm={(person) => actions.revoke(person.id)}
      />
    </SectionStack>
  )
}
