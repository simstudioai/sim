'use client'

import { type FormEvent, useRef, useState } from 'react'
import {
  AuthButton,
  AuthCheckbox,
  AuthLinkButton,
  AuthOTP,
  AuthOTPGroup,
  AuthOTPSlot,
  AuthStack,
  AuthStatusContent,
  cn,
} from '@sim/auth-ui'
import { createLogger } from '@sim/logger'
import { useSearchParams } from 'next/navigation'
import {
  BACKUP_CODE_MAX_LENGTH,
  describeTwoFactorError,
  isExpiredTwoFactorChallenge,
  normalizeBackupCode,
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
 * - `expired`: the pending sign-in is gone or used up; only signing in again helps
 */
type Step =
  | { kind: 'setup-intro' }
  | { kind: 'setup-scan'; enrollment: TwoFactorEnrollment }
  | { kind: 'code' }
  | { kind: 'expired'; message: string }

type CodeMethod = 'totp' | 'backup'

/** The shared two-factor messages are one-line product copy; this page writes sentences. */
function asSentence(text: string): string {
  return !text || /[.…?!]$/.test(text) ? text : `${text}.`
}

const CODE_INPUT_ID = 'two-factor-code'
const TRUST_DEVICE_ID = 'two-factor-trust-device'
/** The expired screen's title already says to sign in again, so its reasons stop short of that. */
const EXPIRED_REASONS: Record<string, string> = {
  INVALID_TWO_FACTOR_COOKIE: 'Your sign-in expired or was already completed.',
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: 'Too many incorrect codes were entered.',
}
const NO_CHALLENGE_MESSAGE = EXPIRED_REASONS.INVALID_TWO_FACTOR_COOKIE

interface TwoFactorFormProps {
  /** Whether the browser holds a pending sign-in; without one no code can succeed. */
  hasPendingChallenge: boolean
}

/**
 * Finishes a sign-in that needs a second factor. The first factor already passed; a signed
 * cookie holds the pending sign-in for ten minutes, and the code entered here turns it into a
 * session. Members whose organization requires two-factor set up their authenticator app here
 * first.
 */
export function TwoFactorForm({ hasPendingChallenge }: TwoFactorFormProps) {
  const searchParams = useSearchParams()
  const callbackUrlParam = searchParams.get('callbackUrl')
  const isValidCallbackUrl = callbackUrlParam ? validateCallbackUrl(callbackUrlParam) : false
  const callbackUrl = isValidCallbackUrl && callbackUrlParam ? callbackUrlParam : null
  const destination = callbackUrl ?? DEFAULT_POST_AUTH_ROUTE
  const signInHref = buildAuthCrossLink('/login', {
    callbackUrl,
    isInviteFlow: destination.startsWith('/invite/'),
  })

  const [step, setStep] = useState<Step>(() => {
    if (!hasPendingChallenge) return { kind: 'expired', message: NO_CHALLENGE_MESSAGE }
    return searchParams.get('setup') === '1' ? { kind: 'setup-intro' } : { kind: 'code' }
  })
  const [method, setMethod] = useState<CodeMethod>('totp')
  const [code, setCode] = useState('')
  /** Read on submit, not tracked in state, so a box ticked before hydration counts as it looks. */
  const trustDeviceRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** Auto-submit on the sixth digit and Enter can both fire; only the first request counts. */
  const inFlightRef = useRef(false)
  const redirectingRef = useRef(false)

  const startSetup = useStartRequiredTwoFactorSetup()
  const verify = useVerifyTwoFactorChallenge()

  const expire = (failure: unknown) =>
    setStep({
      kind: 'expired',
      message: EXPIRED_REASONS[readTwoFactorErrorCode(failure) ?? ''] ?? NO_CHALLENGE_MESSAGE,
    })

  const handleStartSetup = () => {
    setError(null)
    startSetup.mutate(undefined, {
      onSuccess: (enrollment) => {
        setCode('')
        setStep({ kind: 'setup-scan', enrollment })
      },
      onError: (setupError) => {
        if (isExpiredTwoFactorChallenge(setupError)) {
          expire(setupError)
          return
        }
        if (readTwoFactorErrorCode(setupError) === 'TWO_FACTOR_ALREADY_ENABLED') {
          setNotice(asSentence(describeTwoFactorError(setupError, '')))
          setStep({ kind: 'code' })
          return
        }
        logger.warn('Could not start required two-factor setup', { error: setupError })
        setError(asSentence(describeTwoFactorError(setupError, "Couldn't start setup. Try again.")))
      },
    })
  }

  const activeMethod: CodeMethod = step.kind === 'setup-scan' ? 'totp' : method
  const busy = verify.isPending || verify.isSuccess
  const submittedCode =
    activeMethod === 'totp' ? normalizeTotpCode(code) : normalizeBackupCode(code)
  const isComplete =
    activeMethod === 'totp' ? submittedCode.length === TOTP_CODE_LENGTH : submittedCode.length > 0

  const submit = (rawCode: string) => {
    const submitted =
      activeMethod === 'totp' ? normalizeTotpCode(rawCode) : normalizeBackupCode(rawCode)
    const complete =
      activeMethod === 'totp' ? submitted.length === TOTP_CODE_LENGTH : submitted.length > 0
    if (!complete || inFlightRef.current || redirectingRef.current) return
    inFlightRef.current = true
    setError(null)
    setNotice(null)
    if (callbackUrlParam && !isValidCallbackUrl) {
      logger.warn('Invalid callback URL detected and blocked:', { url: callbackUrlParam })
    }
    verify.mutate(
      {
        code: submitted,
        method: activeMethod,
        trustDevice: trustDeviceRef.current?.checked ?? false,
      },
      {
        onSuccess: () => {
          redirectingRef.current = true
          /** A document navigation, like login's, so the workspace shell initializes its own theme store. */
          window.location.href = destination
        },
        onError: (verifyError) => {
          if (redirectingRef.current) return
          if (isExpiredTwoFactorChallenge(verifyError)) {
            expire(verifyError)
            return
          }
          setError(
            asSentence(describeTwoFactorError(verifyError, "Couldn't verify the code. Try again."))
          )
          setCode('')
          requestAnimationFrame(() => document.getElementById(CODE_INPUT_ID)?.focus())
        },
        onSettled: () => {
          inFlightRef.current = false
        },
      }
    )
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    submit(code)
  }

  if (step.kind === 'expired') {
    return (
      <AuthStatusContent title='Sign in again' description={step.message}>
        <AuthLinkButton href={signInHref} variant='primary'>
          Sign in
        </AuthLinkButton>
      </AuthStatusContent>
    )
  }

  if (step.kind === 'setup-intro') {
    return (
      <AuthStack>
        <AuthHeader
          title='Set up two-factor authentication'
          description='Your organization requires two-factor authentication.'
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
        <p className='au:text-[var(--auth-secondary)] au:text-caption'>
          If you already added Sim to your authenticator app, remove that entry first.
        </p>
        <AuthNavPrompt href={signInHref} linkLabel='Back to sign in' />
      </AuthStack>
    )
  }

  const isSetup = step.kind === 'setup-scan'

  return (
    <AuthStack>
      <AuthHeader
        title={isSetup ? 'Scan the QR code' : 'Two-factor authentication'}
        description={
          isSetup
            ? 'Use your authenticator app, then enter the 6‑digit code it shows.'
            : activeMethod === 'totp'
              ? 'Enter the 6‑digit code from your authenticator app.'
              : 'Enter one of your saved backup codes.'
        }
      />

      {isSetup && <SetupDetails enrollment={step.enrollment} />}

      <form onSubmit={handleSubmit} className='au:space-y-[var(--auth-group-gap)]'>
        <AuthField
          htmlFor={CODE_INPUT_ID}
          label={activeMethod === 'totp' ? 'Authentication code' : 'Backup code'}
          errors={error ? [error] : undefined}
          action={
            isSetup ? undefined : (
              <AuthTextLink
                disabled={busy}
                className='au:text-caption'
                onClick={() => {
                  setMethod(method === 'totp' ? 'backup' : 'totp')
                  setCode('')
                  setError(null)
                }}
              >
                {method === 'totp' ? 'Use a backup code instead' : 'Use authenticator app instead'}
              </AuthTextLink>
            )
          }
        >
          {activeMethod === 'totp' ? (
            <AuthOTP
              id={CODE_INPUT_ID}
              name='code'
              maxLength={TOTP_CODE_LENGTH}
              value={code}
              autoFocus={!isSetup}
              readOnly={busy}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${CODE_INPUT_ID}-errors` : undefined}
              pasteTransformer={normalizeTotpCode}
              onChange={(value) => {
                setCode(normalizeTotpCode(value))
                setError(null)
              }}
              onComplete={submit}
            >
              <AuthOTPGroup>
                {Array.from({ length: TOTP_CODE_LENGTH }, (_, index) => (
                  <AuthOTPSlot key={index} index={index} />
                ))}
              </AuthOTPGroup>
            </AuthOTP>
          ) : (
            <AuthInput
              id={CODE_INPUT_ID}
              name='code'
              autoFocus
              autoComplete='off'
              autoCapitalize='none'
              autoCorrect='off'
              spellCheck={false}
              maxLength={BACKUP_CODE_MAX_LENGTH}
              placeholder='xxxxx-xxxxx'
              value={code}
              readOnly={busy}
              error={Boolean(error)}
              onChange={(event) => {
                setCode(event.target.value)
                setError(null)
              }}
            />
          )}
        </AuthField>

        <label
          htmlFor={TRUST_DEVICE_ID}
          className={cn(
            'au:flex au:items-center au:gap-2 au:text-[var(--auth-secondary)] au:text-caption',
            busy && 'au:opacity-[var(--auth-disabled)]'
          )}
        >
          <AuthCheckbox id={TRUST_DEVICE_ID} ref={trustDeviceRef} disabled={busy} />
          Don't ask again on this device for 30 days
        </label>

        {notice && <AuthFormMessage type='info'>{notice}</AuthFormMessage>}

        <AuthSubmitButton
          loading={busy}
          loadingLabel={verify.isSuccess ? 'Signing in…' : 'Verifying…'}
          disabled={!isComplete}
        >
          {isSetup ? 'Verify and continue' : 'Verify'}
        </AuthSubmitButton>
      </form>

      <AuthNavPrompt href={signInHref} linkLabel='Back to sign in' />
    </AuthStack>
  )
}
