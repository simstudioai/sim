'use client'

import { useState } from 'react'
import { toast } from '@sim/emcn'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { InviteDialog } from '@/app/workspace/[workspaceId]/components/invite-modal/invite-dialog'
import { useInviteOrganizationAccountPeople } from '@/hooks/queries/organization-accounts'

interface OrganizationAccountInviteModalProps {
  organizationId: string
  onClose: () => void
}

export function OrganizationAccountInviteModal({
  organizationId,
  onClose,
}: OrganizationAccountInviteModalProps) {
  const invite = useInviteOrganizationAccountPeople()
  const [emails, setEmails] = useState<string[]>([])
  const [deliveryError, setDeliveryError] = useState<string | null>(null)
  const canSubmit = !invite.isPending

  const handleEmailsChange = (next: string[]) => {
    setEmails(next)
    setDeliveryError(null)
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (invite.isPending) return
    if (!nextOpen) onClose()
  }

  const handleSubmit = async (toSend: string[]) => {
    if (!canSubmit || toSend.length === 0) return
    setDeliveryError(null)
    try {
      const result = await invite.mutateAsync({
        organizationId,
        emails: toSend,
      })
      const failures = result.results.filter((item) => !item.success)
      if (failures.length === 0) {
        toast.success(
          result.sentCount === 1
            ? 'Connection request sent'
            : `${result.sentCount} connection requests sent`
        )
        handleOpenChange(false)
        return
      }

      setEmails(failures.map((item) => item.email))
      setDeliveryError(
        result.sentCount > 0
          ? `${result.sentCount} sent. ${failures.length} failed: ${failures.map((item) => item.email).join(', ')}`
          : `No requests were sent: ${failures.map((item) => `${item.email} (${item.error})`).join(', ')}`
      )
    } catch {
      return
    }
  }

  return (
    <InviteDialog
      open
      onOpenChange={handleOpenChange}
      title='Request account connections'
      emails={emails}
      onEmailsChange={handleEmailsChange}
      error={
        deliveryError ??
        (invite.error
          ? getUserFacingErrorMessage(invite.error, "Couldn't send requests. Try again")
          : null)
      }
      pending={invite.isPending}
      canSubmit={canSubmit}
      submitLabel='Send requests'
      onSubmit={handleSubmit}
    />
  )
}
