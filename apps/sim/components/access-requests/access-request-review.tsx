'use client'

import { useMemo, useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  Spinner,
  toast,
} from '@sim/emcn'
import {
  isPermissionType,
  permissionSatisfies,
  type PermissionType,
} from '@sim/platform-authz/predicates'
import { EndDateField } from '@/components/access-grants/end-date-field'
import { PolicyChanges } from '@/components/access-requests/policy-changes'
import { ACCESS_REQUEST_STATUS_LABELS } from '@/components/access-requests/status'
import { PERMISSION_OPTIONS } from '@/components/permissions'
import { ResourceLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui/loading-status'
import { hasEnded } from '@/lib/access-grants/end-date'
import type { AccessRequestApplyOutcome } from '@/lib/access-requests/schemas'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { useAccessRequestPreview, useResolveAccessRequest } from '@/hooks/queries/access-requests'
import { useOrganizationWorkspacesByIds } from '@/hooks/queries/permission-groups'

function permissionLabel(permission: PermissionType): string {
  return PERMISSION_OPTIONS.find((option) => option.value === permission)?.label ?? permission
}

interface AccessRequestReviewProps {
  organizationId: string
  requestId: string
  onClose: () => void
}

export function AccessRequestReview({
  organizationId,
  requestId,
  onClose,
}: AccessRequestReviewProps) {
  const [outcome, setOutcome] = useState<AccessRequestApplyOutcome>('grant')
  const [grantEndsAt, setGrantEndsAt] = useState<string | null>(null)
  const preview = useAccessRequestPreview(organizationId, requestId, outcome)
  const resolveRequest = useResolveAccessRequest()
  const [declining, setDeclining] = useState(false)
  const [decisionReason, setDecisionReason] = useState('')
  const [newLimit, setNewLimit] = useState('')
  const [chosenPermission, setChosenPermission] = useState<PermissionType | null>(null)
  // A failed re-read keeps the last preview in view; only a refused one hides it. Applying still
  // waits for a successful read (`pending`, `apply`), since the fingerprint must be current.
  const data = isBlockingQueryError(preview) ? undefined : preview.data
  const membership = data?.resolutionKind === 'workspace_membership' ? data.membership : null
  const workspaceBudget =
    data?.resolutionKind === 'workspace_usage_limit' ? data.workspaceBudget : null
  const raisesCreditLimit = Boolean(data?.resolutionKind === 'usage_limit' || workspaceBudget)
  const grantedPermission = chosenPermission ?? membership?.requestedPermission
  const title = data ? `${data.request.targetLabel} request` : 'Review access request'
  const parsedLimit = Number(newLimit)
  const validLimit =
    Number.isSafeInteger(parsedLimit) &&
    parsedLimit >
      ((workspaceBudget ? workspaceBudget.currentLimitCredits : data?.currentLimitCredits) ?? 0)
  const pending = preview.isSuccess && data?.request.status === 'pending'
  const permission = data?.resolutionKind === 'permission' ? data : null
  const grants = permission?.outcome === 'grant'
  /**
   * Nothing to give: a grant preview says so itself, a group preview by changing nothing. Approving
   * then fulfills the request without writing a grant or changing the group.
   */
  const alreadyAvailable =
    permission?.canApply === true &&
    (permission.outcome === 'grant' ? permission.alreadyAvailable : permission.changes.length === 0)
  const grantPlaces = useOrganizationWorkspacesByIds(
    organizationId,
    permission?.grantPlaces?.workspaceIds ?? []
  )
  const grantEndsAtPast = grants && grantEndsAt !== null && hasEnded(grantEndsAt)
  const grantItems = permission?.grantItems
  const grantItemLabels = useMemo(
    () => new Map((grantItems ?? []).map((item) => [item.key, item.label])),
    [grantItems]
  )

  const apply = () => {
    if (!data || !preview.isSuccess || preview.isFetching) return
    resolveRequest.mutate(
      {
        organizationId,
        requestId,
        body: declining
          ? { action: 'decline', reason: decisionReason.trim() }
          : {
              action: 'apply',
              expectedFingerprint: data.fingerprint,
              ...(data.resolutionKind === 'usage_limit' ? { newLimitCredits: parsedLimit } : {}),
              ...(data.resolutionKind === 'workspace_usage_limit'
                ? { newWorkspaceLimitCredits: parsedLimit }
                : {}),
              ...(data.resolutionKind === 'workspace_membership'
                ? { permission: grantedPermission }
                : {}),
              ...(data.resolutionKind === 'permission'
                ? {
                    outcome: data.outcome,
                    ...(data.outcome === 'grant' && grantEndsAt ? { endsAt: grantEndsAt } : {}),
                  }
                : {}),
            },
      },
      {
        onSuccess: ({ request }) => {
          toast.success(
            request.status === 'fulfilled'
              ? request.target.kind === 'usage_limit'
                ? 'Credit limit increased'
                : request.target.kind === 'workspace_usage_limit'
                  ? 'Workspace budget increased'
                  : request.target.kind === 'workspace_membership'
                    ? 'Added to workspace'
                    : 'Access granted'
              : `Request ${ACCESS_REQUEST_STATUS_LABELS[request.status].toLowerCase()}`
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
      dismissDisabled={resolveRequest.isPending}
      size='md'
      srTitle={title}
    >
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody>
        {preview.isPending && <LoadingStatus>Loading preview…</LoadingStatus>}
        {preview.isError && (
          <ChipModalField type='custom' title="Couldn't load preview">
            <ResourceLoadError
              message={getUserFacingErrorMessage(preview.error, "Couldn't load preview")}
              isRetrying={preview.isFetching}
              onRetry={() => void preview.refetch()}
            />
          </ChipModalField>
        )}
        {data && (
          <>
            <div className='px-2 text-sm'>
              <p className='break-words text-[var(--text-primary)]'>
                {data.request.filedBy && (
                  <span className='text-[var(--text-muted)]'>
                    Filed by {data.request.filedBy.name} for{' '}
                  </span>
                )}
                {data.request.requester.name || data.request.requester.email}
                {data.request.requester.name && (
                  <span className='text-[var(--text-muted)]'>
                    {' '}
                    · {data.request.requester.email}
                  </span>
                )}
              </p>
            </div>
            {data.request.reason && (
              <ChipModalField type='custom' title='Reason'>
                <p className='text-sm break-words whitespace-pre-wrap text-[var(--text-primary)]'>
                  {data.request.reason}
                </p>
              </ChipModalField>
            )}
            {(data.request.status === 'pending' || data.request.status === 'fulfilled') &&
              data.resolutionKind === 'permission' && (
                <>
                  {pending && !declining && data.group && (
                    <ChipModalField
                      type='dropdown'
                      title='Approve as'
                      value={outcome}
                      onChange={(value) => setOutcome(value === 'policy' ? 'policy' : 'grant')}
                      options={[
                        { value: 'grant', label: 'Grant to this person' },
                        { value: 'policy', label: `Allow for everyone under ${data.group.name}` },
                      ]}
                      align='start'
                    />
                  )}
                  {data.request.status === 'fulfilled' && data.grant && (
                    <ChipModalField type='custom' title='Granted through'>
                      <p className='text-sm break-words text-[var(--text-primary)]'>
                        {data.grant.name}
                      </p>
                    </ChipModalField>
                  )}
                  {pending && grants && !alreadyAvailable && data.grantPlaces && (
                    <>
                      <ChipModalField type='custom' title='Applies in'>
                        <p className='text-sm break-words text-[var(--text-primary)]'>
                          {data.grantPlaces.appliesEverywhere ? (
                            'Every workspace where this can be requested, and outside workspaces'
                          ) : grantPlaces.isError ? (
                            "Couldn't load workspace"
                          ) : !grantPlaces.data ? (
                            <>
                              <Spinner />
                              <span className='sr-only'>Loading workspaces…</span>
                            </>
                          ) : grantPlaces.data.length === 0 ? (
                            'Workspace no longer available'
                          ) : (
                            grantPlaces.data.map((workspace) => workspace.name).join(', ')
                          )}
                        </p>
                      </ChipModalField>
                      {data.grantItems && data.grantItems.length > 0 && (
                        <ChipModalField type='custom' title='Turns on'>
                          <ul className='flex flex-col gap-1'>
                            {data.grantItems.map((item) => {
                              const includedFor =
                                item.includedForKey && grantItemLabels.get(item.includedForKey)
                              return (
                                <li
                                  key={item.key}
                                  className='text-sm break-words text-[var(--text-primary)]'
                                >
                                  {item.label}
                                  {includedFor && (
                                    <span className='text-[var(--text-muted)]'>
                                      {` · Included for ${includedFor}`}
                                    </span>
                                  )}
                                </li>
                              )
                            })}
                          </ul>
                        </ChipModalField>
                      )}
                      {!declining && (
                        <ChipModalField
                          type='custom'
                          title='Access ends'
                          error={grantEndsAtPast ? 'Pick today or a later date' : undefined}
                        >
                          <EndDateField value={grantEndsAt} onChange={setGrantEndsAt} />
                        </ChipModalField>
                      )}
                    </>
                  )}
                  {!grants && data.changes.length > 0 && (
                    <ChipModalField type='custom' title='Permission group'>
                      <p className='text-sm break-words text-[var(--text-primary)]'>
                        {data.group?.name ?? 'No longer available'}
                      </p>
                    </ChipModalField>
                  )}
                  {pending && alreadyAvailable && (
                    <ChipModalField type='custom' title='Current access'>
                      <p className='text-sm text-[var(--text-primary)]'>Already available</p>
                    </ChipModalField>
                  )}
                  {!grants && data.changes.length > 0 && (
                    <PolicyChanges
                      changes={data.changes}
                      impact={data.impact}
                      target={data.request.target}
                      targetLabel={data.request.targetLabel}
                    />
                  )}
                </>
              )}
            {(data.request.status === 'pending' || data.request.status === 'fulfilled') &&
              data.resolutionKind === 'usage_limit' && (
                <>
                  <ChipModalField
                    type='custom'
                    title={
                      data.request.status === 'fulfilled'
                        ? 'Previous member credit limit'
                        : 'Current member credit limit'
                    }
                  >
                    <p className='text-sm text-[var(--text-primary)]'>
                      {data.currentLimitCredits ?? 'No member limit'}
                    </p>
                  </ChipModalField>
                  {data.request.status === 'fulfilled' && data.newLimitCredits !== null && (
                    <ChipModalField type='custom' title='New member credit limit'>
                      <p className='text-sm text-[var(--text-primary)]'>{data.newLimitCredits}</p>
                    </ChipModalField>
                  )}
                  {pending && !declining && (
                    <ChipModalField
                      type='input'
                      title='New member credit limit'
                      inputMode='numeric'
                      value={newLimit}
                      onChange={setNewLimit}
                      required
                      hint='Whole number above the current limit'
                    />
                  )}
                </>
              )}
            {(data.request.status === 'pending' || data.request.status === 'fulfilled') &&
              workspaceBudget && (
                <>
                  <ChipModalField type='custom' title='Workspace'>
                    <p className='text-sm break-words text-[var(--text-primary)]'>
                      {workspaceBudget.workspace.name}
                    </p>
                  </ChipModalField>
                  <ChipModalField
                    type='custom'
                    title={
                      data.request.status === 'fulfilled'
                        ? 'Previous monthly budget'
                        : 'Current monthly budget'
                    }
                  >
                    <p className='text-sm text-[var(--text-primary)] tabular-nums'>
                      {workspaceBudget.currentLimitCredits === null
                        ? 'No budget'
                        : `${workspaceBudget.currentLimitCredits.toLocaleString()} credits · ${workspaceBudget.creditsUsed.toLocaleString()} used this month`}
                    </p>
                  </ChipModalField>
                  {data.request.status === 'fulfilled' &&
                    workspaceBudget.appliedLimitCredits !== null && (
                      <ChipModalField type='custom' title='New monthly budget'>
                        <p className='text-sm text-[var(--text-primary)] tabular-nums'>
                          {`${workspaceBudget.appliedLimitCredits.toLocaleString()} credits`}
                        </p>
                      </ChipModalField>
                    )}
                  {pending && !declining && (
                    <ChipModalField
                      type='input'
                      title='New monthly budget'
                      inputMode='numeric'
                      value={newLimit}
                      onChange={setNewLimit}
                      required
                      hint='Whole number above the current budget'
                    />
                  )}
                </>
              )}
            {(data.request.status === 'pending' || data.request.status === 'fulfilled') &&
              membership && (
                <>
                  <ChipModalField type='custom' title='Workspace'>
                    <p className='text-sm break-words text-[var(--text-primary)]'>
                      {membership.workspace.name}
                    </p>
                  </ChipModalField>
                  <ChipModalField
                    type='custom'
                    title={
                      data.request.status === 'fulfilled'
                        ? 'Previous permission'
                        : 'Current permission'
                    }
                  >
                    <p className='text-sm text-[var(--text-primary)]'>
                      {membership.currentPermission
                        ? permissionLabel(membership.currentPermission)
                        : 'No access'}
                    </p>
                  </ChipModalField>
                  {pending && !declining ? (
                    <ChipModalField
                      type='dropdown'
                      title='Permission'
                      value={grantedPermission}
                      onChange={(value) => {
                        if (isPermissionType(value)) setChosenPermission(value)
                      }}
                      options={PERMISSION_OPTIONS.filter(
                        ({ value }) =>
                          permissionSatisfies(membership.requestedPermission, value) &&
                          !permissionSatisfies(membership.currentPermission, value)
                      )}
                      align='start'
                    />
                  ) : (
                    <ChipModalField type='custom' title='Permission'>
                      <p className='text-sm text-[var(--text-primary)]'>
                        {permissionLabel(
                          membership.appliedPermission ?? membership.requestedPermission
                        )}
                      </p>
                    </ChipModalField>
                  )}
                </>
              )}
            {pending && data.unavailableReason && (
              <ChipModalField type='custom' title='Current status'>
                <p className='text-sm text-[var(--text-muted)]'>{data.unavailableReason}</p>
              </ChipModalField>
            )}
            {data.request.status !== 'pending' && (
              <ChipModalField type='custom' title='Decision'>
                <p className='text-sm break-words whitespace-pre-wrap text-[var(--text-primary)]'>
                  {ACCESS_REQUEST_STATUS_LABELS[data.request.status]}
                  {data.request.decisionReason ? `: ${data.request.decisionReason}` : ''}
                </p>
              </ChipModalField>
            )}
            {pending && declining && (
              <ChipModalField
                type='textarea'
                title='Reason for declining'
                value={decisionReason}
                onChange={setDecisionReason}
                maxLength={1000}
                rows={3}
                required
              />
            )}
          </>
        )}
        <ChipModalError>{resolveRequest.error?.message}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        hideCancel={pending}
        cancelLabel='Close'
        defaultAction='none'
        secondaryActions={
          pending
            ? [
                {
                  label: declining ? 'Back' : 'Decline',
                  onClick: () => setDeclining(!declining),
                  disabled: resolveRequest.isPending,
                },
              ]
            : undefined
        }
        primaryAction={
          pending
            ? {
                label: resolveRequest.isPending
                  ? 'Saving…'
                  : declining
                    ? 'Decline request'
                    : data?.resolutionKind === 'usage_limit'
                      ? 'Increase limit'
                      : data?.resolutionKind === 'workspace_usage_limit'
                        ? 'Increase budget'
                        : data?.resolutionKind === 'workspace_membership'
                          ? 'Add to workspace'
                          : alreadyAvailable
                            ? 'Mark fulfilled'
                            : grants
                              ? 'Grant access'
                              : 'Apply group change',
                onClick: apply,
                disabled:
                  resolveRequest.isPending ||
                  preview.isFetching ||
                  (declining
                    ? !decisionReason.trim()
                    : !data?.canApply || grantEndsAtPast || (raisesCreditLimit && !validLimit)),
              }
            : undefined
        }
      />
    </ChipModal>
  )
}
