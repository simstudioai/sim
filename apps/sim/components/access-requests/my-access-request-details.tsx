'use client'

import {
  Badge,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  toast,
} from '@sim/emcn'
import { formatDate } from '@sim/utils/formatting'
import { ACCESS_REQUEST_STATUS_LABELS } from '@/components/access-requests/status'
import { ResourceLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui/loading-status'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { AccessRequestScope } from '@/lib/api/contracts/access-requests'
import { useCancelAccessRequest, useMyAccessRequests } from '@/hooks/queries/access-requests'

interface MyAccessRequestDetailsProps {
  scope: AccessRequestScope
  requestId: string
  onClose: () => void
}

export function MyAccessRequestDetails({ scope, requestId, onClose }: MyAccessRequestDetailsProps) {
  const details = useMyAccessRequests(scope, requestId)
  const cancelRequest = useCancelAccessRequest()
  const data = isBlockingQueryError(details) ? undefined : details.data
  const request = data?.requests[0]
  const title = request ? `${request.targetLabel} request` : 'Access request'

  if (data && !request) return null

  return (
    <ChipModal
      open
      onOpenChange={(next) => !next && onClose()}
      dismissDisabled={cancelRequest.isPending}
      size='sm'
      srTitle={title}
    >
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody>
        {details.isPending && <LoadingStatus>Loading request…</LoadingStatus>}
        {details.isError && (
          <ChipModalField type='custom' title="Couldn't load request">
            <ResourceLoadError
              message={getUserFacingErrorMessage(details.error, "Couldn't load request")}
              isRetrying={details.isFetching}
              onRetry={() => void details.refetch()}
            />
          </ChipModalField>
        )}
        {request && (
          <>
            <div className='flex flex-wrap items-center gap-2 px-2'>
              <Badge>{ACCESS_REQUEST_STATUS_LABELS[request.status]}</Badge>
              <span className='text-caption text-[var(--text-muted)]'>
                {formatDate(new Date(request.createdAt))}
                {request.filedBy && ` · Filed by ${request.filedBy.name}`}
              </span>
            </div>
            {request.reason && (
              <ChipModalField type='custom' title='Reason'>
                <p className='text-sm break-words whitespace-pre-wrap text-[var(--text-primary)]'>
                  {request.reason}
                </p>
              </ChipModalField>
            )}
            {request.decisionReason && (
              <ChipModalField type='custom' title='Response'>
                <p className='text-sm break-words whitespace-pre-wrap text-[var(--text-primary)]'>
                  {request.decisionReason}
                </p>
              </ChipModalField>
            )}
          </>
        )}
        <ChipModalError>{cancelRequest.error?.message}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelLabel='Close'
        defaultAction='none'
        secondaryActions={
          request?.status === 'pending'
            ? [
                {
                  label: cancelRequest.isPending ? 'Cancelling…' : 'Cancel request',
                  disabled: cancelRequest.isPending || details.isFetching,
                  onClick: () =>
                    cancelRequest.mutate(
                      { scope, requestId },
                      {
                        onSuccess: ({ request }) => {
                          toast.success(
                            `Request ${ACCESS_REQUEST_STATUS_LABELS[request.status].toLowerCase()}`
                          )
                          onClose()
                        },
                      }
                    ),
                },
              ]
            : undefined
        }
      />
    </ChipModal>
  )
}
