'use client'

import { useCallback, useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryClient } from '@tanstack/react-query'
import { useParams } from 'next/navigation'
import {
  existingAccessError,
  partitionSettledFailures,
  resolveAddEmail,
} from '@/lib/workspaces/sharing'
import { workspacePermissionsQueryOptions } from '@/hooks/queries/workspace'
import { MEMBER_ROLE_OPTIONS, type MemberRole } from './member-role-options'

const logger = createLogger('AddPeopleModal')

export interface AddPeopleTarget {
  email: string
  userId: string
}

interface AddPeopleModalProps {
  open: boolean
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
 * Shared "Add people" modal for member-managed resources (credentials, skills):
 * grants existing workspace members access, optionally with a chosen role.
 * Each email is checked against current membership as it is typed, and against the workspace
 * roster on submit, which is read only then; each add is an idempotent upsert, and emails that
 * are not workspace members or failed to add stay in the field.
 */
export function AddPeopleModal({
  open,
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
        const reason = getErrorMessage(firstError?.reason, 'Try again in a moment.')
        errors.push(
          failures.length === targets.length
            ? `Failed to add people. ${reason}`
            : `Failed to add ${failures.length} of ${targets.length} people. ${reason}`
        )
      }
      setSubmitError(errors.join(' '))
    } catch (error) {
      logger.error('Failed to look up workspace members', error)
      setSubmitError(`Failed to add people. ${getErrorMessage(error, 'Try again in a moment.')}`)
    } finally {
      setIsAdding(false)
    }
  }

  return (
    <ChipModal
      open={open}
      onOpenChange={(next) => {
        if (!next) handleClose()
      }}
      srTitle='Add people'
    >
      <ChipModalHeader onClose={handleClose}>Add people</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='emails'
          title='Emails'
          value={emailsToAdd}
          onChange={setEmailsToAdd}
          validate={validateAddEmail}
          placeholder='Enter emails'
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
            onChange={(role) => setRoleToAdd(role as MemberRole)}
            disabled={isAdding}
          />
        )}
        <ChipModalError>{submitError}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={handleClose}
        primaryAction={{
          label: isAdding ? 'Adding...' : 'Add',
          onClick: handleAddPeople,
          disabled: emailsToAdd.length === 0 || isAdding,
        }}
      />
    </ChipModal>
  )
}
