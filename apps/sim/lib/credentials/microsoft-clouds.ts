import type { MicrosoftCloudId } from '@sim/deployment-config/microsoft-clouds'

/** Sign-in and Microsoft Graph endpoints of each Microsoft cloud. */
interface MicrosoftCloud {
  /** Connect-dialog label. */
  label: string
  /** The Entra token service root (`<origin>/<tenant>/oauth2/v2.0/token`). */
  loginOrigin: string
  /** The Microsoft Graph service root, also the Graph token audience. */
  graphOrigin: string
}

export const MICROSOFT_CLOUDS: Record<MicrosoftCloudId, MicrosoftCloud> = {
  global: {
    label: 'Global (including GCC)',
    loginOrigin: 'https://login.microsoftonline.com',
    graphOrigin: 'https://graph.microsoft.com',
  },
  usgov: {
    label: 'US Government (GCC High)',
    loginOrigin: 'https://login.microsoftonline.us',
    graphOrigin: 'https://graph.microsoft.us',
  },
  usgov_dod: {
    label: 'US Government (DoD)',
    loginOrigin: 'https://login.microsoftonline.us',
    graphOrigin: 'https://dod-graph.microsoft.us',
  },
  china: {
    label: 'China (operated by 21Vianet)',
    // Microsoft Graph's deployment table lists login.chinacloudapi.cn; the Entra national-cloud
    // table, the identity platform's own reference, lists this one, which legacy inline Azure
    // Data Explorer sign-ins already use.
    loginOrigin: 'https://login.partner.microsoftonline.cn',
    graphOrigin: 'https://microsoftgraph.chinacloudapi.cn',
  },
}
