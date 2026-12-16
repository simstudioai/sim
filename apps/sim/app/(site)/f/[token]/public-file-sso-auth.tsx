'use client'

import { requestJson } from '@/lib/api/client/request'
import { publicFileSSOContract } from '@/lib/api/contracts/public-shares'
import { SsoEligibilityGate } from '@/app/(auth)/components'

interface PublicFileSSOAuthProps {
  token: string
}

/** The single sign-on gate in front of a protected public file share. */
export function PublicFileSSOAuth({ token }: PublicFileSSOAuthProps) {
  return (
    <SsoEligibilityGate
      title='SSO required'
      description='Sign in with SSO to view this file'
      deniedMessage='Email not authorized for this file.'
      callbackUrl={`/f/${token}`}
      check={async (email) => {
        const { eligible } = await requestJson(publicFileSSOContract, {
          params: { token },
          body: { email },
        })
        return eligible
      }}
    />
  )
}
