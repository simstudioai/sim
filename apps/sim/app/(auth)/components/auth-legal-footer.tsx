import { AuthLegal } from '@sim/emcn-auth/legal'
import { SIM_SITE_URL } from '@sim/utils/site'

interface AuthLegalFooterProps {
  action: string
}

/** The legal pages live on the public website, which self-hosted deployments do not serve. */
export function AuthLegalFooter({ action }: AuthLegalFooterProps) {
  return (
    <AuthLegal
      action={action}
      termsHref={`${SIM_SITE_URL}/terms`}
      privacyHref={`${SIM_SITE_URL}/privacy`}
    />
  )
}
