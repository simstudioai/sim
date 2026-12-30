'use client'

import { useState } from 'react'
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
import { RequestAccessModal } from '@/components/access-requests/request-access-action'
import { requestedForLabel } from '@/components/access-requests/requested-for-field'
import {
  ACCESS_REQUEST_STATUS_LABELS,
  accessRequestStatusLabel,
} from '@/components/access-requests/status'
import { QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { type AccessGrantedFor, isApprovedWithChange } from '@/lib/access-requests/requested-for'
import { getAccessRequestTargetKey } from '@/lib/access-requests/targets'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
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
    return `${now} Automated runs in ${workspaceName ?? 'this workspace'} still can't.`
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
  const details = useMyAccessRequests(scope, requestId)
  const cancelRequest = useCancelAccessRequest()
  const data = readableData(details)
  const request = data?.requests[0]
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

  if (data && !request) return null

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
        {details.isPending && <LoadingStatus>Loading request…</LoadingStatus>}
        {details.isError && <QueryLoadError query={details} fallback="Couldn't load request" />}
        {request && (
          <>
            <div className='flex flex-wrap items-center gap-2 px-2'>
              <Badge>{accessRequestStatusLabel(request)}</Badge>
              <span className='text-caption text-[var(--text-muted)]'>
                {formatDate(new Date(request.createdAt))}
                {request.filedBy && ` · Filed by ${request.filedBy.name}`}
              </span>
            </div>
            {request.requestedFor !== 'requester' && (
              <ChipModalField type='custom' title='You asked for'>
                <p className='text-sm break-words text-[var(--text-primary)]'>
                  {requestedForLabel(request.requestedFor, workspaceName)}
                </p>
              </ChipModalField>
            )}
            {changed && request.grantedFor && (
              <ChipModalField type='custom' title='You got'>
                <p className='text-sm break-words text-[var(--text-primary)]'>
                  {grantedForLabel(request.grantedFor, workspaceName)}
                </p>
              </ChipModalField>
            )}
            {outcome && (
              <p className='px-2 text-sm break-words text-[var(--text-primary)]'>{outcome}</p>
            )}
            {request.reason && (
              <ChipModalField type='custom' title='Reason'>
                <p className='text-sm break-words whitespace-pre-wrap text-[var(--text-primary)]'>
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
                <p className='text-sm break-words whitespace-pre-wrap text-[var(--text-primary)]'>
                  {request.decisionReason}
                </p>
              </ChipModalField>
            )}
          </>
        )}
        <ChipModalError>
          {cancelRequest.error &&
            getUserFacingErrorMessage(cancelRequest.error, "Couldn't cancel request. Try again")}
        </ChipModalError>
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
