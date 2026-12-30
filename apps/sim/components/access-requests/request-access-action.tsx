'use client'

import { useState } from 'react'
import {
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
import { useRouter } from 'next/navigation'
import { QueryLoadError } from '@/components/resource-states'
import { getMyAccessRequestHref } from '@/lib/access-requests/navigation'
import { getAccessRequestTargetKey } from '@/lib/access-requests/targets'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { AccessRequestScope, AccessRequestTarget } from '@/lib/api/contracts/access-requests'
import { useSession } from '@/lib/auth/client'
import { useCreateAccessRequest, useDiscoverAccessRequests } from '@/hooks/queries/access-requests'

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
}

export function RequestAccessAction({
  scope,
  target,
  label,
  pendingRequestId,
  pendingRequestByAnother,
  onViewRequest,
  variant,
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
    />
  )
}

function RequestableAccessAction({
  scope,
  target,
  label,
  variant,
  onViewRequest,
}: RequestAccessActionProps) {
  const [open, setOpen] = useState(false)
  const creditRequest = creditRequestCopy(target)

  return (
    <>
      <Chip
        variant={variant}
        onClick={() => setOpen(true)}
        aria-label={creditRequest?.title ?? `Request access to ${label}`}
      >
        {creditRequest ? 'Request increase' : 'Request access'}
      </Chip>
      {open && (
        <RequestAccessModal
          scope={scope}
          target={target}
          label={label}
          onViewRequest={onViewRequest}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

interface RequestAccessModalProps extends Pick<
  RequestAccessActionProps,
  'scope' | 'target' | 'label' | 'onViewRequest'
> {
  onClose: () => void
}

export function RequestAccessModal({
  scope,
  target,
  label,
  onViewRequest,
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
  const createRequest = useCreateAccessRequest()
  const creditRequest = creditRequestCopy(target)
  const title = creditRequest?.title ?? 'Request access'
  const { data: session } = useSession()
  const entry = discovery.isSuccess ? discovery.data.entries[0] : undefined
  const requestedByAnother = Boolean(entry?.pendingRequestId && entry.pendingRequestByAnother)
  const pendingRequestId = requestedByAnother ? null : entry?.pendingRequestId
  const canRequest =
    discovery.data?.enabled &&
    entry?.state === 'requestable' &&
    !pendingRequestId &&
    !requestedByAnother
  const alreadyAllowed = entry?.state === 'allowed'
  const unavailableReason = requestedByAnother
    ? REQUESTED_BY_ANOTHER_ADMIN
    : discovery.isSuccess && !pendingRequestId && !canRequest && !alreadyAllowed
      ? !discovery.data.enabled && discovery.data.organizationId && entry?.state === 'requestable'
        ? 'Access requests are paused for your organization'
        : (entry?.reason ?? 'Access requests are unavailable')
      : null

  const submit = () => {
    if (!canRequest || createRequest.isPending) return
    createRequest.mutate(
      { scope, target, reason: reason.trim() },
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
        {alreadyAllowed && <ChipModalDescription>Access is already available</ChipModalDescription>}
        {canRequest && (
          <ChipModalField
            type='textarea'
            title='Reason (optional)'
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
