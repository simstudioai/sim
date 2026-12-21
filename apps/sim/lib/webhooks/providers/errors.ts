export class WebhookDeploymentConfigurationError extends Error {
  constructor(message?: string) {
    super(message)
    this.name = 'WebhookDeploymentConfigurationError'
  }
}

/**
 * A provider's answer refusing to activate a subscription. The HTTP status decides what the
 * trigger's owner is told to fix; the message can carry provider text, so it stays in logs.
 */
export class SubscriptionActivationRefusedError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'SubscriptionActivationRefusedError'
  }
}
