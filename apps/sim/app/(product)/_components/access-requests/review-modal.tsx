'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { Collapsible } from '@sim/emcn/collapsible'
import { Dialog } from '@sim/emcn/dialog'
import { SelectField, TextAreaField, TextField } from '@sim/emcn/field'
import { DetailsField } from '@sim/emcn/field/details-field'
import { PropertyList } from '@sim/emcn/property-list'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import { toast } from '@/lib/toast/sink'
import styles from '@/app/(product)/_components/access-requests/access-requests.module.css'
import { useRequestReview } from '@/app/(product)/_lib/data/requests'
import type { WorkspacePermission } from '@/app/(product)/_lib/shared/members'

interface ReviewModalProps {
  organizationId: string
  requestId: string
  onClose: () => void
}

/**
 * Reviews one request. Apply sends the fingerprint of this preview, and a failed apply refreshes
 * the preview, so an admin never approves a policy they did not just read.
 */
export function ReviewModal({ organizationId, requestId, onClose }: ReviewModalProps) {
  const review = useRequestReview(organizationId, requestId)
  const [declining, setDeclining] = useState(false)
  const [decisionReason, setDecisionReason] = useState('')
  const [newLimit, setNewLimit] = useState('')
  const [permission, setPermission] = useState<WorkspacePermission | null>(null)
  const { model } = review
  const parsedLimit = Number(newLimit)
  const canApply =
    Boolean(model?.canApply) && (!model?.usageLimit || review.isValidLimit(parsedLimit))
  const pending = Boolean(model?.pending)
  const label = !pending
    ? 'Done'
    : declining
      ? 'Decline request'
      : model?.usageLimit
        ? 'Increase limit'
        : model?.membership
          ? 'Add to workspace'
          : model?.alreadyAvailable
            ? 'Mark fulfilled'
            : 'Apply group change'
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={model?.title ?? 'Review access request'}
      confirmLabel={label}
      destructive={pending && declining}
      confirmDisabled={
        pending && (review.fetching || (declining ? !decisionReason.trim() : !canApply))
      }
      onConfirm={
        pending
          ? async () => {
              toast.success(
                declining
                  ? await review.decline(decisionReason)
                  : await review.apply(model?.usageLimit ? parsedLimit : null, permission)
              )
            }
          : undefined
      }
    >
      {review.loadError && (
        <FailureNotice
          title='Unable to load preview'
          message={review.loadError.message}
          onRetry={review.retry}
        />
      )}
      {model && (
        <>
          <DetailsField label='Requested by'>
            {model.requesterName
              ? `${model.requesterName} · ${model.requesterEmail}`
              : model.requesterEmail}
          </DetailsField>
          {model.filedBy && <DetailsField label='Filed by'>{model.filedBy}</DetailsField>}
          {model.reason && <DetailsField label='Reason'>{model.reason}</DetailsField>}
          {model.decided && model.permission && (
            <>
              {model.changes.length > 0 && (
                <DetailsField label='Permission group'>{model.groupName}</DetailsField>
              )}
              {pending && model.alreadyAvailable && (
                <DetailsField label='Current access'>
                  This access is already available.
                </DetailsField>
              )}
              {model.changes.length > 0 && (
                <>
                  <ul className={styles.changes}>
                    {model.changes.map((change) => (
                      <li key={change.key} data-type='T043'>
                        <span className={styles.changeLabel}>{change.label}: </span>
                        {change.summary}
                      </li>
                    ))}
                  </ul>
                  <Collapsible label='Change details'>
                    <div className={styles.changeDetails}>
                      {model.workspaces && (
                        <DetailsField label='Workspaces'>{model.workspaces}</DetailsField>
                      )}
                      {model.changes.map((change) => (
                        <PropertyList
                          key={change.key}
                          title={change.label}
                          properties={[
                            { id: 'before', label: 'Before', kind: 'text', value: change.before },
                            { id: 'after', label: 'After', kind: 'text', value: change.after },
                          ]}
                        />
                      ))}
                    </div>
                  </Collapsible>
                </>
              )}
            </>
          )}
          {model.decided && model.usageLimit && (
            <>
              <DetailsField
                label={
                  model.fulfilled ? 'Previous member credit limit' : 'Current member credit limit'
                }
              >
                {model.currentLimit ?? 'No member limit'}
              </DetailsField>
              {model.fulfilled && model.newLimit !== null && (
                <DetailsField label='New member credit limit'>{model.newLimit}</DetailsField>
              )}
              {pending && !declining && (
                <TextField
                  placeholder='Enter a credit limit'
                  label='New member credit limit'
                  inputMode='numeric'
                  value={newLimit}
                  onChange={setNewLimit}
                  error={
                    newLimit.trim() && !review.isValidLimit(parsedLimit)
                      ? 'Enter a whole number above the current limit.'
                      : undefined
                  }
                />
              )}
            </>
          )}
          {model.decided && model.membership && (
            <>
              <DetailsField label='Workspace'>{model.membership.workspaceName}</DetailsField>
              <DetailsField label={model.fulfilled ? 'Previous permission' : 'Current permission'}>
                {model.membership.currentPermission}
              </DetailsField>
              {pending && !declining ? (
                <SelectField
                  label='Permission'
                  value={permission ?? model.membership.requestedPermission}
                  onValueChange={setPermission}
                  options={model.membership.permissionOptions}
                />
              ) : (
                <DetailsField label='Permission'>{model.membership.grantedPermission}</DetailsField>
              )}
            </>
          )}
          {pending && model.unavailableReason && (
            <InlineNotice intent='warning' message={model.unavailableReason} />
          )}
          {model.decision && <DetailsField label='Decision'>{model.decision}</DetailsField>}
          {pending && declining && (
            <TextAreaField
              placeholder='Explain why this request was declined'
              label='Reason for declining'
              required
              maxLength={1000}
              value={decisionReason}
              onChange={setDecisionReason}
            />
          )}
          {pending && (
            <div>
              <Button
                variant={declining ? undefined : 'destructive'}
                size='sm'
                onClick={() => setDeclining(!declining)}
              >
                {declining ? 'Back to approval' : 'Decline instead'}
              </Button>
            </div>
          )}
        </>
      )}
    </Dialog>
  )
}
