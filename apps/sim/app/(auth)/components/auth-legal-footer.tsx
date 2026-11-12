import { AuthLegal } from '@sim/emcn-auth/legal'
import { SIM_SITE_URL } from '@sim/utils/site'
import { getBrandConfig } from '@/ee/whitelabeling'

interface AuthLegalFooterProps {
  action: string
}
export function AuthLegalFooter({ action }: AuthLegalFooterProps) {
  const brand = getBrandConfig()
  return (
    <AuthLegal
      action={action}
      termsHref={brand.termsUrl || `${SIM_SITE_URL}/terms`}
      privacyHref={brand.privacyUrl || `${SIM_SITE_URL}/privacy`}
    />
  )
}
