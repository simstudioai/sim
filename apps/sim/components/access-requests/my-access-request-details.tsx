'use client'

import { useState } from 'react'
import {
  Chip,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipTag,
  toast,
} from '@sim/emcn'
import { RequestAccessModal } from '@/components/access-requests/request-access-action'
import { requestedForLabel } from '@/components/access-requests/requested-for-field'
import {
  ACCESS_REQUEST_STATUS_LABELS,
  accessRequestStatusLabel,
} from '@/components/access-requests/status'
import { type AccessGrantedFor, isApprovedWithChange } from '@/lib/access-requests/requested-for'
import { getAccessRequestTargetKey } from '@/lib/access-requests/targets'
import type { AccessRequestRecord, AccessRequestScope } from '@/lib/api/contracts/access-requests'
import {
  useCancelAccessRequest,
  useDiscoverAccessRequests,
  useMyAccessRequests,
} from '@/hooks/queries/access-requests'
import { useWorkspacesQuery } from '@/hooks/queries/workspace'

function grantedForLabel(grantedFor: AccessGrantedFor, workspaceName: string | undefined): string {
  if (grantedFor === 'group') return 'Everyone in your permission group'
  if (grantedFor === 'requester' && workspaceName) return `Just you, in ${workspaceName}`
  return requestedForLabel(grantedFor, workspaceName)
}

/** What a fulfilled request for an item changed, and what it still leaves out. */
function outcomeText(
  request: AccessRequestRecord,
  workspaceName: string | undefined,
  startsRuns: boolean,
  runsStillBlocked: boolean
): string | null {
  const { grantedFor, requestedFor, targetLabel } = request
  if (!grantedFor) return null
  const forWorkspace =
    grantedFor === 'workspace' || (grantedFor === 'group' && requestedFor === 'workspace')
  const now = `${forWorkspace ? (workspaceName ?? 'This workspace') : 'You'} can now use ${targetLabel}.`
  if (requestedFor === 'workspace' && !forWorkspace && runsStillBlocked)
    return `${now} Automated runs in ${workspaceName ?? 'this workspace'} still can’t.`
  return startsRuns
    ? `${now} If Sim turned your schedule or trigger off, redeploy the workflow to turn it back on.`
    : now
}

interface MyAccessRequestDetailsProps {
  scope: AccessRequestScope
  requestId: string
  onClose: () => void
}

export function MyAccessRequestDetails({ scope, requestId, onClose }: MyAccessRequestDetailsProps) {
  const details = useMyAccessRequests(scope, 0, requestId)
  const cancelRequest = useCancelAccessRequest()
  const request = details.isSuccess ? details.data.requests[0] : undefined
  const title = request ? `${request.targetLabel} request` : 'Access request'
  const [requesting, setRequesting] = useState(false)
  const workspaces = useWorkspacesQuery(Boolean(request?.workspaceId))
  const workspaceName = workspaces.data?.find(({ id }) => id === request?.workspaceId)?.name
  const fulfilled = request?.status === 'fulfilled' && request.grantedFor !== null
  const requestedScope: AccessRequestScope = request?.workspaceId
    ? { kind: 'workspace', workspaceId: request.workspaceId }
    : scope
  const discovery = useDiscoverAccessRequests(
    {
      ...requestedScope,
      targetKey: request ? getAccessRequestTargetKey(request.target) : undefined,
      limit: 1,
      offset: 0,
    },
    fulfilled
  )
  const entry = discovery.data?.entries[0]
  const outcome =
    request && fulfilled
      ? outcomeText(
          request,
          workspaceName,
          request.target.kind === 'integration' &&
            entry?.choices.length === 1 &&
            entry.choices[0].requestedFor === 'workspace',
          entry?.choices.some(
            (choice) => choice.requestedFor === 'workspace' && choice.state !== 'allowed'
          ) ?? false
        )
      : null
  const changed = Boolean(request && isApprovedWithChange(request))
  const workspaceStillNeedsIt =
    changed &&
    request?.requestedFor === 'workspace' &&
    discovery.data?.enabled === true &&
    entry?.choices.some(
      (choice) =>
        choice.requestedFor === 'workspace' &&
        choice.state === 'requestable' &&
        !choice.pendingRequestId
    )

  if (details.isSuccess && !request) return null

  if (requesting && request && entry)
    return (
      <RequestAccessModal
        scope={requestedScope}
        target={entry.target}
        label={entry.label}
        requestedFor='workspace'
        onClose={onClose}
      />
    )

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
        {details.isPending && (
          <p role='status' className='px-2 text-sm text-[var(--text-muted)]'>
            Loading request...
          </p>
        )}
        {details.isError && (
          <ChipModalField type='custom' title='Failed to load request'>
            <p className='text-sm text-[var(--text-muted)]'>{details.error.message}</p>
            <Chip onClick={() => void details.refetch()}>Try again</Chip>
          </ChipModalField>
        )}
        {request && (
          <>
            <div className='flex flex-wrap items-center gap-2 px-2'>
              <ChipTag variant='gray'>{accessRequestStatusLabel(request)}</ChipTag>
              <span className='text-caption text-[var(--text-muted)]'>
                {new Date(request.createdAt).toLocaleDateString()}
                {request.filedBy && ` · Filed by ${request.filedBy.name}`}
              </span>
            </div>
            {request.requestedFor !== 'requester' && (
              <ChipModalField type='custom' title='You asked for'>
                <p className='text-sm break-words text-[var(--text-body)]'>
                  {requestedForLabel(request.requestedFor, workspaceName)}
                </p>
              </ChipModalField>
            )}
            {changed && request.grantedFor && (
              <ChipModalField type='custom' title='You got'>
                <p className='text-sm break-words text-[var(--text-body)]'>
                  {grantedForLabel(request.grantedFor, workspaceName)}
                </p>
              </ChipModalField>
            )}
            {outcome && (
              <p className='px-2 text-sm break-words text-[var(--text-body)]'>{outcome}</p>
            )}
            {request.reason && (
              <ChipModalField type='custom' title='Reason'>
                <p className='text-sm break-words whitespace-pre-wrap text-[var(--text-body)]'>
                  {request.reason}
                </p>
              </ChipModalField>
            )}
            {request.decisionReason && (
              <ChipModalField
                type='custom'
                title={
                  request.status === 'fulfilled' && request.decidedBy
                    ? `Note from ${request.decidedBy.name}`
                    : 'Response'
                }
              >
                <p className='text-sm break-words whitespace-pre-wrap text-[var(--text-body)]'>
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
        primaryAction={
          workspaceStillNeedsIt
            ? { label: 'Request for this workspace', onClick: () => setRequesting(true) }
            : undefined
        }
        secondaryActions={
          request?.status === 'pending'
            ? [
                {
                  label: cancelRequest.isPending ? 'Cancelling...' : 'Cancel request',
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
