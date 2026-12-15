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
