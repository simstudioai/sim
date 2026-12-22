'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Dialog } from '@sim/emcn/dialog'
import { TextAreaField, TextField } from '@sim/emcn/field'
import { CopyField, SecretField } from '@sim/emcn/field/value-fields'
import { FailureNotice } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import { TwoFactorQrCode } from '@/components/two-factor/qr-code'
import { toast } from '@/lib/toast/sink'
import { SettingsRow } from '@/app/(product)/_components/settings-parts/settings-section'
import {
  type AccountTwoFactor,
  BACKUP_CODES_HINT,
  normalizeTotpCode,
  readTotpSecret,
  type StepUpAction,
  type StepUpResult,
  TOTP_CODE_LENGTH,
  type TwoFactorEnrollment,
  useAccountTwoFactor,
} from '@/app/(product)/_lib/data/two-factor'
import styles from '@/app/(product)/o/[organizationId]/settings/_components/sections/general/account-section.module.css'

const STEP_UP: Record<StepUpAction, { title: string; description: string; confirmLabel: string }> =
  {
    disable: {
      title: 'Turn off two-factor authentication',
      description: 'Sign-in stops asking for a code from your authenticator app',
      confirmLabel: 'Turn off',
    },
    regenerate: {
      title: 'Regenerate backup codes',
      description: 'Your current backup codes stop working',
      confirmLabel: 'Regenerate',
    },
    replace: {
      title: 'Change authenticator app',
      description: 'Your current authenticator app and backup codes stop working when you continue',
      confirmLabel: 'Continue',
    },
  }

function rowDescription(twoFactor: AccountTwoFactor): string {
  if (!twoFactor.enabled) return 'Ask for a code from your authenticator app when you sign in'
  return twoFactor.required
    ? 'On and required by your organization: sign-in asks for a code from your authenticator app'
    : 'On: sign-in asks for a code from your authenticator app'
}

interface TwoFactorRowProps {
  organizationId: string
  /** Leaves every change unavailable, where nothing could run it. */
  unavailable?: boolean
}

/**
 * The signed-in person's own two-factor authentication: set it up with an authenticator app, and
 * once it is on, change the app, regenerate the backup codes or turn it off. Each change asks for a
 * current code, and the password when the account has one.
 */
export function TwoFactorRow({ organizationId, unavailable }: TwoFactorRowProps) {
  const twoFactor = useAccountTwoFactor(unavailable ? null : organizationId)
  const [dialog, setDialog] = useState<'setup' | StepUpAction | null>(null)
  const [enrollment, setEnrollment] = useState<TwoFactorEnrollment | null>(null)
  const [starting, setStarting] = useState(false)

  // Without a password nothing guards setup, so the secret is minted before the dialog opens.
  async function setUp() {
    if (twoFactor.hasPassword) {
      setDialog('setup')
      return
    }
    setStarting(true)
    try {
      setEnrollment(await twoFactor.start())
      setDialog('setup')
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to start two-factor setup'))
    } finally {
      setStarting(false)
    }
  }

  function close() {
    setDialog(null)
    setEnrollment(null)
  }

  return (
    <>
      {twoFactor.status === 'error' && (
        <FailureNotice
          message='Failed to load your two-factor authentication'
          retrying={twoFactor.retrying}
          onRetry={twoFactor.retry}
        />
      )}
      <SettingsRow label='Two-factor authentication' description={rowDescription(twoFactor)}>
        {twoFactor.status === 'ready' &&
          (twoFactor.enabled ? (
            <>
              <Button iconLeft='I065' onClick={() => setDialog('regenerate')}>
                Regenerate backup codes
              </Button>
              <Button iconLeft='I036' onClick={() => setDialog('replace')}>
                Change authenticator app
              </Button>
              {!twoFactor.required && (
                <Button iconLeft='I105' variant='destructive' onClick={() => setDialog('disable')}>
                  Turn off
                </Button>
              )}
            </>
          ) : (
            <Button iconLeft='I074' disabled={starting} onClick={() => void setUp()}>
              {starting ? 'Setting up…' : 'Set up'}
            </Button>
          ))}
      </SettingsRow>
      {dialog === 'setup' && (
        <SetupDialog twoFactor={twoFactor} initial={enrollment} onClose={close} />
      )}
      {(dialog === 'disable' || dialog === 'regenerate' || dialog === 'replace') && (
        <StepUpDialog action={dialog} twoFactor={twoFactor} onClose={close} />
      )}
    </>
  )
}

interface SetupDialogProps {
  twoFactor: AccountTwoFactor
  /** Null while the password still has to unlock setup. */
  initial: TwoFactorEnrollment | null
  onClose: () => void
}

function SetupDialog({ twoFactor, initial, onClose }: SetupDialogProps) {
  const [enrollment, setEnrollment] = useState(initial)
  const [password, setPassword] = useState('')
  const title = 'Set up two-factor authentication'
  if (enrollment) {
    return (
      <ProveSecretDialog
        title={title}
        description='Scan the QR code with your authenticator app, then enter the code it shows'
        enrollment={enrollment}
        confirmLabel='Turn on'
        successMessage='Two-factor authentication is on'
        twoFactor={twoFactor}
        onClose={onClose}
      />
    )
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={title}
      description='Enter your password to set up an authenticator app'
      confirmLabel='Continue'
      confirmDisabled={!password}
      onConfirm={async () => {
        setEnrollment(await twoFactor.start(password))
        return false
      }}
    >
      <SecretField
        label='Password'
        placeholder='Enter your password'
        autoComplete='current-password'
        value={password}
        onChange={setPassword}
      />
    </Dialog>
  )
}

interface ProveSecretDialogProps {
  title: string
  description: string
  enrollment: TwoFactorEnrollment
  confirmLabel: string
  successMessage: string
  /** Names the quiet action Close once the old factor is gone, since nothing is undone. */
  cancelLabel?: string
  twoFactor: AccountTwoFactor
  /** Runs once the new secret is proven. */
  onClose: () => void
  /** Runs on Close or a dismissal; defaults to `onClose`. */
  onDismiss?: () => void
}

/** Shows a newly minted secret and proves it with its first code. */
function ProveSecretDialog({
  title,
  description,
  enrollment,
  confirmLabel,
  successMessage,
  cancelLabel,
  twoFactor,
  onClose,
  onDismiss = onClose,
}: ProveSecretDialogProps) {
  const [code, setCode] = useState('')
  const setupKey = readTotpSecret(enrollment.totpURI)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onDismiss()
      }}
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      confirmDisabled={code.length !== TOTP_CODE_LENGTH}
      cancelLabel={cancelLabel}
      onConfirm={async () => {
        try {
          await twoFactor.confirm(code)
        } catch (error) {
          setCode('')
          throw error
        }
        toast.success(successMessage)
        onClose()
        return false
      }}
    >
      <div className={styles.qr}>
        <TwoFactorQrCode uri={enrollment.totpURI} />
      </div>
      {setupKey && <CopyField label='Setup key' value={setupKey} />}
      <BackupCodes codes={enrollment.backupCodes} />
      <TextField
        label='Authentication code'
        placeholder='123456'
        inputMode='numeric'
        autoComplete='one-time-code'
        value={code}
        onChange={(value) => setCode(normalizeTotpCode(value))}
      />
    </Dialog>
  )
}

function BackupCodes({ codes }: { codes: readonly string[] }) {
  return (
    <TextAreaField
      label='Backup codes'
      placeholder='Backup codes'
      viewOnly
      defaultSize='expanded'
      value={codes.join('\n')}
      hint={BACKUP_CODES_HINT}
    />
  )
}

interface StepUpDialogProps {
  action: StepUpAction
  twoFactor: AccountTwoFactor
  onClose: () => void
}

/**
 * Asks for a current code, and the password when there is one, before replacing or removing. Once
 * a new secret or new backup codes exist, the old factor no longer works and they are shown nowhere
 * else, so closing before Finish or Done asks first.
 */
function StepUpDialog({ action, twoFactor, onClose }: StepUpDialogProps) {
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [result, setResult] = useState<StepUpResult | null>(null)
  const [leaving, setLeaving] = useState(false)
  const step = STEP_UP[action]
  const onOpenChange = (open: boolean) => {
    if (!open) onClose()
  }

  if (result && result.kind !== 'done') {
    const secret = result.kind === 'secret'
    return (
      <>
        {result.kind === 'secret' ? (
          <ProveSecretDialog
            title={step.title}
            description='Your old app stopped working. Until you finish, only the backup codes below sign you in'
            enrollment={result.enrollment}
            confirmLabel='Finish'
            successMessage='Your new authenticator app is set up'
            cancelLabel='Close'
            twoFactor={twoFactor}
            onClose={onClose}
            onDismiss={() => setLeaving(true)}
          />
        ) : (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setLeaving(true)
            }}
            title={step.title}
            description='Your old backup codes no longer work. Save these before you close'
            confirmLabel='Done'
            cancelLabel='Close'
            onConfirm={() => {
              onClose()
              return false
            }}
          >
            <BackupCodes codes={result.backupCodes} />
          </Dialog>
        )}
        <AlertDialog
          target={leaving}
          onClose={() => setLeaving(false)}
          title={secret ? 'Close without finishing' : 'Close without saving the codes'}
          description={
            secret
              ? 'Your old app already stopped working. Until you finish, only the backup codes shown here sign you in'
              : 'Your old backup codes already stopped working, and these are not shown again'
          }
          confirmLabel='Close'
          pendingLabel='Closing…'
          onConfirm={onClose}
        />
      </>
    )
  }
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={step.title}
      description={step.description}
      confirmLabel={step.confirmLabel}
      destructive={action === 'disable'}
      submitOnEnter
      confirmDisabled={!code.trim() || (twoFactor.hasPassword && !password)}
      onConfirm={async () => {
        const outcome = await twoFactor.stepUp(action, code, password)
        if (outcome.kind === 'done') return
        setResult(outcome)
        return false
      }}
    >
      {twoFactor.hasPassword && (
        <SecretField
          label='Password'
          placeholder='Enter your password'
          autoComplete='current-password'
          value={password}
          onChange={setPassword}
        />
      )}
      <TextField
        label='Authentication or backup code'
        placeholder='123456 or xxxxx-xxxxx'
        autoComplete='one-time-code'
        value={code}
        onChange={setCode}
      />
    </Dialog>
  )
}
