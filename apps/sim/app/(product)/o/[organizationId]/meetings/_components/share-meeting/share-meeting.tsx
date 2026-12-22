'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { Combobox } from '@sim/emcn/combobox'
import { Dialog } from '@sim/emcn/dialog'
import { useClipboard } from '@sim/emcn/feedback/use-clipboard'
import { Section } from '@sim/emcn/section'
import { useMeetingSharing } from '@/app/(product)/_lib/data/meetings'
import { type Meeting, meetingPaths } from '@/app/(product)/_lib/data/meetings-model'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

const PRIVATE_NOTES_WARNING =
  'People you add can read the summary, which may include points from your private notes'

interface ShareMeetingProps {
  organizationId: string
  meeting: Meeting
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * Shares a meeting with people in the organization, and lists who has it. A share whose email did
 * not send keeps the dialog open on that person's row, with Resend email and Copy link; it stays
 * mounted while closed, so the row is still there when it reopens.
 */
export function ShareMeeting({ organizationId, meeting, open, onOpenChange }: ShareMeetingProps) {
  const sharing = useMeetingSharing(organizationId, meeting, open)
  const meetingHref = meetingPaths(useSurfaceScope(), meeting.id).meeting
  const [selected, setSelected] = useState<string[]>([])
  const link = useClipboard()
  /** Whose row the link was last copied from, so only that row says Copied. */
  const [copiedFor, setCopiedFor] = useState<string | null>(null)
  const tooMany = selected.length > sharing.batchMax

  const close = () => {
    setSelected([])
    onOpenChange(false)
  }

  const copyLink = (userId: string) => {
    setCopiedFor(userId)
    void link.copy(`${window.location.origin}${meetingHref}`)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close()
      }}
      title='Share meeting'
      description={PRIVATE_NOTES_WARNING}
      confirmLabel='Share'
      confirmDisabled={selected.length === 0 || tooMany}
      onConfirm={async () => {
        const delivered = await sharing.add(selected)
        setSelected([])
        if (!delivered) return false
      }}
    >
      <Combobox
        multiple
        label='Add people'
        placeholder='Choose people in your organization'
        searchLabel='Search people'
        options={sharing.candidates.map(({ userId, name, email, image }) => ({
          value: userId,
          label: `${name} · ${email}`,
          leading: <Avatar name={name} src={image ?? undefined} decorative />,
        }))}
        value={selected}
        onValueChange={setSelected}
        disabled={sharing.loading}
        error={tooMany ? `Add up to ${sharing.batchMax} people at a time` : sharing.readError}
      />
      <Section label='People with access' empty='Only you'>
        {sharing.people.map((person) => {
          const emailFailed = sharing.emailFailedFor.has(person.userId)
          return (
            <ActivityRow
              key={person.userId}
              readOnly
              leading={<Avatar name={person.name} src={person.image ?? undefined} decorative />}
              title={person.name}
              detail={emailFailed ? 'Shared, but the email didn’t send' : person.email}
              actions={
                <>
                  {emailFailed && (
                    <>
                      <Button
                        iconLeft={link.copied && copiedFor === person.userId ? 'I072' : 'I006'}
                        size='sm'
                        onClick={() => copyLink(person.userId)}
                      >
                        {link.copied && copiedFor === person.userId ? 'Copied' : 'Copy link'}
                      </Button>
                      <Button
                        iconLeft='I065'
                        size='sm'
                        disabled={sharing.resendingId === person.userId}
                        onClick={() => sharing.resend(person.userId)}
                      >
                        {sharing.resendingId === person.userId ? 'Sending…' : 'Resend email'}
                      </Button>
                    </>
                  )}
                  <Button
                    iconLeft='I105'
                    variant='destructive'
                    size='sm'
                    aria-label={`Remove ${person.name}`}
                    disabled={sharing.removingId === person.userId}
                    onClick={() => sharing.remove(person.userId)}
                  >
                    {sharing.removingId === person.userId ? 'Removing…' : 'Remove'}
                  </Button>
                </>
              }
            />
          )
        })}
      </Section>
    </Dialog>
  )
}
