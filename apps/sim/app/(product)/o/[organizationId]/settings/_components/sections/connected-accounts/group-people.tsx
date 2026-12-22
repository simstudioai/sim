'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { Dialog } from '@sim/emcn/dialog'
import { LoadMoreFooter } from '@sim/emcn/scroll-area/load-more-footer'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice, StatusTag } from '@sim/emcn/status'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { RecipientField } from '@sim/emcn-platform/workspace-fields'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsHeaderActions } from '@/app/(product)/_components/settings-parts/settings-page'
import { FieldStack, SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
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

export function GroupPeople({ people, actions }: GroupPeopleProps) {
  const [search, setSearch] = useCredentialGroupPeopleSearch()
  const [invite, setInvite] = useState(false)
  const [revoking, setRevoking] = useState<CredentialGroupPerson>()
  const [recipients, setRecipients] = useState<{ address: string; invalid?: boolean }[]>([])
  const searching = search.trim().length > 0
  return (
    <SectionStack>
      <SettingsHeaderActions>
        <Button
          iconLeft='invite'
          onClick={() => {
            setRecipients([])
            setInvite(true)
          }}
        >
          Request connections
        </Button>
      </SettingsHeaderActions>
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
      ) : people.pending ? null : (
        <>
          <SettingsList
            title='Invited people'
            empty={searching ? 'No matching people' : 'No invited people yet'}
          >
            {people.rows.map((person) => (
              <ActivityRow
                key={person.id}
                density='comfortable'
                readOnly
                leading={<Avatar name={person.email} size='inline' />}
                title={person.email}
                detail={personDetail(person)}
                actions={
                  <>
                    <StatusTag
                      label={CREDENTIAL_GROUP_PERSON_STATUSES[person.status].label}
                      intent={CREDENTIAL_GROUP_PERSON_STATUSES[person.status].intent}
                    />
                    {person.status === 'revoked' ? (
                      <Button
                        iconLeft='I065'
                        onClick={() => void actions.reinvite(person.email.toLowerCase())}
                      >
                        Re-invite
                      </Button>
                    ) : (
                      <>
                        {person.remindable && (
                          <Button
                            iconLeft='I065'
                            onClick={() => void actions.resend(person.id, person.emailed)}
                          >
                            {person.emailed ? 'Send reminder' : 'Send email'}
                          </Button>
                        )}
                        <Button
                          iconLeft='I105'
                          variant='destructive'
                          onClick={() => setRevoking(person)}
                        >
                          Revoke
                        </Button>
                      </>
                    )}
                  </>
                }
              />
            ))}
          </SettingsList>
          {people.rows.length > 0 && people.loadMore && <LoadMoreFooter state={people.loadMore} />}
        </>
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
        description='This removes every account they contributed from organization workflows and Search. Their organization membership remains active'
        confirmLabel='Revoke'
        pendingLabel='Revoking…'
        onConfirm={(person) => actions.revoke(person.id)}
      />
    </SectionStack>
  )
}
