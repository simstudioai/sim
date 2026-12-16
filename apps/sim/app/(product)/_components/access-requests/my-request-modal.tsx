'use client'

import { Dialog } from '@sim/emcn/dialog'
import { DetailsField } from '@sim/emcn/field/details-field'
import { FailureNotice, StatusTag } from '@sim/emcn/status'
import { toast } from '@/lib/toast/sink'
import { type RequestScope, useRequestDetails } from '@/app/(product)/_lib/data/requests'

interface MyRequestModalProps {
  scope: RequestScope
  requestId: string
  onClose: () => void
}

/** A saved link to a request the viewer can no longer see opens nothing, as on the legacy surface. */
export function MyRequestModal({ scope, requestId, onClose }: MyRequestModalProps) {
  const details = useRequestDetails(scope, requestId)
  if (details.missing) return null
  const { request } = details
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={request ? `${request.title} request` : 'Access request'}
      confirmLabel={request?.pending ? 'Withdraw request' : 'Done'}
      destructive={request?.pending}
      confirmDisabled={request?.pending ? details.fetching : false}
      onConfirm={
        request?.pending
          ? async () => {
              toast.success(await details.cancel())
            }
          : undefined
      }
    >
      {details.error && (
        <FailureNotice
          title='Unable to load request'
          message={details.error.message}
          onRetry={details.retry}
        />
      )}
      {request && (
        <>
          <DetailsField label='Status'>
            <StatusTag label={request.status.label} intent={request.status.intent} /> {request.date}
          </DetailsField>
          {request.filedBy && <DetailsField label='Filed by'>{request.filedBy}</DetailsField>}
          {request.reason && <DetailsField label='Reason'>{request.reason}</DetailsField>}
          {request.decisionReason && (
            <DetailsField label='Response'>{request.decisionReason}</DetailsField>
          )}
        </>
      )}
    </Dialog>
  )
}
