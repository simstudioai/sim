import { parseAsBoolean, parseAsString } from 'nuqs/server'
import { AUTO_PAY_RETURN_PARAM } from '@/lib/api/contracts/organization'
import { SPONSORSHIP_SETUP_RETURN_PARAM } from '@/lib/api/contracts/sponsorship'

/**
 * The marker Stripe's setup page returns to: the billing page keeps checking the payment method
 * until the webhook has switched the contract to automatic payment.
 */
export const autoPayReturnParam = {
  key: AUTO_PAY_RETURN_PARAM,
  parser: parseAsBoolean.withDefault(false),
} as const

/**
 * The completed card setup session Stripe returns the owner with. Read once to confirm the
 * sponsorship's paid continuation, then stripped. Nullable: absence means no setup to confirm.
 */
export const sponsorshipSetupReturnParam = {
  key: SPONSORSHIP_SETUP_RETURN_PARAM,
  parser: parseAsString,
} as const
