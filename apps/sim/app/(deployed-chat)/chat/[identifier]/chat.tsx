'use client'

import dynamic from 'next/dynamic'
import { DeployedChat } from '@/app/(product)/_components/deployed-chat/deployed-chat'

const EmailAuth = dynamic(() => import('@/app/(deployed-chat)/_components/email-auth'))
const PasswordAuth = dynamic(() => import('@/app/(deployed-chat)/_components/password-auth'))
const SSOAuth = dynamic(() => import('@/ee/sso/components/sso-auth'))

const GATES = { email: EmailAuth, password: PasswordAuth, sso: SSOAuth }

interface ChatProps {
  identifier: string
}

/** The chat, behind the sign-in its owner chose for it. */
export function Chat({ identifier }: ChatProps) {
  return (
    <DeployedChat
      identifier={identifier}
      renderGate={(authType) => {
        const Gate = GATES[authType]
        return <Gate identifier={identifier} />
      }}
    />
  )
}
