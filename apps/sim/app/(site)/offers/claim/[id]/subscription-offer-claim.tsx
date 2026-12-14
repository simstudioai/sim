'use client'

import { useEffect, useRef, useState } from 'react'
import { AuthFormMessage } from '@sim/emcn-auth/feedback'
import { SIM_SUPPORT_EMAIL } from '@sim/utils/site'
import { useQueryClient } from '@tanstack/react-query'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { ApiClientError } from '@/lib/api/client/errors'
import {
  SUBSCRIPTION_OFFER_PLAN_NAMES,
  type SubscriptionOfferDetails,
} from '@/lib/api/contracts/subscription-offers'
import { useSession } from '@/lib/auth/client'
import { signOutAndRedirect } from '@/lib/auth/sign-out'
import { formatSponsorshipDate } from '@/lib/billing/sponsorships/dates'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import { InviteLayout, InviteStatusCard } from '@/app/(site)/invite/components'
import {
  isSessionEndedError,
  refreshAfterOfferSetup,
  useAcceptSubscriptionOffer,
  useSubscriptionOfferDetails,
} from '@/hooks/queries/subscription-offers'

const SETUP_DESCRIPTIONS = {
  pending: 'This usually takes a few minutes.',
  retrying: 'Setup is taking longer than usual.',
  ready: null,
} as const
/** A claimed offer whose setup cannot be read. */
const NO_SETUP_DESCRIPTION = 'Your plan and workspaces will be ready in a few minutes.'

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
  unavailable: 'This offer can’t be accepted yet. Try again later.',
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

/** What accepting makes the viewer: the card's description, inline in its paragraph. */
function OfferTerms({ details }: { details: SubscriptionOfferDetails }) {
  const organization = details.organizationName ? (
    <strong>{details.organizationName}</strong>
  ) : (
    'a new organization'
  )
  return (
    <>
      Accept to become the owner of {organization} on{' '}
      {`${SUBSCRIPTION_OFFER_PLAN_NAMES[details.plan]}.`}
      {details.kind === 'paid' && ' Billing starts only after you accept.'}
    </>
  )
}

/** The offer's figures, the workspaces to bring into it, and why it cannot be accepted, if it cannot. */
function OfferSummary({ details, selected, onToggle, error }: OfferSummaryProps) {
  const workspaces = details.workspaces ?? []
  return (
    <div className='au:flex au:flex-col au:gap-[var(--auth-group-gap)]'>
      <div className='au:flex au:flex-col au:gap-2 au:rounded-[var(--auth-control-radius)] au:border au:border-[var(--auth-border)] au:p-4 au:tabular-nums'>
        {details.kind === 'paid' && details.invoiceAmountUsd !== null && (
          <span className='au:flex au:justify-between au:gap-4'>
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
          <span className='au:flex au:justify-between au:gap-4'>
            <span>Sponsored until</span>
            <strong>{formatSponsorshipDate(details.endsAt)}</strong>
          </span>
        )}
        <span className='au:flex au:justify-between au:gap-4'>
          <span>Seats</span>
          <strong>{details.seats.toLocaleString()}</strong>
        </span>
        {details.invitationCount > 0 && (
          <span className='au:flex au:justify-between au:gap-4'>
            <span>People invited after activation</span>
            <strong>{details.invitationCount.toLocaleString()}</strong>
          </span>
        )}
      </div>
      {workspaces.length === 0 ? (
        <p className='au:text-pretty au:text-center'>
          A new workspace will be created for the organization.
        </p>
      ) : (
        <fieldset className='au:flex au:flex-col au:gap-2 au:rounded-[var(--auth-control-radius)] au:border au:border-[var(--auth-border)] au:p-4'>
          <legend className='au:text-[var(--auth-secondary)]'>Workspaces to bring</legend>
          {workspaces.map((workspace) => (
            <label key={workspace.id} className='au:flex au:items-center au:gap-2'>
              <input
                type='checkbox'
                className='au:size-4 au:shrink-0 au:accent-[var(--auth-accent)]'
                checked={selected.has(workspace.id)}
                onChange={(event) => onToggle(workspace.id, event.target.checked)}
              />
              <span className='au:min-w-0 au:flex-1 au:truncate'>{workspace.name}</span>
              {workspace.archived && (
                <span className='au:text-[var(--auth-secondary)] au:text-caption'>Archived</span>
              )}
            </label>
          ))}
        </fieldset>
      )}
      {details.acceptanceReview?.reason && (
        <AuthFormMessage type='info' align='center'>
          {details.acceptanceReview.reason}
        </AuthFormMessage>
      )}
      {error && (
        <AuthFormMessage type='error' align='center'>
          {error}
        </AuthFormMessage>
      )}
    </div>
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
  const claimed = acceptOffer.isSuccess || details?.status === 'claimed'
  // Until the claim's own read returns, a claim just made here is setting up.
  const setupStatus = details?.setup?.status ?? (acceptOffer.isSuccess ? 'pending' : null)
  const setupWorkspaceId = details?.setup?.workspaceId ?? null
  const openedSetupRef = useRef(false)

  const openClaimedWorkspace = async (workspaceId: string | null) => {
    if (openedSetupRef.current) return
    openedSetupRef.current = true
    await refreshAfterOfferSetup(queryClient)
    router.push(workspaceId ? `/workspace/${workspaceId}/home` : '/')
  }

  useEffect(() => {
    if (acceptOffer.isSuccess && setupStatus === 'ready') {
      void openClaimedWorkspace(setupWorkspaceId)
    }
  }, [acceptOffer.isSuccess, setupStatus, setupWorkspaceId])

  const switchAccount = (path: '/login' | '/signup') =>
    signOutAndRedirect(router.push, authLink(path, callbackUrl))

  // Applying an Enterprise plan signs its owner out, which a claim waiting on setup sees as a
  // missing session or a refused setup read.
  const claimSessionEnded =
    (acceptOffer.isSuccess && !session?.user && !sessionPending) ||
    (claimed && isSessionEndedError(detailsQuery.error))
  if (claimSessionEnded) {
    return (
      <InviteLayout>
        <InviteStatusCard
          type='login'
          title='Sign in again'
          description='Applying your plan signed you out. Sign in with the same account to open your workspace.'
          icon='userPlus'
          actions={[{ label: 'Sign in', onClick: () => switchAccount('/login') }]}
        />
      </InviteLayout>
    )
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
              : 'Create an account or sign in with the email this offer was sent to.'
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
            { label: 'Return home', onClick: () => router.push('/') },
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

  const queryErrorCode = detailsQuery.error
    ? (apiErrorField(detailsQuery.error, 'error') ?? 'server-error')
    : null
  const acceptErrorCode = acceptOffer.error
    ? (apiErrorField(acceptOffer.error, 'error') ?? 'server-error')
    : null
  const acceptErrorMessage = acceptErrorCode
    ? (apiErrorField(acceptOffer.error, 'message') ??
      ACCEPT_ERROR_MESSAGES[acceptErrorCode] ??
      'Failed to claim the offer. Try again.')
    : null
  const error =
    (acceptErrorCode && acceptErrorMessage && TERMINAL_ACCEPT_ERRORS.has(acceptErrorCode)
      ? { code: acceptErrorCode, message: acceptErrorMessage }
      : null) ??
    (!acceptOffer.isSuccess && !details && queryErrorCode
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
              ? `This offer was sent to a different email address. ${registrationDisabled ? 'Sign in' : 'Create an account or sign in'} with that email to claim it.`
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
            { label: 'Return home', onClick: () => router.push('/') },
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
          actions={[{ label: 'Return home', onClick: () => router.push('/') }]}
        />
      </InviteLayout>
    )
  }
  if (claimed) {
    const planName = SUBSCRIPTION_OFFER_PLAN_NAMES[details.plan]
    if (setupStatus === 'failed') {
      return (
        <InviteLayout>
          <InviteStatusCard
            type='error'
            title={`${planName} setup failed`}
            description={`Your organization is created. Contact ${SIM_SUPPORT_EMAIL} to finish setting up its plan.`}
            icon='error'
            actions={[{ label: 'Go to Sim', onClick: () => router.push('/') }]}
          />
        </InviteLayout>
      )
    }
    const settingUp = setupStatus === 'pending' || setupStatus === 'retrying'
    return (
      <InviteLayout>
        <InviteStatusCard
          type='success'
          title={setupStatus === 'ready' ? `${planName} is ready` : `${planName} is being set up`}
          description={setupStatus ? SETUP_DESCRIPTIONS[setupStatus] : NO_SETUP_DESCRIPTION}
          icon='success'
          actions={[
            ...(setupWorkspaceId || settingUp
              ? [
                  {
                    label: 'Open workspace',
                    onClick: () => void openClaimedWorkspace(setupWorkspaceId),
                    loading: settingUp,
                  },
                ]
              : []),
            ...(setupStatus === 'pending'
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
        description={<OfferTerms details={details} />}
        details={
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
