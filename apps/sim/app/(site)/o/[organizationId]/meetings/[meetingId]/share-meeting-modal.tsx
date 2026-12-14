'use client'

import { useState } from 'react'
import {
  Avatar,
  Chip,
  ChipCombobox,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  OverflowText,
  toast,
  writeTextToClipboard,
} from '@sim/emcn-legacy'
import { createLogger } from '@sim/logger'
import type { ContractJsonResponse } from '@/lib/api/contracts'
import type { listMeetingSharesContract } from '@/lib/api/contracts/meeting-shares'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { MEETING_SHARE_BATCH_MAX } from '@/lib/meetings/constants'
import { organizationRoutes } from '@/lib/navigation/paths'
import {
  useMeetingShares,
  useResendMeetingShareEmail,
  useShareMeeting,
  useUnshareMeeting,
} from '@/hooks/queries/meetings'
import { useOrganizationRoster } from '@/hooks/queries/organization'

const logger = createLogger('ShareMeeting')

type SharedPerson = ContractJsonResponse<typeof listMeetingSharesContract>['people'][number]

interface SharedPersonRowProps {
  organizationId: string
  meetingId: string
  person: SharedPerson
  emailFailed: boolean
  onEmailSent: () => void
}

function SharedPersonRow({
  organizationId,
  meetingId,
  person,
  emailFailed,
  onEmailSent,
}: SharedPersonRowProps) {
  const unshare = useUnshareMeeting(organizationId, meetingId)
  const resend = useResendMeetingShareEmail(organizationId, meetingId)

  const resendEmail = () =>
    resend.mutate(person.userId, {
      onSuccess: ({ sent }) => {
        if (sent) onEmailSent()
        else toast.error("The email didn't send")
      },
      onError: (error) => toast.error(error.message),
    })

  const copyLink = async () => {
    try {
      await writeTextToClipboard(
        `${window.location.origin}${organizationRoutes(organizationId).meeting(meetingId)}`
      )
      toast.success('Link copied')
    } catch (error) {
      logger.error('Failed to copy meeting link', { error })
      toast.error('Unable to copy link')
    }
  }

  return (
    <li className='flex flex-col gap-1'>
      <div className='flex items-center gap-2.5'>
        <Avatar size='xs' name={person.name} src={person.image} aria-hidden />
        <div className='flex min-w-0 flex-1 flex-col'>
          <OverflowText label={person.name} className='text-[var(--text-body)] text-sm' />
          <OverflowText label={person.email} className='text-[var(--text-muted)] text-caption' />
        </div>
        <Chip
          disabled={unshare.isPending}
          aria-label={`Remove ${person.name}`}
          onClick={() =>
            unshare.mutate(person.userId, { onError: (error) => toast.error(error.message) })
          }
        >
          {unshare.isPending ? 'Removing...' : 'Remove'}
        </Chip>
      </div>
      {emailFailed && (
        <div role='status' className='flex flex-wrap items-center gap-1 pl-6'>
          <p className='mr-auto text-[var(--text-error)] text-caption'>
            Shared, but the email didn't send
          </p>
          <div className='flex gap-1'>
            <Chip disabled={resend.isPending} onClick={resendEmail}>
              {resend.isPending ? 'Sending...' : 'Resend email'}
            </Chip>
            <Chip onClick={() => void copyLink()}>Copy link</Chip>
          </div>
        </div>
      )}
    </li>
  )
}

interface ShareMeetingModalProps {
  organizationId: string
  meeting: Meeting
  open: boolean
  onClose: () => void
}

/** Stays mounted while closed, so an email that failed is still offered again when it reopens. */
export function ShareMeetingModal({
  organizationId,
  meeting,
  open,
  onClose,
}: ShareMeetingModalProps) {
  const roster = useOrganizationRoster(open ? organizationId : null)
  const shares = useMeetingShares(organizationId, meeting.id, open)
  const share = useShareMeeting(organizationId, meeting.id)
  const [selected, setSelected] = useState<string[]>([])
  const [emailFailedFor, setEmailFailedFor] = useState<ReadonlySet<string>>(new Set())

  const people = shares.data ?? []
  const hasAccess = new Set([meeting.owner.id, ...people.map(({ userId }) => userId)])
  const candidates = (roster.data?.members ?? []).filter(
    ({ userId, suspendedAt }) => !suspendedAt && !hasAccess.has(userId)
  )
  const selectedNames = candidates
    .filter(({ userId }) => selected.includes(userId))
    .map(({ name }) => name)
    .join(', ')

  const tooMany = selected.length > MEETING_SHARE_BATCH_MAX

  const close = () => {
    setSelected([])
    share.reset()
    onClose()
  }

  const add = () =>
    share.mutate(selected, {
      onSuccess: ({ emailFailedFor: failed }) => {
        setSelected([])
        setEmailFailedFor((current) => {
          const next = new Set(current)
          for (const userId of selected) next.delete(userId)
          for (const userId of failed) next.add(userId)
          return next
        })
        if (failed.length === 0) toast.success('Meeting shared')
      },
    })

  const markSent = (userId: string) =>
    setEmailFailedFor((current) => {
      const next = new Set(current)
      next.delete(userId)
      return next
    })

  const title = `Share “${meeting.title}”`
  return (
    <ChipModal
      open={open}
      onOpenChange={(next) => !next && close()}
      dismissDisabled={share.isPending}
      srTitle={title}
    >
      <ChipModalHeader onClose={close}>{title}</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='custom'
          title='Add people'
          submitOnEnter={false}
          error={tooMany && `You can add up to ${MEETING_SHARE_BATCH_MAX} people at a time.`}
          hint='The summary may include points from your private notes.'
        >
          {() => (
            <ChipCombobox
              aria-label='Add people'
              multiSelect
              searchable
              options={candidates.map(({ userId, name, email, image }) => ({
                value: userId,
                label: `${name} · ${email}`,
                iconElement: <Avatar size='xs' name={name} src={image} aria-hidden />,
              }))}
              multiSelectValues={selected}
              onMultiSelectChange={(next) => {
                setSelected(next)
                if (share.isError) share.reset()
              }}
              overlayContent={selectedNames || undefined}
              overlayLabel={selectedNames || undefined}
              placeholder='Add people in your organization'
              searchPlaceholder='Search people...'
              emptyMessage='No one to add'
              isLoading={roster.isLoading || shares.isLoading}
              error={roster.error?.message}
              disabled={share.isPending}
              className='w-full'
            />
          )}
        </ChipModalField>
        {people.length > 0 && (
          <ChipModalField type='custom' title='People with access'>
            <ul className='flex flex-col gap-2'>
              {people.map((person) => (
                <SharedPersonRow
                  key={person.userId}
                  organizationId={organizationId}
                  meetingId={meeting.id}
                  person={person}
                  emailFailed={emailFailedFor.has(person.userId)}
                  onEmailSent={() => markSent(person.userId)}
                />
              ))}
            </ul>
          </ChipModalField>
        )}
        <ChipModalError>{share.error?.message ?? shares.error?.message}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={close}
        cancelLabel='Done'
        primaryAction={{
          label: share.isPending ? 'Sharing...' : 'Share',
          disabled: selected.length === 0 || tooMany || share.isPending,
          onClick: add,
        }}
      />
    </ChipModal>
  )
}
