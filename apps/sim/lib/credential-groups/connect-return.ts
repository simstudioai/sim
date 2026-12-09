/**
 * Where a connect flow offers to send the person once their account is connected. The workflow
 * picks it (Credential block `returnTo`), the connect URL carries it as `return=slack`, the OAuth
 * attempt keeps it, and the page that finishes renders it. Only this closed set exists, so a forged
 * `return` value can at most open the Slack app.
 */
export const CONNECT_RETURN_DESTINATIONS = ['slack'] as const

export type ConnectReturnDestination = (typeof CONNECT_RETURN_DESTINATIONS)[number]

export function parseConnectReturnDestination(
  value: unknown
): ConnectReturnDestination | undefined {
  return CONNECT_RETURN_DESTINATIONS.find((destination) => destination === value)
}

/**
 * The link a destination opens. Resolved only where a page renders it: Slack's generic deep link,
 * since a workflow holds no Slack team or app ID.
 */
export function connectReturnHref(destination: ConnectReturnDestination): string {
  switch (destination) {
    case 'slack':
      return 'slack://open'
  }
}
