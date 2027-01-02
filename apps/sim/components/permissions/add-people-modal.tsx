'use client'

import { useCallback, useState } from 'react'
import { ChipModalField } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { useQueryClient } from '@tanstack/react-query'
import { useParams } from 'next/navigation'
import { ShareDialog, ShareDialogAddPeople, type ShareDialogKind } from '@/components/share-dialog'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import {
  existingAccessError,
  partitionSettledFailures,
  resolveAddEmail,
} from '@/lib/workspaces/sharing'
import { workspacePermissionsQueryOptions } from '@/hooks/queries/workspace'
import { MEMBER_ROLE_OPTIONS, type MemberRole } from './member-role-options'

const logger = createLogger('AddPeopleModal')

/** `title`, then the server's reason when it wrote one for people: `Couldn't add people. <reason>`. */
function withReason(title: string, error: unknown): string {
  const reason = getUserFacingErrorMessage(error, '')
  return reason ? `${title}. ${reason}` : title
}

export interface AddPeopleTarget {
  email: string
  userId: string
}

interface AddPeopleModalProps {
  open: boolean
  kind: Extract<ShareDialogKind, 'secret' | 'integration' | 'skill'>
  /** The shared resource's name. */
  name: string
  onOpenChange: (open: boolean) => void
  /** Lowercased emails that already have access — rejected as duplicates. */
  existingMemberEmails: Set<string>
  /** Grants one person the role; a rejection surfaces as a partial failure. */
  addMember: (target: AddPeopleTarget, role: MemberRole) => Promise<unknown>
  /**
   * Hides the Role field for resources without per-member roles (skills):
   * every add is a plain grant and `addMember` receives the default role.
   */
  hideRole?: boolean
}

/**
 * Share dialog for member-managed resources (credentials, skills):
 * grants existing workspace members access, optionally with a chosen role.
 * Each email is checked against current membership as it is typed, and against the workspace
 * roster on submit, which is read only then; each add is an idempotent upsert, and emails that
 * are not workspace members or failed to add stay in the field.
 */
export function AddPeopleModal({
  open,
  kind,
  name,
  onOpenChange,
  existingMemberEmails,
  addMember,
  hideRole = false,
}: AddPeopleModalProps) {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const queryClient = useQueryClient()

  const [emailsToAdd, setEmailsToAdd] = useState<string[]>([])
  const [roleToAdd, setRoleToAdd] = useState<MemberRole>('member')
  const [isAdding, setIsAdding] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const validateAddEmail = (email: string) => existingAccessError(email, existingMemberEmails)

  const handleClose = useCallback(() => {
    setEmailsToAdd([])
    setRoleToAdd('member')
    setSubmitError(null)
    onOpenChange(false)
  }, [onOpenChange])

  const handleAddPeople = async () => {
    if (emailsToAdd.length === 0 || isAdding) return
    setSubmitError(null)
    setIsAdding(true)
    try {
      const { users } = await queryClient.fetchQuery(workspacePermissionsQueryOptions(workspaceId))
      const workspaceUserIdByEmail = new Map(
        users.map((user) => [user.email.toLowerCase(), user.userId])
      )
      const targets: AddPeopleTarget[] = []
      const refused: string[] = []
      const errors: string[] = []
      for (const email of emailsToAdd) {
        const result = resolveAddEmail(email, { workspaceUserIdByEmail, existingMemberEmails })
        if ('userId' in result) targets.push({ email, userId: result.userId })
        else {
          refused.push(email)
          errors.push(result.error)
        }
      }

      const results = await Promise.allSettled(
        targets.map((target) => addMember(target, roleToAdd))
      )
      const failures = partitionSettledFailures(targets, results)
      if (refused.length === 0 && failures.length === 0) {
        handleClose()
        return
      }
      setEmailsToAdd([...refused, ...failures.map((target) => target.email)])
      if (failures.length > 0) {
        const firstError = results.find(
          (result): result is PromiseRejectedResult => result.status === 'rejected'
        )
        logger.error('Failed to add some members', firstError?.reason)
        errors.push(
          withReason(
            failures.length === targets.length
              ? "Couldn't add people"
              : `Couldn't add ${failures.length} of ${targets.length} people`,
            firstError?.reason
          )
        )
      }
      setSubmitError(errors.join(' '))
    } catch (error) {
      logger.error('Failed to look up workspace members', error)
      setSubmitError(withReason("Couldn't add people", error))
    } finally {
      setIsAdding(false)
    }
  }

  return (
    <ShareDialog
      open={open}
      onClose={handleClose}
      kind={kind}
      name={name}
      pending={isAdding}
      error={submitError}
      primaryAction={{
        label: isAdding ? 'Adding…' : 'Add',
        onClick: () => void handleAddPeople(),
        disabled: emailsToAdd.length === 0 || isAdding,
      }}
    >
      <ShareDialogAddPeople
        type='emails'
        required
        value={emailsToAdd}
        onChange={setEmailsToAdd}
        validate={validateAddEmail}
        disabled={isAdding}
      />
      {!hideRole && (
        <ChipModalField
          type='dropdown'
          title='Role'
          options={MEMBER_ROLE_OPTIONS}
          value={roleToAdd}
          placeholder='Select role'
          align='start'
          onChange={setRoleToAdd}
          disabled={isAdding}
        />
      )}
    </ShareDialog>
  )
}
