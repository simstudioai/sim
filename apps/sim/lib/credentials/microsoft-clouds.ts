import type { MicrosoftCloudId } from '@sim/deployment-config/microsoft-clouds'

/** Sign-in and Microsoft Graph endpoints of each Microsoft cloud. */
interface MicrosoftCloud {
  /** The Entra token service root (`<origin>/<tenant>/oauth2/v2.0/token`). */
  loginOrigin: string
  /** The Microsoft Graph service root, also the Graph token audience. */
  graphOrigin: string
}

export const MICROSOFT_CLOUDS: Record<MicrosoftCloudId, MicrosoftCloud> = {
  global: {
    loginOrigin: 'https://login.microsoftonline.com',
    graphOrigin: 'https://graph.microsoft.com',
  },
  usgov: {
    loginOrigin: 'https://login.microsoftonline.us',
    graphOrigin: 'https://graph.microsoft.us',
  },
  usgov_dod: {
    loginOrigin: 'https://login.microsoftonline.us',
    graphOrigin: 'https://dod-graph.microsoft.us',
  },
  china: {
    // Microsoft Graph's deployment table lists login.chinacloudapi.cn; the Entra national-cloud
    // table, the identity platform's own reference, lists this one, which legacy inline Azure
    // Data Explorer sign-ins already use.
    loginOrigin: 'https://login.partner.microsoftonline.cn',
    graphOrigin: 'https://microsoftgraph.chinacloudapi.cn',
  },
}
