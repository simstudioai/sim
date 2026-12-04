import { isEmailVerificationEffectivelyEnabled } from '@/lib/messaging/email/verification'

/**
 * Whether a Sim user's email counts as verified for claiming an enrollment at that address. A
 * deployment that cannot verify email (verification off, or no mail provider) has no verified
 * addresses at all, so there its users' addresses are taken as given, as sign-up and organization
 * invitations already do.
 */
export function isCredentialGroupEmailVerified(user: { emailVerified: boolean }): boolean {
  return user.emailVerified || !isEmailVerificationEffectivelyEnabled()
}
