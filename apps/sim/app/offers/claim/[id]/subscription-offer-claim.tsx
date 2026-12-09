'use client'

import { useEffect, useRef, useState } from 'react'
import { Checkbox, Label, OverflowText } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { SIM_SUPPORT_EMAIL } from '@sim/utils/site'
import { useQueryClient } from '@tanstack/react-query'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { ApiClientError } from '@/lib/api/client/errors'
import {
  SUBSCRIPTION_OFFER_PLAN_NAMES,
  type SubscriptionOfferDetails,
} from '@/lib/api/contracts/subscription-offers'
import { client, useSession } from '@/lib/auth/client'
import { formatSponsorshipDate } from '@/lib/billing/sponsorships/dates'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import { InviteLayout, InviteStatusCard } from '@/app/invite/components'
import {
  isSessionEndedError,
  refreshAfterOfferSetup,
  useAcceptSubscriptionOffer,
  useSubscriptionOfferDetails,
} from '@/hooks/queries/subscription-offers'
import { clearUserData } from '@/stores'

const logger = createLogger('SubscriptionOfferClaim')

interface SubscriptionOfferClaimProps {
  registrationDisabled: boolean
}

const ACCEPT_ERROR_MESSAGES: Record<string, string> = {
  'already-in-organization':
    'This account already belongs to an organization, so it cannot own a new one.',
  'already-claimed': 'This offer has already been claimed.',
  'email-mismatch': 'This offer was sent to a different email address.',
  'insufficient-seats': 'The plan does not have enough seats for the workspaces you chose.',
  'invalid-workspace-selection': 'Some of the workspaces you chose are no longer yours to bring.',
  revoked: 'This offer has been revoked.',
  expired: 'This offer has expired.',
  'workspace-invitation-limit': 'Bring fewer workspaces to send this offer’s teammate invitations.',
  unavailable: 'This offer can’t be accepted yet. It stays open, so try again later.',
}

/** Refusals that end the offer for this account; any other is fixable on the form. */
const TERMINAL_ACCEPT_ERRORS = new Set([
  'not-found',
  'invalid-token',
  'expired',
  'revoked',
  'already-claimed',
  'email-mismatch',
])

function authLink(path: '/login' | '/signup', callbackUrl: string): string {
  return buildAuthCrossLink(path, { callbackUrl, isInviteFlow: true })
}

function apiErrorField(error: unknown, field: 'error' | 'message'): string | null {
  if (!(error instanceof ApiClientError) || !error.body || typeof error.body !== 'object') {
    return null
  }
  const value = (error.body as Record<string, unknown>)[field]
  return typeof value === 'string' ? value : null
}

interface OfferSummaryProps {
  details: SubscriptionOfferDetails
  selected: Set<string>
  onToggle: (workspaceId: string, checked: boolean) => void
  error: string | null
}

function OfferSummary({ details, selected, onToggle, error }: OfferSummaryProps) {
  const workspaces = details.workspaces ?? []
  const organization = details.organizationName ? (
    <strong>{details.organizationName}</strong>
  ) : (
    'a new organization'
  )
  return (
    <span className='block space-y-3 text-left'>
      <span className='block text-pretty text-center'>
        Accept to become the owner of {organization} on{' '}
        {SUBSCRIPTION_OFFER_PLAN_NAMES[details.plan]}.
        {details.kind === 'paid' && ' Billing starts only after you accept.'}
      </span>
      <span className='block rounded-lg border border-[var(--border)] p-4 text-sm tabular-nums'>
        {details.kind === 'paid' && details.invoiceAmountUsd !== null && (
          <span className='flex justify-between gap-4'>
            <span>Invoice</span>
            <strong>
              {new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(
                details.invoiceAmountUsd
              )}{' '}
              / {details.billingInterval}
            </strong>
          </span>
        )}
        {details.endsAt && (
          <span className='flex justify-between gap-4'>
            <span>Sponsored until</span>
            <strong>{formatSponsorshipDate(details.endsAt)}</strong>
          </span>
        )}
        <span className='mt-2 flex justify-between gap-4'>
          <span>Seats</span>
          <strong>{details.seats.toLocaleString()}</strong>
        </span>
        {details.invitationCount > 0 && (
          <span className='mt-2 flex justify-between gap-4'>
            <span>People invited after activation</span>
            <strong>{details.invitationCount.toLocaleString()}</strong>
          </span>
        )}
      </span>
      {workspaces.length === 0 ? (
        <span className='block text-pretty text-center text-sm'>
          A new workspace will be created for the organization.
        </span>
      ) : (
        <span className='block rounded-lg border border-[var(--border)] p-4 text-sm'>
          <span className='mb-2 block text-[var(--text-muted)]'>Workspaces to bring</span>
          {workspaces.map((workspace) => (
            <span key={workspace.id} className='flex items-center gap-2 py-1'>
              <Checkbox
                id={`offer-workspace-${workspace.id}`}
                checked={selected.has(workspace.id)}
                onCheckedChange={(checked) => onToggle(workspace.id, checked === true)}
              />
              <Label
                htmlFor={`offer-workspace-${workspace.id}`}
                className='flex min-w-0 flex-1 text-sm leading-normal'
              >
                <OverflowText label={workspace.name} className='flex-1' />
              </Label>
              {workspace.archived && (
                <span className='text-[var(--text-muted)] text-caption'>Archived</span>
              )}
            </span>
          ))}
        </span>
      )}
      {details.acceptanceReview?.reason && (
        <span className='block text-pretty rounded-lg border border-[var(--border)] p-3 text-center text-sm'>
          {details.acceptanceReview.reason}
        </span>
      )}
      {error && (
        <span className='block text-pretty text-center text-[var(--text-error)] text-caption'>
          {error}
        </span>
      )}
    </span>
  )
}

export default function SubscriptionOfferClaim({
  registrationDisabled,
}: SubscriptionOfferClaimProps) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const params = useParams()
  const searchParams = useSearchParams()
  const offerId = params.id as string
  const storageKey = `subscriptionOfferToken:${offerId}`
  const tokenFromQuery = searchParams.get('token') || null
  const { data: session, isPending: sessionPending } = useSession()
  const [storedToken, setStoredToken] = useState<string | null | undefined>(undefined)
  const [selected, setSelected] = useState<Set<string> | null>(null)
  const acceptOffer = useAcceptSubscriptionOffer()
  const token = tokenFromQuery ?? storedToken ?? null
  const tokenResolved = tokenFromQuery !== null || storedToken !== undefined

  useEffect(() => {
    if (tokenFromQuery) {
      sessionStorage.setItem(storageKey, tokenFromQuery)
      setStoredToken(tokenFromQuery)
      window.history.replaceState(null, '', window.location.pathname)
      return
    }
    setStoredToken(sessionStorage.getItem(storageKey))
  }, [storageKey, tokenFromQuery])

  const detailsQuery = useSubscriptionOfferDetails(offerId, token, session?.user?.id ?? null, {
    enabled: Boolean(session?.user && tokenResolved),
    awaitingClaim: acceptOffer.isSuccess,
  })
  const callbackUrl = `/offers/claim/${offerId}${token ? `?token=${encodeURIComponent(token)}` : ''}`
  const details = detailsQuery.data
  const selectedIds = selected ?? new Set((details?.workspaces ?? []).map((row) => row.id))
  /** Until the claim's own read returns, a claim just made here is setting up. */
  const setup =
    details?.setup ??
    (acceptOffer.isSuccess ? { status: 'pending' as const, workspaceId: null } : null)
  const openedSetupRef = useRef(false)

  const openClaimedWorkspace = async (workspaceId: string | null) => {
    if (openedSetupRef.current) return
    openedSetupRef.current = true
    await refreshAfterOfferSetup(queryClient)
    router.push(workspaceId ? `/workspace/${workspaceId}/home` : '/')
  }

  /** Accepting here waits on this card until the plan and workspace moves finish, then opens. */
  useEffect(() => {
    if (acceptOffer.isSuccess && setup?.status === 'ready') {
      void openClaimedWorkspace(setup.workspaceId)
    }
  }, [acceptOffer.isSuccess, setup?.status, setup?.workspaceId])

  const switchAccount = async (path: '/login' | '/signup') => {
    const url = authLink(path, callbackUrl)
    let canNavigateInApp = false
    try {
      const [, inMemoryResetSucceeded] = await Promise.all([client.signOut(), clearUserData()])
      canNavigateInApp = inMemoryResetSucceeded
    } catch (error) {
      logger.error('Error signing out:', { error })
    }
    if (canNavigateInApp) router.push(url)
    else window.location.assign(url)
  }

  if (!session?.user && !sessionPending) {
    return (
      <InviteLayout>
        <InviteStatusCard
          type='login'
          title='You have a plan waiting on Sim'
          description={
            registrationDisabled
              ? 'Sign in with the email this offer was sent to.'
              : 'Create your Sim account with the email this offer was sent to, or sign in.'
          }
          icon='userPlus'
          actions={[
            ...(registrationDisabled
              ? []
              : [
                  {
                    label: 'Create an account',
                    onClick: () => router.push(authLink('/signup', callbackUrl)),
                  },
                ]),
            {
              label: 'I already have an account',
              onClick: () => router.push(authLink('/login', callbackUrl)),
            },
            { label: 'Return to Home', onClick: () => router.push('/') },
          ]}
        />
      </InviteLayout>
    )
  }

  if (sessionPending || (session?.user && (!tokenResolved || detailsQuery.isPending))) {
    return (
      <InviteLayout>
        <InviteStatusCard type='loading' title='' description='Loading offer...' />
      </InviteLayout>
    )
  }

  /** A claim waiting on setup whose session ended asks to sign in again, below. */
  const claimSessionEnded =
    (acceptOffer.isSuccess || details?.status === 'claimed') &&
    isSessionEndedError(detailsQuery.error)
  const queryErrorCode =
    detailsQuery.error && !claimSessionEnded
      ? (apiErrorField(detailsQuery.error, 'error') ?? 'server-error')
      : null
  const acceptErrorCode = acceptOffer.error
    ? (apiErrorField(acceptOffer.error, 'error') ?? 'server-error')
    : null
  const acceptErrorMessage = acceptErrorCode
    ? (apiErrorField(acceptOffer.error, 'message') ??
      ACCEPT_ERROR_MESSAGES[acceptErrorCode] ??
      'The offer could not be claimed. Please try again.')
    : null
  const error =
    (acceptErrorCode && acceptErrorMessage && TERMINAL_ACCEPT_ERRORS.has(acceptErrorCode)
      ? { code: acceptErrorCode, message: acceptErrorMessage }
      : null) ??
    (!acceptOffer.isSuccess && queryErrorCode
      ? {
          code: queryErrorCode,
          message:
            apiErrorField(detailsQuery.error, 'message') ??
            (queryErrorCode === 'email-mismatch'
              ? 'This offer was sent to a different email address.'
              : 'This offer is invalid or no longer available.'),
        }
      : null)
  if (error) {
    const wrongAccount = error.code === 'email-mismatch'
    return (
      <InviteLayout>
        <InviteStatusCard
          type={wrongAccount ? 'warning' : 'error'}
          title={wrongAccount ? 'Wrong account' : 'Offer unavailable'}
          description={
            wrongAccount
              ? registrationDisabled
                ? 'This offer was sent to a different email address. Sign in with that email to claim it.'
                : 'This offer was sent to a different email address. Create an account or sign in with that email to claim it.'
              : error.message
          }
          icon={wrongAccount ? 'userPlus' : 'error'}
          actions={[
            ...(wrongAccount
              ? [
                  ...(registrationDisabled
                    ? []
                    : [{ label: 'Create an account', onClick: () => switchAccount('/signup') }]),
                  {
                    label: 'Sign in with a different account',
                    onClick: () => switchAccount('/login'),
                  },
                ]
              : [{ label: 'Try again', onClick: () => window.location.reload() }]),
            { label: 'Return to Home', onClick: () => router.push('/') },
          ]}
        />
      </InviteLayout>
    )
  }

  if (!details) return null
  if (details.status === 'expired' || details.status === 'revoked') {
    return (
      <InviteLayout>
        <InviteStatusCard
          type='error'
          title={details.status === 'expired' ? 'Offer expired' : 'Offer revoked'}
          description='Ask the Sim team to send a new offer.'
          icon='error'
          actions={[{ label: 'Return to Home', onClick: () => router.push('/') }]}
        />
      </InviteLayout>
    )
  }
  if (acceptOffer.isSuccess || details.status === 'claimed') {
    const planName = SUBSCRIPTION_OFFER_PLAN_NAMES[details.plan]
    if (claimSessionEnded) {
      return (
        <InviteLayout>
          <InviteStatusCard
            type='login'
            title='Sign in again'
            description={`Applying your ${planName} plan signed you out. Sign in with the same account to open your workspace.`}
            icon='userPlus'
            actions={[{ label: 'Sign in', onClick: () => void switchAccount('/login') }]}
          />
        </InviteLayout>
      )
    }
    if (setup?.status === 'failed') {
      return (
        <InviteLayout>
          <InviteStatusCard
            type='error'
            title={`${planName} setup failed`}
            description={`Your organization is created, but setting up its plan failed. Contact ${SIM_SUPPORT_EMAIL} and we'll finish it. This page updates once it's done.`}
            icon='error'
            actions={[{ label: 'Go to Sim', onClick: () => router.push('/') }]}
          />
        </InviteLayout>
      )
    }
    const ready = setup?.status === 'ready'
    const settingUp = setup?.status === 'pending' || setup?.status === 'retrying'
    return (
      <InviteLayout>
        <InviteStatusCard
          type='success'
          title={ready ? `${planName} is ready` : `${planName} is being set up`}
          description={
            ready
              ? 'Your organization and its workspaces are ready.'
              : setup?.status === 'retrying'
                ? 'Setup is taking longer than usual and is retrying on its own. Your workspace opens here once it finishes.'
                : settingUp
                  ? 'Your organization is created. Your workspace opens here once the plan is ready, usually within a few minutes.'
                  : 'Your organization is created. The plan and your workspaces will be ready in a few minutes.'
          }
          icon='success'
          actions={[
            ...(setup?.workspaceId || settingUp
              ? [
                  {
                    label: 'Open workspace',
                    onClick: () => {
                      if (ready) void openClaimedWorkspace(setup.workspaceId)
                    },
                    disabled: settingUp,
                    loading: settingUp,
                  },
                ]
              : []),
            ...(setup?.status === 'pending'
              ? []
              : [{ label: 'Go to Sim', onClick: () => router.push('/') }]),
          ]}
        />
      </InviteLayout>
    )
  }

  const toggle = (workspaceId: string, checked: boolean) => {
    const next = new Set(selectedIds)
    if (checked) next.add(workspaceId)
    else next.delete(workspaceId)
    setSelected(next)
  }

  const accept = () => {
    acceptOffer.mutate(
      { offerId, token, workspaceIds: [...selectedIds] },
      {
        onSuccess: () => sessionStorage.removeItem(storageKey),
      }
    )
  }

  return (
    <InviteLayout>
      <InviteStatusCard
        type='invitation'
        title={`${SUBSCRIPTION_OFFER_PLAN_NAMES[details.plan]} offer`}
        description={
          <OfferSummary
            details={details}
            selected={selectedIds}
            onToggle={toggle}
            error={acceptErrorMessage}
          />
        }
        icon='users'
        actions={[
          {
            label: 'Accept',
            onClick: accept,
            disabled: acceptOffer.isPending || details.acceptanceReview?.canAccept === false,
            loading: acceptOffer.isPending,
          },
          { label: 'Not now', onClick: () => router.push('/') },
        ]}
      />
    </InviteLayout>
  )
}
