import { toRecord } from '@sim/utils/object'

/**
 * Every reason a provider may not have confirmed a deployed webhook, stored in the webhook's
 * `providerConfig.subscriptionActivationFailure` once Sim stops retrying. `unverified` is the one
 * that blames nothing: the provider gave no answer, or was never asked.
 */
const SUBSCRIPTION_ACTIVATION_FAILURES = [
  'credential_rejected',
  'permission_denied',
  'subscription_missing',
  'endpoint_rejected',
  'provider_error',
  'unverified',
] as const

export type SubscriptionActivationFailure = (typeof SUBSCRIPTION_ACTIVATION_FAILURES)[number]

/**
 * Past the longest a deployment can still be retrying: four attempts, each of which may time out
 * and then wait ten minutes to be picked up again.
 */
const ACTIVATION_RETRY_WINDOW_MS = 60 * 60 * 1000

/**
 * What to do about each failure. Fixed copy rather than the underlying error, which can carry a
 * provider's response or a URL.
 */
const ACTIVATION_FAILURE_FIX: Record<SubscriptionActivationFailure, (service: string) => string> = {
  credential_rejected: () =>
    'The saved credentials are missing or no longer work. Update them, then redeploy.',
  permission_denied: (service) =>
    `The saved credentials aren't allowed to manage webhooks in ${service}. Use ones that are, then redeploy.`,
  subscription_missing: (service) =>
    `The webhook no longer exists in ${service}. Disable this trigger and deploy, then enable it and deploy again.`,
  endpoint_rejected: (service) =>
    `${service} couldn't reach the webhook URL. If you self-host Sim, make sure it accepts HTTPS requests from the internet. Then redeploy.`,
  provider_error: (service) =>
    `${service} answered with an error. Redeploy to try again. If it keeps happening, check that ${service} can reach the webhook URL.`,
  unverified: () => 'Redeploy to try again.',
}

/**
 * Full sentence shown wherever a deployed trigger the provider never confirmed is displayed. It
 * says the trigger "may" not start, because someone can have turned the webhook on at the provider.
 */
export function describeSubscriptionActivationFailure(
  failure: SubscriptionActivationFailure,
  service: string
): string {
  return `${service} hasn't verified this trigger's webhook, so it may not start. ${ACTIVATION_FAILURE_FIX[failure](service)}`
}

/** Narrows a stored or received value; null for one this build does not know. */
export function parseSubscriptionActivationFailure(
  value: unknown
): SubscriptionActivationFailure | null {
  return SUBSCRIPTION_ACTIVATION_FAILURES.find((failure) => failure === value) ?? null
}

/**
 * Why a deployed webhook's provider never confirmed it, or null when it did or Sim is still
 * retrying. Read only while `subscriptionActivationPending` is true, so a stored failure never
 * outlives the confirmation. A webhook left pending without one (deployed before failures were
 * recorded, or whose last attempt died) reads as `unverified` once the retry window has passed.
 */
export function readSubscriptionActivationFailure(
  row: {
    isActive: boolean
    deploymentVersionId: string | null
    providerConfig: unknown
    updatedAt: Date
  },
  now: Date
): SubscriptionActivationFailure | null {
  const config = toRecord(row.providerConfig)
  if (!row.isActive || !row.deploymentVersionId) return null
  if (config.subscriptionActivationPending !== true) return null
  const recorded = parseSubscriptionActivationFailure(config.subscriptionActivationFailure)
  if (recorded) return recorded
  return now.getTime() - row.updatedAt.getTime() > ACTIVATION_RETRY_WINDOW_MS ? 'unverified' : null
}
