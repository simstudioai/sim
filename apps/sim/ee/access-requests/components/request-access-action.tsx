'use client'

import { useState } from 'react'
import {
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
} from '@sim/emcn'
import { useRouter } from 'next/navigation'
import type { AccessRequestScope, AccessRequestTarget } from '@/lib/api/contracts/access-requests'
import { getMyAccessRequestHref } from '@/ee/access-requests/lib/navigation'
import { getAccessRequestTargetKey } from '@/ee/access-requests/lib/targets'
import { useCreateAccessRequest, useDiscoverAccessRequests } from '@/hooks/queries/access-requests'

/** How a request for a higher credit limit is worded; null for an access request. */
function creditRequestCopy(target: AccessRequestTarget) {
  if (target.kind === 'usage_limit')
    return { title: 'Request a higher credit limit', requested: 'Credit limit increase requested.' }
  if (target.kind === 'workspace_usage_limit')
    return {
      title: 'Request a higher workspace budget',
      requested: 'Workspace budget increase requested.',
    }
  return null
}

interface RequestAccessActionProps {
  scope: AccessRequestScope
  target: AccessRequestTarget
  label: string
  pendingRequestId?: string | null
  onViewRequest?: (requestId: string) => void
  variant?: ChipProps['variant']
}

export function RequestAccessAction({
  scope,
  target,
  label,
  pendingRequestId,
  onViewRequest,
  variant,
}: RequestAccessActionProps) {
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

interface RequestAccessModalProps
  extends Pick<RequestAccessActionProps, 'scope' | 'target' | 'label' | 'onViewRequest'> {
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
  const entry = discovery.isSuccess ? discovery.data.entries[0] : undefined
  const pendingRequestId = entry?.pendingRequestId
  const canRequest = discovery.data?.enabled && entry?.state === 'requestable' && !pendingRequestId
  const alreadyAllowed = entry?.state === 'allowed'
  const unavailableReason =
    discovery.isSuccess && !pendingRequestId && !canRequest && !alreadyAllowed
      ? !discovery.data.enabled && discovery.data.organizationId && entry?.state === 'requestable'
        ? 'Access requests are paused for your organization.'
        : (entry?.reason ?? 'Access requests are unavailable.')
      : null

  const submit = () => {
    if (!canRequest || createRequest.isPending) return
    createRequest.mutate(
      { scope, target, reason: reason.trim() },
      {
        onSuccess: ({ request }) => {
          toast.success(
            request.status === 'closed'
              ? (request.decisionReason ?? 'Access is already available.')
              : (creditRequest?.requested ?? 'Access requested.')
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
          <p className='break-words text-[var(--text-body)] text-sm'>{label}</p>
        </ChipModalField>
        {alreadyAllowed && (
          <ChipModalDescription>Access is already available.</ChipModalDescription>
        )}
        {canRequest && (
          <ChipModalField
            type='textarea'
            title='Reason (optional)'
            value={reason}
            onChange={setReason}
            maxLength={1000}
            rows={3}
            placeholder='Describe what you need to do.'
          />
        )}
        <ChipModalError>
          {discovery.error?.message ?? unavailableReason ?? createRequest.error?.message}
        </ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        primaryAction={{
          label: discovery.isPending
            ? 'Loading...'
            : discovery.isError
              ? 'Retry'
              : pendingRequestId
                ? 'View request'
                : createRequest.isPending
                  ? 'Sending...'
                  : 'Send request',
          onClick: discovery.isError
            ? () => {
                void discovery.refetch()
              }
            : pendingRequestId
              ? () => {
                  if (onViewRequest) onViewRequest(pendingRequestId)
                  else router.push(getMyAccessRequestHref(scope, pendingRequestId))
                  onClose()
                }
              : submit,
          disabled:
            createRequest.isPending ||
            discovery.isPending ||
            (!discovery.isError && !pendingRequestId && !canRequest),
        }}
      />
    </ChipModal>
  )
}
