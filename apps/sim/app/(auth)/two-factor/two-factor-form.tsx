'use client'

import { type FormEvent, useState } from 'react'
import { AuthButton, AuthLinkButton, AuthStack } from '@sim/auth-ui'
import { createLogger } from '@sim/logger'
import { useSearchParams } from 'next/navigation'
import {
  describeTwoFactorError,
  isExpiredTwoFactorChallenge,
  normalizeTotpCode,
  readTwoFactorErrorCode,
  TOTP_CODE_LENGTH,
  type TwoFactorEnrollment,
} from '@/components/two-factor'
import { validateCallbackUrl } from '@/lib/core/security/input-validation'
import { buildAuthCrossLink, DEFAULT_POST_AUTH_ROUTE } from '@/app/(auth)/auth-redirect'
import {
  AuthField,
  AuthFormMessage,
  AuthHeader,
  AuthInput,
  AuthNavPrompt,
  AuthSubmitButton,
  AuthTextLink,
} from '@/app/(auth)/components'
import { SetupDetails } from '@/app/(auth)/two-factor/setup-details'
import {
  useStartRequiredTwoFactorSetup,
  useVerifyTwoFactorChallenge,
} from '@/hooks/queries/two-factor'

const logger = createLogger('TwoFactorForm')

/**
 * Where the challenged sign-in stands.
 * - `setup-intro`: the organization requires two-factor and the person has not started setup
 * - `setup-scan`: a new secret is on screen, waiting for its first code
 * - `code`: an enrolled person enters an authenticator or backup code
 * - `expired`: the pending sign-in is gone; only signing in again helps
 */
type Step =
  | { kind: 'setup-intro' }
  | { kind: 'setup-scan'; enrollment: TwoFactorEnrollment }
  | { kind: 'code' }
  | { kind: 'expired' }

type CodeMethod = 'totp' | 'backup'

const CODE_INPUT_ID = 'two-factor-code'

/**
 * Finishes a sign-in that needs a second factor. The first factor already passed; a signed
 * cookie holds the pending sign-in for ten minutes, and the code entered here turns it into a
 * session. Members whose organization requires two-factor set up their authenticator app here
 * first.
 */
export function TwoFactorForm() {
  const searchParams = useSearchParams()
  const callbackUrlParam = searchParams.get('callbackUrl')
  const isValidCallbackUrl = callbackUrlParam ? validateCallbackUrl(callbackUrlParam) : false
  const callbackUrl = isValidCallbackUrl && callbackUrlParam ? callbackUrlParam : null
  const destination = callbackUrl ?? DEFAULT_POST_AUTH_ROUTE
  const signInHref = buildAuthCrossLink('/login', {
    callbackUrl,
    isInviteFlow: destination.startsWith('/invite/'),
  })

  const [step, setStep] = useState<Step>(() =>
    searchParams.get('setup') === '1' ? { kind: 'setup-intro' } : { kind: 'code' }
  )
  const [method, setMethod] = useState<CodeMethod>('totp')
  const [code, setCode] = useState('')
  const [trustDevice, setTrustDevice] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const startSetup = useStartRequiredTwoFactorSetup()
  const verify = useVerifyTwoFactorChallenge()

  const handleStartSetup = () => {
    setError(null)
    startSetup.mutate(undefined, {
      onSuccess: (enrollment) => {
        setCode('')
        setStep({ kind: 'setup-scan', enrollment })
      },
      onError: (setupError) => {
        if (isExpiredTwoFactorChallenge(setupError)) {
          setStep({ kind: 'expired' })
          return
        }
        if (readTwoFactorErrorCode(setupError) === 'TWO_FACTOR_ALREADY_ENABLED') {
          setNotice(describeTwoFactorError(setupError, ''))
          setStep({ kind: 'code' })
          return
        }
        logger.warn('Could not start required two-factor setup', { error: setupError })
        setError(describeTwoFactorError(setupError, 'Could not start setup. Try again.'))
      },
    })
  }

  const activeMethod: CodeMethod = step.kind === 'setup-scan' ? 'totp' : method
  const submittedCode = activeMethod === 'totp' ? normalizeTotpCode(code) : code.trim()
  const canSubmit =
    activeMethod === 'totp' ? submittedCode.length === TOTP_CODE_LENGTH : submittedCode.length > 0
  const redirecting = verify.isSuccess

  const handleVerify = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit || verify.isPending || redirecting) return
    setError(null)
    setNotice(null)
    if (callbackUrlParam && !isValidCallbackUrl) {
      logger.warn('Invalid callback URL detected and blocked:', { url: callbackUrlParam })
    }
    verify.mutate(
      { code: submittedCode, method: activeMethod, trustDevice },
      {
        onSuccess: () => {
          /** A document navigation, like login's, so the workspace shell initializes its own theme store. */
          window.location.href = destination
        },
        onError: (verifyError) => {
          if (isExpiredTwoFactorChallenge(verifyError)) {
            setStep({ kind: 'expired' })
            return
          }
          setError(describeTwoFactorError(verifyError, 'Could not verify the code. Try again.'))
          setCode('')
        },
      }
    )
  }

  if (step.kind === 'expired') {
    return (
      <AuthStack>
        <AuthHeader title='Your sign-in expired' description='Sign in again to continue.' />
        <AuthLinkButton href={signInHref} variant='primary' fullWidth>
          Sign in again
        </AuthLinkButton>
      </AuthStack>
    )
  }

  if (step.kind === 'setup-intro') {
    return (
      <AuthStack>
        <AuthHeader
          title='Set up two-factor authentication'
          description='Your organization requires two-factor authentication. Set up an authenticator app to continue.'
        />
        {error && <AuthFormMessage type='error'>{error}</AuthFormMessage>}
        <AuthButton
          variant='primary'
          fullWidth
          onClick={handleStartSetup}
          loading={startSetup.isPending}
          loadingLabel='Setting up…'
        >
          Set up authenticator app
        </AuthButton>
        <AuthNavPrompt href={signInHref} linkLabel='Back to sign in' />
      </AuthStack>
    )
  }

  const isSetup = step.kind === 'setup-scan'
  const codeLabel = activeMethod === 'totp' ? 'Authentication code' : 'Backup code'

  return (
    <AuthStack>
      <AuthHeader
        title={isSetup ? 'Scan the QR code' : 'Two-factor authentication'}
        description={
          isSetup
            ? 'Scan this code with your authenticator app, then enter the 6-digit code it shows.'
            : activeMethod === 'totp'
              ? 'Enter the 6-digit code from your authenticator app.'
              : 'Enter one of the backup codes you saved when you set up two-factor authentication.'
        }
      />

      {isSetup && <SetupDetails enrollment={step.enrollment} />}

      <form onSubmit={handleVerify} className='au:space-y-[var(--auth-group-gap)]'>
        <AuthField htmlFor={CODE_INPUT_ID} label={codeLabel}>
          <AuthInput
            key={activeMethod}
            id={CODE_INPUT_ID}
            name='code'
            autoFocus={!isSetup}
            autoComplete='one-time-code'
            autoCapitalize='none'
            autoCorrect='off'
            spellCheck={false}
            inputMode={activeMethod === 'totp' ? 'numeric' : 'text'}
            maxLength={activeMethod === 'totp' ? TOTP_CODE_LENGTH : undefined}
            value={code}
            disabled={verify.isPending || redirecting}
            error={Boolean(error)}
            onChange={(event) => {
              setCode(
                activeMethod === 'totp' ? normalizeTotpCode(event.target.value) : event.target.value
              )
              setError(null)
            }}
          />
        </AuthField>

        <label className='au:flex au:items-center au:gap-2 au:text-[var(--auth-secondary)] au:text-caption'>
          <input
            type='checkbox'
            className='au:size-4 au:shrink-0 au:accent-[var(--auth-accent)]'
            checked={trustDevice}
            disabled={verify.isPending || redirecting}
            onChange={(event) => setTrustDevice(event.target.checked)}
          />
          Don’t ask again on this device for 30 days
        </label>

        {notice && <AuthFormMessage type='info'>{notice}</AuthFormMessage>}
        {error && <AuthFormMessage type='error'>{error}</AuthFormMessage>}

        <AuthSubmitButton
          loading={verify.isPending || redirecting}
          loadingLabel={redirecting ? 'Signing in…' : 'Verifying…'}
          disabled={!canSubmit}
        >
          {isSetup ? 'Verify and continue' : 'Verify'}
        </AuthSubmitButton>
      </form>

      {!isSetup && (
        <div className='au:flex au:justify-center'>
          <AuthTextLink
            disabled={verify.isPending || redirecting}
            onClick={() => {
              setMethod(method === 'totp' ? 'backup' : 'totp')
              setCode('')
              setError(null)
            }}
          >
            {method === 'totp' ? 'Use a backup code instead' : 'Use your authenticator app instead'}
          </AuthTextLink>
        </div>
      )}

      <AuthNavPrompt href={signInHref} linkLabel='Back to sign in' />
    </AuthStack>
  )
}
