'use client'

import { requestJson } from '@/lib/api/client/request'
import { chatSSOContract } from '@/lib/api/contracts/chats'
import { SsoEligibilityGate } from '@/app/(auth)/components'

interface SSOAuthProps {
  identifier: string
}

/** The single sign-on gate in front of a deployed chat. */
export default function SSOAuth({ identifier }: SSOAuthProps) {
  return (
    <SsoEligibilityGate
      title='SSO authentication'
      description='This chat requires SSO authentication'
      deniedMessage='Email not authorized for this chat'
      callbackUrl={`/chat/${identifier}`}
      check={async (email) => {
        const { eligible } = await requestJson(chatSSOContract, {
          params: { identifier },
          body: { email },
        })
        return eligible
      }}
    />
  )
}
