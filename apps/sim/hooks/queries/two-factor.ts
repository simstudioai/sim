import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type TwoFactorEnrollment, TwoFactorRequestError } from '@/components/two-factor'
import { requestJson } from '@/lib/api/client/request'
import {
  getOrganizationTwoFactorPolicyContract,
  type OrganizationTwoFactorPolicy,
  updateOrganizationTwoFactorPolicyContract,
} from '@/lib/api/contracts/organization'
import { client } from '@/lib/auth/client'
import { refreshSessionQuery } from '@/hooks/queries/session'

const TWO_FACTOR_POLICY_STALE_TIME = 60 * 1000
const PASSWORD_ACCOUNT_STALE_TIME = 5 * 60 * 1000

const twoFactorKeys = {
  all: ['two-factor'] as const,
  policies: () => [...twoFactorKeys.all, 'policy'] as const,
  policy: (organizationId?: string) => [...twoFactorKeys.policies(), organizationId ?? ''] as const,
  passwordAccounts: () => [...twoFactorKeys.all, 'password-account'] as const,
  passwordAccount: (userId?: string) =>
    [...twoFactorKeys.passwordAccounts(), userId ?? ''] as const,
}

interface BetterAuthResult<T> {
  data: T | null
  error: { code?: string; message?: string; statusText?: string } | null
}

function unwrap<T>(result: BetterAuthResult<T>): T {
  if (result.error) throw new TwoFactorRequestError(result.error)
  if (result.data === null) throw new TwoFactorRequestError()
  return result.data
}

async function fetchHasPasswordAccount(signal?: AbortSignal): Promise<boolean> {
  const accounts = unwrap(await client.listAccounts({ fetchOptions: { signal } }))
  return accounts.some((account) => account.providerId === 'credential')
}

/**
 * Whether the signed-in user can sign in with a password. Changing two-factor asks for that
 * password; people who only sign in with Google, GitHub, Microsoft or SSO have none to give.
 */
export function useHasPasswordAccount(userId?: string) {
  return useQuery({
    queryKey: twoFactorKeys.passwordAccount(userId),
    queryFn: ({ signal }) => fetchHasPasswordAccount(signal),
    enabled: Boolean(userId),
    staleTime: PASSWORD_ACCOUNT_STALE_TIME,
  })
}

interface PasswordVariables {
  password?: string
}

interface StepUpVariables extends PasswordVariables {
  /** A current authenticator or backup code. */
  code: string
}

/** Starts setup for a signed-in user: a new secret and backup codes, not yet turned on. */
export function useStartTwoFactorSetup() {
  return useMutation({
    mutationFn: async ({ password }: PasswordVariables): Promise<TwoFactorEnrollment> =>
      unwrap(await client.twoFactor.enable(password ? { password } : {})),
  })
}

/** Proves the new secret with a first code, which turns two-factor on. */
export function useConfirmTwoFactorSetup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ code }: { code: string }) =>
      unwrap(await client.twoFactor.verifyTotp({ code })),
    /** The change has committed; a failed session read afterwards must not report it as failed. */
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: twoFactorKeys.policies() })
      await refreshSessionQuery(queryClient).catch(() => undefined)
    },
  })
}

/** Turns two-factor off. */
export function useDisableTwoFactor() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ password, code }: StepUpVariables) =>
      unwrap(
        // boundary-raw-fetch: Better Auth's typed body omits the step-up code Sim's guard requires
        await client.$fetch<{ status: boolean }>('/two-factor/disable', {
          method: 'POST',
          body: password ? { password, code } : { code },
        })
      ),
    /** The change has committed; a failed session read afterwards must not report it as failed. */
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: twoFactorKeys.policies() })
      await refreshSessionQuery(queryClient).catch(() => undefined)
    },
  })
}

/**
 * Moves two-factor to a new authenticator app. The old secret stops working at once; the new one
 * signs nobody in until its first code is confirmed, so only the new backup codes work in between.
 */
export function useReplaceAuthenticatorApp() {
  return useMutation({
    mutationFn: async ({ password, code }: StepUpVariables): Promise<TwoFactorEnrollment> =>
      unwrap(
        // boundary-raw-fetch: Better Auth's typed body omits the step-up code Sim's guard requires
        await client.$fetch<TwoFactorEnrollment>('/two-factor/enable', {
          method: 'POST',
          body: password ? { password, code } : { code },
        })
      ),
  })
}

/** Replaces every backup code. The old ones stop working. */
export function useRegenerateBackupCodes() {
  return useMutation({
    mutationFn: async ({ password, code }: StepUpVariables) =>
      unwrap(
        // boundary-raw-fetch: Better Auth's typed body omits the step-up code Sim's guard requires
        await client.$fetch<{ status: boolean; backupCodes: string[] }>(
          '/two-factor/generate-backup-codes',
          { method: 'POST', body: password ? { password, code } : { code } }
        )
      ).backupCodes,
  })
}

/**
 * Starts the setup an organization requires before a member's first session. Authenticated by
 * the pending sign-in, not a session. Each call mints a new secret, so only call it when the
 * person asks.
 */
export function useStartRequiredTwoFactorSetup() {
  return useMutation({
    mutationFn: async (): Promise<TwoFactorEnrollment> => unwrap(await client.twoFactor.setup()),
  })
}

interface VerifyChallengeVariables {
  code: string
  method: 'totp' | 'backup'
  /** Skip the second factor on this device for 30 days. */
  trustDevice: boolean
}

/** Answers a sign-in challenge with an authenticator or backup code, which signs the person in. */
export function useVerifyTwoFactorChallenge() {
  return useMutation({
    mutationFn: async ({ code, method, trustDevice }: VerifyChallengeVariables) =>
      unwrap(
        method === 'totp'
          ? await client.twoFactor.verifyTotp({ code, trustDevice })
          : await client.twoFactor.verifyBackupCode({ code, trustDevice })
      ),
  })
}

async function fetchTwoFactorPolicy(
  organizationId: string,
  signal?: AbortSignal
): Promise<OrganizationTwoFactorPolicy> {
  const response = await requestJson(getOrganizationTwoFactorPolicyContract, {
    params: { id: organizationId },
    signal,
  })
  return response.data
}

/** Whether members of this organization must use two-factor, and how many have not set it up. */
export function useOrganizationTwoFactorPolicy(organizationId?: string) {
  return useQuery({
    queryKey: twoFactorKeys.policy(organizationId),
    queryFn: ({ signal }) => fetchTwoFactorPolicy(organizationId as string, signal),
    enabled: Boolean(organizationId),
    staleTime: TWO_FACTOR_POLICY_STALE_TIME,
  })
}

interface UpdateTwoFactorPolicyVariables {
  organizationId: string
  requireTwoFactor: boolean
}

export function useUpdateOrganizationTwoFactorPolicy() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ organizationId, requireTwoFactor }: UpdateTwoFactorPolicyVariables) =>
      requestJson(updateOrganizationTwoFactorPolicyContract, {
        params: { id: organizationId },
        body: { requireTwoFactor },
      }),
    /** Settled, not success: a refusal usually means the viewer's own two-factor state moved. */
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({ queryKey: twoFactorKeys.policy(variables.organizationId) }),
  })
}
