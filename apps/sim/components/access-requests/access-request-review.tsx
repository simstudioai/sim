'use client'

import { useMemo, useState } from 'react'
import {
  Avatar,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  cn,
  scrollFadeAttributes,
  scrollFadeClass,
  toast,
  useScrollEdges,
} from '@sim/emcn'
import {
  isPermissionType,
  permissionSatisfies,
  type PermissionType,
} from '@sim/platform-authz/predicates'
import { formatCount, formatRelativeTime } from '@sim/utils/formatting'
import { EndDateField } from '@/components/access-grants/end-date-field'
import { PolicyChanges } from '@/components/access-requests/policy-changes'
import { ACCESS_REQUEST_STATUS_LABELS } from '@/components/access-requests/status'
import { PERMISSION_OPTIONS } from '@/components/permissions'
import { QueryLoadError } from '@/components/resource-states'
import { LoadingStatus } from '@/components/ui'
import { hasEnded } from '@/lib/access-grants/end-date'
import type {
  AccessRequestApplyOutcome,
  AccessRequestGrantPlace,
} from '@/lib/access-requests/schemas'
import type { AccessRequestRecord } from '@/lib/access-requests/types'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
import { countLabel } from '@/lib/core/utils/count-label'
import { useAccessRequestPreview, useResolveAccessRequest } from '@/hooks/queries/access-requests'
import { useOrganizationWorkspacesByIds } from '@/hooks/queries/permission-groups'

function permissionLabel(permission: PermissionType): string {
  return PERMISSION_OPTIONS.find((option) => option.value === permission)?.label ?? permission
}

interface RequesterListProps {
  requesters: AccessRequestRecord['requesters']
}

/** Everyone in a shared request, with their reasons. */
function RequesterList({ requesters }: RequesterListProps) {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const edges = useScrollEdges(element)
  return (
    <ul
      ref={setElement}
      {...scrollFadeAttributes(edges)}
      className={cn('flex max-h-60 flex-col gap-3 overflow-y-auto', scrollFadeClass)}
    >
      {requesters.map((person) => (
        <li key={person.requestId} className='flex gap-2 text-sm'>
          <Avatar size='xs' name={person.name || person.email} aria-hidden />
          <div className='flex min-w-0 flex-col'>
            <span className='break-words text-[var(--text-primary)]'>
              {person.name || person.email}
              <span className='text-[var(--text-muted)]'>
                {` · ${formatRelativeTime(person.createdAt)}`}
              </span>
            </span>
            <span className='break-words whitespace-pre-wrap text-[var(--text-muted)]'>
              {person.reason || 'No reason given'}
            </span>
          </div>
        </li>
      ))}
    </ul>
  )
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
  const [chosenOutcome, setChosenOutcome] = useState<AccessRequestApplyOutcome | null>(null)
  const [suggestedOutcome, setSuggestedOutcome] = useState<AccessRequestApplyOutcome>('grant')
  const [appliesIn, setAppliesIn] = useState<AccessRequestGrantPlace>()
  const outcome = chosenOutcome ?? suggestedOutcome
  const [grantEndsAt, setGrantEndsAt] = useState<string | null>(null)
  const preview = useAccessRequestPreview(
    organizationId,
    requestId,
    outcome,
    outcome === 'grant' ? appliesIn : undefined
  )
  const resolveRequest = useResolveAccessRequest()
  const [declining, setDeclining] = useState(false)
  const [decisionReason, setDecisionReason] = useState('')
  const [note, setNote] = useState('')
  const [newLimit, setNewLimit] = useState('')
  const [chosenPermission, setChosenPermission] = useState<PermissionType | null>(null)
  // A failed re-read keeps the last preview in view; only a refused one hides it. Applying still
  // waits for a successful read (`pending`, `apply`), since the fingerprint must be current.
  const loaded = readableData(preview)
  /**
   * Starts on what was asked for, which only a loaded preview tells. It is state because the
   * outcome picks the preview that suggests it.
   */
  const suggested =
    loaded?.resolutionKind === 'permission' &&
    loaded.request.requestedFor === 'workspace' &&
    loaded.outcomes.includes('workspace_grant')
      ? 'workspace_grant'
      : 'grant'
  if (loaded && suggested !== suggestedOutcome) setSuggestedOutcome(suggested)
  const settling =
    chosenOutcome === null &&
    loaded?.resolutionKind === 'permission' &&
    loaded.request.status === 'pending' &&
    loaded.outcome !== suggested
  const data = settling ? undefined : loaded
  const membership = data?.resolutionKind === 'workspace_membership' ? data.membership : null
  const workspaceBudget =
    data?.resolutionKind === 'workspace_usage_limit' ? data.workspaceBudget : null
  const raisesCreditLimit = Boolean(data?.resolutionKind === 'usage_limit' || workspaceBudget)
  const grantedPermission = chosenPermission ?? membership?.requestedPermission
  const requestWorkspaceId = data?.request.workspaceId
  const requestWorkspace = useOrganizationWorkspacesByIds(
    organizationId,
    requestWorkspaceId ? [requestWorkspaceId] : []
  )
  const workspaceName = requestWorkspace.data?.[0]?.name ?? 'this workspace'
  const forWorkspace = data?.request.requestedFor === 'workspace'
  const requesters = data?.request.requesters ?? []
  const requesterName = data ? data.request.requester.name || data.request.requester.email : ''
  const title = !data
    ? 'Review access request'
    : forWorkspace
      ? `${data.request.targetLabel} for ${workspaceName}`
      : `${data.request.targetLabel} request`
  const parsedLimit = Number(newLimit)
  const validLimit =
    Number.isSafeInteger(parsedLimit) &&
    parsedLimit >
      ((workspaceBudget ? workspaceBudget.currentLimitCredits : data?.currentLimitCredits) ?? 0)
  const pending = preview.isSuccess && data?.request.status === 'pending'
  const permission = data?.resolutionKind === 'permission' ? data : null
  const grants = permission !== null && permission.outcome !== 'policy'
  const shared = requesters.length > 1
  const everyoneThere = permission
    ? `${permission.impact.memberCount === 1 ? '1 person' : `all ${formatCount(permission.impact.memberCount)} people`} in ${workspaceName} and its automated runs`
    : ''
  const outcomeDiffers =
    permission !== null &&
    (outcome === 'policy' || forWorkspace !== (outcome === 'workspace_grant'))
  /** What the chosen outcome gives, worded as a warning when it is not what was asked for. */
  const outcomeHint =
    permission?.outcome === 'workspace_grant'
      ? forWorkspace
        ? `${everyoneThere.charAt(0).toUpperCase()}${everyoneThere.slice(1)} can use this`
        : `${requesterName} asked only for themselves. This gives it to ${everyoneThere}`
      : permission?.outcome === 'grant' && forWorkspace
        ? shared
          ? "They asked for this workspace. Granting it to them won't make automated runs work"
          : `${requesterName} asked for this workspace. Granting it to ${requesterName} won't make automated runs work`
        : undefined
  /**
   * Nothing to give: a grant preview says so itself, a group preview by changing nothing. Approving
   * then fulfills the request without writing a grant or changing the group.
   */
  const alreadyAvailable =
    permission?.canApply === true &&
    (grants ? permission.alreadyAvailable : permission.changes.length === 0)
  /** The date picked for a grant about to be written; none is when access is already there. */
  const endsAt = grants && !alreadyAvailable ? grantEndsAt : null
  const endsAtPast = endsAt !== null && hasEnded(endsAt)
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
              ...(note.trim() ? { note: note.trim() } : {}),
              ...(data.resolutionKind === 'permission'
                ? {
                    outcome: data.outcome,
                    ...(data.appliesIn ? { appliesIn: data.appliesIn } : {}),
                    ...(endsAt ? { endsAt } : {}),
                  }
                : {}),
            },
      },
      {
        onSuccess: ({ request, changed }) => {
          if (!changed) {
            const status =
              request.status === 'fulfilled'
                ? 'approved'
                : ACCESS_REQUEST_STATUS_LABELS[request.status].toLowerCase()
            toast.info(`This request was already ${status}, so your decision wasn't applied`)
            onClose()
            return
          }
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
        {(preview.isPending || settling) && <LoadingStatus>Loading preview…</LoadingStatus>}
        {preview.isError && <QueryLoadError query={preview} fallback="Couldn't load preview" />}
        {data && (
          <>
            {shared ? (
              <ChipModalField
                type='custom'
                title={`Requested by ${countLabel(requesters.length, 'person', 'people')}`}
              >
                <RequesterList requesters={requesters} />
              </ChipModalField>
            ) : (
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
            )}
            {!shared && data.request.reason && (
              <ChipModalField type='custom' title='Reason'>
                <p className='text-sm break-words whitespace-pre-wrap text-[var(--text-primary)]'>
                  {data.request.reason}
                </p>
              </ChipModalField>
            )}
            {(data.request.status === 'pending' || data.request.status === 'fulfilled') &&
              data.resolutionKind === 'permission' && (
                <>
                  {pending && !declining && data.group && data.outcomes.length > 0 && (
                    <ChipModalField
                      type='dropdown'
                      title='Approve as'
                      value={outcome}
                      onChange={(value) => {
                        const next = data.outcomes.find((option) => option === value)
                        if (next) setChosenOutcome(next)
                      }}
                      options={data.outcomes.map((option) => ({
                        value: option,
                        label:
                          option === 'grant'
                            ? shared
                              ? 'Grant to these people'
                              : 'Grant to this person'
                            : option === 'workspace_grant'
                              ? 'Grant to this workspace'
                              : `Allow for everyone under ${data.group?.name}`,
                      }))}
                      hint={outcomeHint}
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
                  {pending && grants && data.grantPlaces && (
                    <>
                      {/* Kept while nothing would be given there, so another place can be chosen. */}
                      {data.outcome === 'grant' &&
                        (requestWorkspaceId && !declining ? (
                          <ChipModalField
                            type='dropdown'
                            title='Applies in'
                            value={appliesIn ?? data.appliesIn ?? undefined}
                            onChange={(value) =>
                              setAppliesIn(value === 'everywhere' ? 'everywhere' : 'workspace')
                            }
                            options={[
                              { value: 'everywhere', label: 'All their workspaces' },
                              { value: 'workspace', label: `Only ${workspaceName}` },
                            ]}
                            align='start'
                          />
                        ) : alreadyAvailable ? null : (
                          <ChipModalField type='custom' title='Applies in'>
                            <p className='text-sm break-words text-[var(--text-primary)]'>
                              {data.appliesIn === 'everywhere'
                                ? 'Every workspace where this can be requested, and outside workspaces'
                                : workspaceName}
                            </p>
                          </ChipModalField>
                        ))}
                      {!alreadyAvailable && data.grantItems && data.grantItems.length > 0 && (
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
                      {!alreadyAvailable && !declining && (
                        <ChipModalField
                          type='custom'
                          title='Access ends'
                          error={endsAtPast ? 'Pick today or a later date' : undefined}
                        >
                          <EndDateField value={grantEndsAt} onChange={setGrantEndsAt} />
                        </ChipModalField>
                      )}
                    </>
                  )}
                  {!grants && data.changes.length > 0 && (
                    <ChipModalField type='custom' title='Permission group'>
                      <p className='text-sm break-words text-[var(--text-primary)]'>
                        {data.group?.name ?? 'This group is unavailable'}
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
                        : `${formatCount(workspaceBudget.currentLimitCredits)} credits · ${formatCount(workspaceBudget.creditsUsed)} used this month`}
                    </p>
                  </ChipModalField>
                  {data.request.status === 'fulfilled' &&
                    workspaceBudget.appliedLimitCredits !== null && (
                      <ChipModalField type='custom' title='New monthly budget'>
                        <p className='text-sm text-[var(--text-primary)] tabular-nums'>
                          {`${formatCount(workspaceBudget.appliedLimitCredits)} credits`}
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
            {pending && !declining && data.canApply && (
              <ChipModalField
                type='textarea'
                title={
                  shared ? 'Note to requesters (optional)' : `Note to ${requesterName} (optional)`
                }
                hint={permission && outcomeDiffers ? 'Say why you changed it' : undefined}
                value={note}
                onChange={setNote}
                maxLength={1000}
                rows={2}
              />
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
        <ChipModalError>
          {resolveRequest.error &&
            getUserFacingErrorMessage(resolveRequest.error, "Couldn't update request. Try again")}
        </ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelLabel={pending ? 'Cancel' : 'Close'}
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
                              ? 'Approve'
                              : 'Apply group change',
                onClick: apply,
                disabled:
                  resolveRequest.isPending ||
                  preview.isFetching ||
                  (declining
                    ? !decisionReason.trim()
                    : !data?.canApply || endsAtPast || (raisesCreditLimit && !validLimit)),
              }
            : undefined
        }
      />
    </ChipModal>
  )
}
