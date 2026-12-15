/**
 * The Microsoft cloud instances Sim can sign in to: a deployment's `MICROSOFT_CLOUD`, and the cloud
 * a saved Microsoft app credential belongs to. Each is a separate Entra deployment with its own
 * token endpoint and Microsoft Graph root, and its tokens are not interchangeable with another
 * cloud's. `global` includes Microsoft 365 GCC (moderate); GCC High and DoD tenants use the US
 * Government clouds.
 *
 * @see https://learn.microsoft.com/en-us/graph/deployments
 * @see https://learn.microsoft.com/en-us/entra/identity-platform/authentication-national-cloud
 */
export const MICROSOFT_CLOUD_IDS = ['global', 'usgov', 'usgov_dod', 'china'] as const

export type MicrosoftCloudId = (typeof MICROSOFT_CLOUD_IDS)[number]

/** Whether `value` names a Microsoft cloud Sim supports. */
export function isMicrosoftCloudId(value: unknown): value is MicrosoftCloudId {
  return (MICROSOFT_CLOUD_IDS as readonly unknown[]).includes(value)
}

/** Each cloud's display name, for a picker. */
export const MICROSOFT_CLOUD_LABELS: Readonly<Record<MicrosoftCloudId, string>> = {
  global: 'Global (including GCC)',
  usgov: 'US Government (GCC High)',
  usgov_dod: 'US Government (DoD)',
  china: 'China (operated by 21Vianet)',
}
