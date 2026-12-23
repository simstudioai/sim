'use client'
import { AuthButton as Chip, AuthIcon } from '@sim/auth-ui'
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
      variant={variant === 'primary' ? 'primary' : 'provider'}
      fullWidth
      disabled={disabled}
      onClick={handleSSOClick}
      className={className}
      leftIcon={() => <AuthIcon name='lock' />}
    >
      {variant === 'primary' ? 'Continue with SSO' : 'SSO'}
    </Chip>
  )
}
