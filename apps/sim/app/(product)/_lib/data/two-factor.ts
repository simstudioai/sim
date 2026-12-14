'use client'

import {
  describeTwoFactorError,
  normalizeStepUpCode,
  readTotpSecret,
  type TwoFactorEnrollment,
} from '@/components/two-factor'
import { useSession } from '@/lib/auth/client'
import { toast } from '@/lib/toast/sink'
import {
  useConfirmTwoFactorSetup,
  useDisableTwoFactor,
  useHasPasswordAccount,
  useOrganizationTwoFactorPolicy,
  useRegenerateBackupCodes,
  useReplaceAuthenticatorApp,
  useStartTwoFactorSetup,
} from '@/hooks/queries/two-factor'

export {
  BACKUP_CODES_HINT,
  normalizeTotpCode,
  TOTP_CODE_LENGTH,
  type TwoFactorEnrollment,
} from '@/components/two-factor'

export type StepUpAction = 'regenerate' | 'replace' | 'disable'

/** What a step-up change leaves to show: nothing, new backup codes, or a secret to prove. */
export type StepUpResult =
  | { kind: 'done' }
  | { kind: 'codes'; backupCodes: string[] }
  | { kind: 'secret'; enrollment: TwoFactorEnrollment }

const STEP_UP_FAILURES: Record<StepUpAction, string> = {
  regenerate: 'Could not regenerate backup codes',
  replace: 'Could not change your authenticator app',
  disable: 'Could not turn off two-factor authentication',
}

/** Rethrows a Better Auth failure as the sentence a dialog shows in place of its confirm. */
async function described<T>(work: Promise<T>, fallback: string): Promise<T> {
  try {
    return await work
  } catch (error) {
    throw new Error(describeTwoFactorError(error, fallback))
  }
}

/** The setup key an authenticator app accepts when the person types it instead of scanning. */
export function setupKeyOf(enrollment: TwoFactorEnrollment): string {
  return readTotpSecret(enrollment.totpURI)
}

/**
 * The signed-in person's own two-factor authentication, as the account rows read it. `status` is
 * `pending` until the sign-in methods and this organization's requirement are known: whether the
 * account has a password decides what every change asks for, and `required` keeps Turn off away,
 * so nothing is offered before both are read. A null organization reads nothing and stays pending,
 * where nothing could run a change.
 */
export function useAccountTwoFactor(organizationId: string | null) {
  const { data: session } = useSession()
  const passwordAccount = useHasPasswordAccount(organizationId ? session?.user?.id : undefined)
  const policy = useOrganizationTwoFactorPolicy(organizationId ?? undefined)
  const startSetup = useStartTwoFactorSetup()
  const confirmSetup = useConfirmTwoFactorSetup()
  const disable = useDisableTwoFactor()
  const regenerate = useRegenerateBackupCodes()
  const replace = useReplaceAuthenticatorApp()

  const status =
    passwordAccount.isError || policy.isError
      ? 'error'
      : passwordAccount.data === undefined || policy.data === undefined
        ? 'pending'
        : 'ready'

  return {
    status,
    enabled: session?.user?.twoFactorEnabled === true,
    required: policy.data?.isEnforced === true,
    hasPassword: passwordAccount.data === true,
    retrying: passwordAccount.isFetching || policy.isFetching,
    retry: () => {
      if (passwordAccount.isError) void passwordAccount.refetch()
      if (policy.isError) void policy.refetch()
    },
    /** Mints a new secret and backup codes; nothing changes until {@link confirm} proves them. */
    start: (password?: string) =>
      described(
        startSetup.mutateAsync(password ? { password } : {}),
        'Could not start two-factor setup'
      ),
    /** Proves a new secret with its first code, which turns two-factor on. */
    confirm: (code: string) =>
      described(confirmSetup.mutateAsync({ code }), 'Could not verify the code'),
    /** Runs a change that needs a current code, and the password when the account has one. */
    stepUp: async (
      action: StepUpAction,
      rawCode: string,
      password: string
    ): Promise<StepUpResult> => {
      const variables = {
        code: normalizeStepUpCode(rawCode),
        password: passwordAccount.data === true ? password : undefined,
      }
      const failure = STEP_UP_FAILURES[action]
      if (action === 'disable') {
        await described(disable.mutateAsync(variables), failure)
        toast.success('Two-factor authentication is off')
        return { kind: 'done' }
      }
      if (action === 'replace') {
        const enrollment = await described(replace.mutateAsync(variables), failure)
        return { kind: 'secret', enrollment }
      }
      return {
        kind: 'codes',
        backupCodes: await described(regenerate.mutateAsync(variables), failure),
      }
    },
  }
}

export type AccountTwoFactor = ReturnType<typeof useAccountTwoFactor>
