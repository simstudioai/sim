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

/** What Sim needs to know about each Microsoft cloud. */
interface MicrosoftCloud {
  /** Display name, for a picker. */
  label: string
  /** The Azure portal, where the cloud's tenants register apps. */
  portalOrigin: string
  /** The Entra token service root (`<origin>/<tenant>/oauth2/v2.0/token`). */
  loginOrigin: string
  /** The Microsoft Graph service root, also the Graph token audience. */
  graphOrigin: string
}

export const MICROSOFT_CLOUDS: Readonly<Record<MicrosoftCloudId, MicrosoftCloud>> = {
  global: {
    label: 'Global (including GCC)',
    portalOrigin: 'https://portal.azure.com',
    loginOrigin: 'https://login.microsoftonline.com',
    graphOrigin: 'https://graph.microsoft.com',
  },
  usgov: {
    label: 'US Government (GCC High)',
    portalOrigin: 'https://portal.azure.us',
    loginOrigin: 'https://login.microsoftonline.us',
    graphOrigin: 'https://graph.microsoft.us',
  },
  usgov_dod: {
    label: 'US Government (DoD)',
    portalOrigin: 'https://portal.azure.us',
    loginOrigin: 'https://login.microsoftonline.us',
    graphOrigin: 'https://dod-graph.microsoft.us',
  },
  china: {
    label: 'China (operated by 21Vianet)',
    portalOrigin: 'https://portal.azure.cn',
    // Microsoft Graph's deployment table lists login.chinacloudapi.cn; the Entra national-cloud
    // table, the identity platform's own reference, lists this one, which legacy inline Azure
    // Data Explorer sign-ins already use.
    loginOrigin: 'https://login.partner.microsoftonline.cn',
    graphOrigin: 'https://microsoftgraph.chinacloudapi.cn',
  },
}
