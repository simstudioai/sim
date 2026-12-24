'use client'

import { Suspense } from 'react'
import { AuthButton, AuthHeader, AuthLinkButton } from '@sim/auth-ui'
import { getErrorMessage } from '@sim/utils/errors'
import { useSearchParams } from 'next/navigation'
import type { UnsubscribeType } from '@/lib/api/contracts/user'
import { AuthSubmitButton } from '@/app/(auth)/components'
import { InviteLayout } from '@/app/invite/components'
import UnsubscribeLoading from '@/app/unsubscribe/loading'
import { useUnsubscribe, useUnsubscribeMutation } from '@/hooks/queries/unsubscribe'

function UnsubscribeContent() {
  const searchParams = useSearchParams()
  const email = searchParams.get('email')
  const token = searchParams.get('token')

  const hasParams = Boolean(email) && Boolean(token)
  const query = useUnsubscribe(email ?? undefined, token ?? undefined)
  const unsubscribe = useUnsubscribeMutation()

  const data = query.data ?? null
  const loading = hasParams && query.isLoading
  const processing = unsubscribe.isPending
  const unsubscribed = unsubscribe.isSuccess
  const error = !hasParams
    ? 'Missing email or token in URL'
    : query.isError
      ? getErrorMessage(query.error, "Couldn't validate unsubscribe link")
      : unsubscribe.isError
        ? getErrorMessage(unsubscribe.error, "Couldn't process unsubscribe request")
        : null

  const handleUnsubscribe = (type: UnsubscribeType) => {
    if (!email || !token) return
    unsubscribe.mutate({ email, token, type })
  }

  if (loading) return <UnsubscribeLoading />

  if (error) {
    return (
      <InviteLayout>
        <AuthHeader title='Invalid unsubscribe link' description={error} />
        <div className='au:mt-[var(--auth-group-gap)] au:w-full'>
          <AuthLinkButton variant='primary' href='/' fullWidth>
            Back to Sim
          </AuthLinkButton>
        </div>
      </InviteLayout>
    )
  }

  if (data?.isTransactional) {
    return (
      <InviteLayout>
        <AuthHeader
          title='Important account emails'
          description="Emails like password resets and security alerts can't be turned off."
        />
        <div className='au:mt-[var(--auth-group-gap)] au:w-full'>
          <AuthSubmitButton type='button' onClick={() => window.close()} loadingLabel=''>
            Close
          </AuthSubmitButton>
        </div>
      </InviteLayout>
    )
  }

  if (unsubscribed) {
    return (
      <InviteLayout>
        <AuthHeader
          title='Unsubscribed'
          description="You'll stop getting our emails within 48 hours."
        />
        <div className='au:mt-[var(--auth-group-gap)] au:w-full'>
          <AuthSubmitButton type='button' onClick={() => window.close()} loadingLabel=''>
            Close
          </AuthSubmitButton>
        </div>
      </InviteLayout>
    )
  }

  const isAlreadyUnsubscribedFromAll = data?.currentPreferences.unsubscribeAll

  return (
    <InviteLayout>
      <div className='au:space-y-1'>
        <AuthHeader
          title='Email preferences'
          description="Choose which emails you'd like to stop receiving."
        />
        <p className='au:break-all au:text-[var(--auth-secondary)] au:text-control'>
          {data?.email}
        </p>
      </div>

      <div className='au:mt-[var(--auth-group-gap)] au:w-full au:space-y-3'>
        <AuthSubmitButton
          type='button'
          onClick={() => handleUnsubscribe('all')}
          disabled={isAlreadyUnsubscribedFromAll}
          loading={processing}
          loadingLabel='Unsubscribing…'
        >
          {isAlreadyUnsubscribedFromAll
            ? 'Unsubscribed from all emails'
            : 'Unsubscribe from all marketing emails'}
        </AuthSubmitButton>

        <div className='au:py-2 au:text-center'>
          <span className='au:text-[var(--auth-secondary)] au:text-caption'>
            or choose specific types
          </span>
        </div>

        <AuthButton
          fullWidth
          onClick={() => handleUnsubscribe('marketing')}
          disabled={
            processing ||
            isAlreadyUnsubscribedFromAll ||
            data?.currentPreferences.unsubscribeMarketing
          }
          variant='outline'
        >
          {data?.currentPreferences.unsubscribeMarketing
            ? 'Unsubscribed from marketing'
            : 'Unsubscribe from marketing emails'}
        </AuthButton>

        <AuthButton
          fullWidth
          onClick={() => handleUnsubscribe('updates')}
          disabled={
            processing ||
            isAlreadyUnsubscribedFromAll ||
            data?.currentPreferences.unsubscribeUpdates
          }
          variant='outline'
        >
          {data?.currentPreferences.unsubscribeUpdates
            ? 'Unsubscribed from updates'
            : 'Unsubscribe from product updates'}
        </AuthButton>

        <AuthButton
          fullWidth
          onClick={() => handleUnsubscribe('notifications')}
          disabled={
            processing ||
            isAlreadyUnsubscribedFromAll ||
            data?.currentPreferences.unsubscribeNotifications
          }
          variant='outline'
        >
          {data?.currentPreferences.unsubscribeNotifications
            ? 'Unsubscribed from notifications'
            : 'Unsubscribe from notifications'}
        </AuthButton>
      </div>

      <div className='au:mt-[var(--auth-group-gap)]'>
        <p className='au:text-[var(--auth-secondary)] au:text-caption'>
          You'll continue receiving important account emails like password resets and security
          alerts.
        </p>
      </div>
    </InviteLayout>
  )
}

export default function Unsubscribe() {
  return (
    <Suspense fallback={<UnsubscribeLoading />}>
      <UnsubscribeContent />
    </Suspense>
  )
}
