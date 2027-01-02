/**
 * The two PayPal REST environments. A saved PayPal credential stores the environment `id`, and
 * every request goes only to that environment's fixed API host; no host is ever typed in.
 *
 * @see https://developer.paypal.com/api/rest/requests/
 */
export const PAYPAL_ENVIRONMENTS = {
  live: { label: 'Live', host: 'api-m.paypal.com' },
  sandbox: { label: 'Sandbox', host: 'api-m.sandbox.paypal.com' },
} as const

type PaypalEnvironment = keyof typeof PAYPAL_ENVIRONMENTS

export function isPaypalEnvironment(value: unknown): value is PaypalEnvironment {
  return typeof value === 'string' && Object.hasOwn(PAYPAL_ENVIRONMENTS, value)
}

/** The API origin of an environment; anything but `live` or `sandbox` is refused. */
export function paypalApiOrigin(environment: unknown): string {
  if (!isPaypalEnvironment(environment)) {
    throw new Error('The PayPal credential names no known environment; reconnect it')
  }
  return `https://${PAYPAL_ENVIRONMENTS[environment].host}`
}
