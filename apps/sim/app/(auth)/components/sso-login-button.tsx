'use client'
import { Icon } from '@sim/emcn/icon'
import { AuthButton as Chip } from '@sim/emcn-auth/button'
import { useRouter } from 'next/navigation'

interface SSOLoginButtonProps {
  disabled?: boolean
  callbackURL?: string
  className?: string
  variant?: 'primary' | 'outline'
}

export function SSOLoginButton({
  disabled,
  callbackURL,
  className,
  variant = 'outline',
}: SSOLoginButtonProps) {
  const router = useRouter()

  const handleSSOClick = () => {
    const ssoUrl = `/sso${callbackURL ? `?callbackUrl=${encodeURIComponent(callbackURL)}` : ''}`
    router.push(ssoUrl)
  }

  return (
    <Chip
      variant={variant === 'primary' ? 'primary' : undefined}
      fullWidth
      disabled={disabled}
      onClick={handleSSOClick}
      className={className}
      leftIcon={() => <Icon name='sign-in' />}
    >
      {variant === 'primary' ? 'Continue with SSO' : 'SSO'}
    </Chip>
  )
}
