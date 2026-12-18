'use client'

import { AlertDialog } from '@sim/emcn/alert-dialog'
import { formatQuotedNameList } from '@sim/utils/string'
import { useMemberRemoval } from '@/app/(product)/_lib/data/members'
import { plural } from '@/app/(product)/_lib/shared/plural'
import styles from '@/app/(product)/o/[organizationId]/settings/_components/sections/members/members.module.css'

const MAX_LISTED_CREDENTIALS = 3

/** Leaving names nobody; removing someone else names them and whether they are external. */
export type RemovalTarget =
  | { userId: string; isSelf: true }
  | { userId: string; isSelf: false; name: string; isExternal: boolean }

interface RemoveMemberModalProps {
  /** One member, yourself leaving, or several members selected together. */
  targets: readonly RemovalTarget[] | null
  onClose: () => void
  /** After a partial failure, the members still to remove: the confirm stays open on them. */
  onRemaining: (targets: RemovalTarget[]) => void
}

function describeImpact(
  isSelf: boolean,
  credentials: readonly string[],
  checkFailed: boolean
): string | null {
  const who = isSelf ? 'you own' : 'they own'
  if (checkFailed)
    return `Failed to check which credentials ${who} will be affected — connected accounts backed by ${isSelf ? 'your' : 'their'} identity may stop working after removal.`
  if (credentials.length === 0) return null
  const subject = credentials.length === 1 ? 'A credential' : `${credentials.length} credentials`
  const pronoun = credentials.length === 1 ? 'it' : 'them'
  return `${subject} ${who} (${formatQuotedNameList([...credentials], MAX_LISTED_CREDENTIALS)}) will stop working in organization workspaces until another member reconnects ${pronoun}.`
}

function removalCopy(targets: readonly RemovalTarget[] | null) {
  if (targets && targets.length > 1)
    return {
      title: `Remove ${plural(targets.length, 'person', 'people')}`,
      confirmLabel: 'Remove',
      body: 'They lose access to everything in this organization',
    }
  const target = targets?.[0]
  if (target?.isSelf)
    return {
      title: 'Leave organization',
      confirmLabel: 'Leave organization',
      body: 'You lose access to everything in this organization',
    }
  if (target?.isExternal)
    return {
      title: `Remove ${target.name}`,
      confirmLabel: 'Remove',
      body: 'They leave every organization workspace and lose their workspace and credential access',
    }
  return {
    title: `Remove ${target?.name ?? 'member'}`,
    confirmLabel: 'Remove',
    body: 'They lose access to everything in this organization',
  }
}

/** Removal discloses what stops working first, holding the confirm until that check has answered. */
export function RemoveMemberModal({ targets, onClose, onRemaining }: RemoveMemberModalProps) {
  const removal = useMemberRemoval(targets, onRemaining)
  const copy = removalCopy(targets)
  const leaving = targets?.length === 1 && targets[0].isSelf
  const impact = describeImpact(leaving, removal.credentials, removal.checkFailed)
  return (
    <AlertDialog
      target={targets}
      onClose={onClose}
      title={copy.title}
      description={copy.body}
      confirmLabel={copy.confirmLabel}
      pendingLabel={leaving ? 'Leaving…' : 'Removing…'}
      confirmDisabled={removal.checking}
      onConfirm={removal.confirm}
    >
      {!removal.checking && impact && (
        <p className={styles.status} data-type='T043'>
          {impact}
        </p>
      )}
    </AlertDialog>
  )
}
