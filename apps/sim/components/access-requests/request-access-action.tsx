'use client'

import { useState } from 'react'
import {
  Avatar,
  Badge,
  Chip,
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalDescription,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  type ChipProps,
  toast,
  Tooltip,
} from '@sim/emcn'
import { formatRelativeTime } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { RequestedForField } from '@/components/access-requests/requested-for-field'
import { QueryLoadError } from '@/components/resource-states'
import { getMyAccessRequestHref } from '@/lib/access-requests/navigation'
import type { AccessRequestedFor } from '@/lib/access-requests/requested-for'
import { getAccessRequestTargetKey } from '@/lib/access-requests/targets'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { AccessRequestScope, AccessRequestTarget } from '@/lib/api/contracts/access-requests'
import { useSession } from '@/lib/auth/client'
import { useCreateAccessRequest, useDiscoverAccessRequests } from '@/hooks/queries/access-requests'
import { useWorkspacesQuery } from '@/hooks/queries/workspace'

/** Another admin's budget request is open; the viewer can neither file another nor open it. */
export const REQUESTED_BY_ANOTHER_ADMIN = 'Another admin already requested an increase'

/** How a request for a higher credit limit is worded; null for an access request. */
function creditRequestCopy(target: AccessRequestTarget) {
  if (target.kind === 'usage_limit')
    return { title: 'Request a higher credit limit', requested: 'Credit limit increase requested' }
  if (target.kind === 'workspace_usage_limit')
    return {
      title: 'Request a higher workspace budget',
      requested: 'Workspace budget increase requested',
    }
  return null
}

/**
 * A caller that knows of a pending request passes both fields from the discovery entry, so a
 * request that is another member's is never offered as a link they cannot open.
 */
type PendingRequestProps =
  | { pendingRequestId?: undefined; pendingRequestByAnother?: undefined }
  | {
      pendingRequestId: string | null
      /** The pending request is another member's, so it is shown as pending without a link. */
      pendingRequestByAnother: boolean
    }

type RequestAccessActionProps = PendingRequestProps & {
  scope: AccessRequestScope
  target: AccessRequestTarget
  label: string
  onViewRequest?: (requestId: string) => void
  variant?: ChipProps['variant']
  /** `end` when a bare action ends a header row, so its label sits on the row's end edge. */
  edge?: 'end'
  /** Opens the dialog on this choice. `workspace` words the action for someone who has the item. */
  requestedFor?: AccessRequestedFor
}

export function RequestAccessAction({
  scope,
  target,
  label,
  pendingRequestId,
  pendingRequestByAnother,
  onViewRequest,
  variant,
  edge,
  requestedFor,
}: RequestAccessActionProps) {
  if (pendingRequestId && pendingRequestByAnother)
    return (
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <span className='flex items-center'>
            <Badge>Request pending</Badge>
          </span>
        </Tooltip.Trigger>
        <Tooltip.Content>{REQUESTED_BY_ANOTHER_ADMIN}</Tooltip.Content>
      </Tooltip.Root>
    )
  if (pendingRequestId) {
    if (onViewRequest) {
      return (
        <Chip
          variant={variant}
          edge={edge}
          onClick={() => onViewRequest(pendingRequestId)}
          aria-label={`View request for ${label}`}
        >
          View request
        </Chip>
      )
    }
    return (
      <ChipLink
        variant={variant}
        edge={edge}
        href={getMyAccessRequestHref(scope, pendingRequestId)}
        aria-label={`View request for ${label}`}
      >
        View request
      </ChipLink>
    )
  }

  return (
    <RequestableAccessAction
      key={JSON.stringify([scope, target])}
      scope={scope}
      target={target}
      label={label}
      onViewRequest={onViewRequest}
      variant={variant}
      edge={edge}
      requestedFor={requestedFor}
    />
  )
}

function RequestableAccessAction({
  scope,
  target,
  label,
  variant,
  edge,
  onViewRequest,
  requestedFor,
}: RequestAccessActionProps) {
  const [open, setOpen] = useState(false)
  const creditRequest = creditRequestCopy(target)

  return (
    <>
      <Chip
        variant={variant}
        edge={edge}
        onClick={() => setOpen(true)}
        aria-label={
          creditRequest?.title ??
          (requestedFor === 'workspace'
            ? `Request for this workspace: ${label}`
            : `Request access to ${label}`)
        }
      >
        {creditRequest
          ? 'Request increase'
          : requestedFor === 'workspace'
            ? 'Request for this workspace'
            : 'Request access'}
      </Chip>
      {open && (
        <RequestAccessModal
          scope={scope}
          target={target}
          label={label}
          onViewRequest={onViewRequest}
          requestedFor={requestedFor}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

interface RequestAccessModalProps extends Pick<
  RequestAccessActionProps,
  'scope' | 'target' | 'label' | 'onViewRequest' | 'requestedFor'
> {
  onClose: () => void
}

export function RequestAccessModal({
  scope,
  target,
  label,
  onViewRequest,
  requestedFor,
  onClose,
}: RequestAccessModalProps) {
  const router = useRouter()
  const discovery = useDiscoverAccessRequests({
    ...scope,
    targetKind: target.kind,
    targetKey: getAccessRequestTargetKey(target),
    limit: 1,
    offset: 0,
  })
  const [reason, setReason] = useState('')
  const [chosenFor, setChosenFor] = useState(requestedFor)
  const workspaces = useWorkspacesQuery(scope.kind === 'workspace')
  const workspaceName =
    scope.kind === 'workspace'
      ? workspaces.data?.find((workspace) => workspace.id === scope.workspaceId)?.name
      : undefined
  const createRequest = useCreateAccessRequest()
  const creditRequest = creditRequestCopy(target)
  const title = creditRequest?.title ?? 'Request access'
  const { data: session } = useSession()
  const entry = discovery.isSuccess ? discovery.data.entries[0] : undefined
  const requestedByAnother = Boolean(entry?.pendingRequestId && entry.pendingRequestByAnother)
  /**
   * Choices this person may make; when none is, the first one's reason explains why. One already
   * asked for stays chosen when it stops being available, so nothing else is requested in its place.
   */
  const choices = (entry?.choices ?? []).filter(({ state }) => state !== 'unavailable')
  const choice =
    entry?.choices.find((option) => option.requestedFor === chosenFor) ??
    choices.find((option) => option.state === 'requestable') ??
    choices[0] ??
    entry?.choices[0]
  const state = choice?.state ?? entry?.state
  const pendingRequestId = requestedByAnother
    ? null
    : choice
      ? choice.pendingRequestId
      : entry?.pendingRequestId
  const openEntry = choice?.openEntry
  const canRequest =
    discovery.data?.enabled && state === 'requestable' && !pendingRequestId && !requestedByAnother
  const alreadyAllowed = state === 'allowed'
  const unavailableReason = requestedByAnother
    ? REQUESTED_BY_ANOTHER_ADMIN
    : discovery.isSuccess && !pendingRequestId && !canRequest && !alreadyAllowed
      ? !discovery.data.enabled && discovery.data.organizationId && state === 'requestable'
        ? 'Access requests are paused for your organization'
        : (choice?.reason ?? entry?.reason ?? 'Access requests are unavailable')
      : null

  const submit = () => {
    if (!canRequest || createRequest.isPending) return
    createRequest.mutate(
      {
        scope,
        target,
        reason: reason.trim(),
        ...(choice ? { requestedFor: choice.requestedFor } : {}),
      },
      {
        onSuccess: ({ request }) => {
          /** A workspace's budget request is shared: filing may return another admin's. */
          if (request.status === 'pending' && request.requester.id !== session?.user?.id)
            toast.success(REQUESTED_BY_ANOTHER_ADMIN)
          else
            toast.success(
              request.status === 'closed'
                ? (request.decisionReason ?? 'Access is already available')
                : (creditRequest?.requested ?? 'Access requested')
            )
          onClose()
        },
      }
    )
  }

  return (
    <ChipModal
      open
      onOpenChange={(next) => !next && onClose()}
      dismissDisabled={createRequest.isPending}
      size='sm'
      srTitle={title}
    >
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField type='custom' title='Access'>
          <p className='text-sm break-words text-[var(--text-primary)]'>{label}</p>
        </ChipModalField>
        {choice && choices.length > 0 && (
          <RequestedForField
            choices={choices}
            value={choice.requestedFor}
            onChange={(next) => {
              setChosenFor(next)
              createRequest.reset()
            }}
            workspaceName={workspaceName}
            disabled={createRequest.isPending}
          />
        )}
        {canRequest && openEntry && (
          <ChipModalField type='custom' title='Already requested by'>
            <div className='flex items-center gap-2 text-sm text-[var(--text-primary)]'>
              <Avatar size='xs' name={openEntry.requestedBy} aria-hidden />
              <span className='min-w-0 break-words'>{openEntry.requestedBy}</span>
              <span className='shrink-0 text-[var(--text-muted)]'>
                {formatRelativeTime(openEntry.createdAt)}
              </span>
            </div>
          </ChipModalField>
        )}
        {alreadyAllowed && <ChipModalDescription>Access is already available</ChipModalDescription>}
        {canRequest && (
          <ChipModalField
            type='textarea'
            title={openEntry ? 'Your reason (optional)' : 'Reason (optional)'}
            value={reason}
            onChange={setReason}
            maxLength={1000}
            rows={3}
          />
        )}
        {discovery.isError && (
          <QueryLoadError query={discovery} fallback="Couldn't load access options" />
        )}
        <ChipModalError>
          {unavailableReason ??
            (createRequest.error &&
              getUserFacingErrorMessage(createRequest.error, "Couldn't send request. Try again"))}
        </ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        primaryAction={{
          label: pendingRequestId
            ? 'View request'
            : createRequest.isPending
              ? 'Sending…'
              : openEntry
                ? 'Add my request'
                : 'Send request',
          onClick: pendingRequestId
            ? () => {
                if (onViewRequest) onViewRequest(pendingRequestId)
                else router.push(getMyAccessRequestHref(scope, pendingRequestId))
                onClose()
              }
            : submit,
          disabled:
            createRequest.isPending || discovery.isPending || (!pendingRequestId && !canRequest),
        }}
      />
    </ChipModal>
  )
}
