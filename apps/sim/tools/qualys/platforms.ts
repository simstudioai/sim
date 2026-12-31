/**
 * The public Qualys platforms. Each subscription lives on one platform, which has two hosts: the
 * API server answers the Vulnerability Management (`/api/...`) calls, and the gateway answers
 * Patch Management (`/pm/...`), CSAM (`/rest/2.0/...`) and the token endpoints. A saved Qualys
 * credential stores the platform `id`; requests only ever go to these fixed hosts.
 *
 * @see https://www.qualys.com/platform-identification/
 */
export const QUALYS_PLATFORMS = [
  {
    id: 'us1',
    label: 'US1',
    apiServer: 'qualysapi.qualys.com',
    gateway: 'gateway.qg1.apps.qualys.com',
  },
  {
    id: 'us2',
    label: 'US2',
    apiServer: 'qualysapi.qg2.apps.qualys.com',
    gateway: 'gateway.qg2.apps.qualys.com',
  },
  {
    id: 'us3',
    label: 'US3',
    apiServer: 'qualysapi.qg3.apps.qualys.com',
    gateway: 'gateway.qg3.apps.qualys.com',
  },
  {
    id: 'us4',
    label: 'US4',
    apiServer: 'qualysapi.qg4.apps.qualys.com',
    gateway: 'gateway.qg4.apps.qualys.com',
  },
  {
    id: 'eu1',
    label: 'EU1',
    apiServer: 'qualysapi.qualys.eu',
    gateway: 'gateway.qg1.apps.qualys.eu',
  },
  {
    id: 'eu2',
    label: 'EU2',
    apiServer: 'qualysapi.qg2.apps.qualys.eu',
    gateway: 'gateway.qg2.apps.qualys.eu',
  },
  {
    id: 'eu3',
    label: 'EU3',
    apiServer: 'qualysapi.qg3.apps.qualys.it',
    gateway: 'gateway.qg3.apps.qualys.it',
  },
  {
    id: 'in1',
    label: 'IN1',
    apiServer: 'qualysapi.qg1.apps.qualys.in',
    gateway: 'gateway.qg1.apps.qualys.in',
  },
  {
    id: 'ca1',
    label: 'CA1',
    apiServer: 'qualysapi.qg1.apps.qualys.ca',
    gateway: 'gateway.qg1.apps.qualys.ca',
  },
  {
    id: 'ae1',
    label: 'AE1',
    apiServer: 'qualysapi.qg1.apps.qualys.ae',
    gateway: 'gateway.qg1.apps.qualys.ae',
  },
  {
    id: 'uk1',
    label: 'UK1',
    apiServer: 'qualysapi.qg1.apps.qualys.co.uk',
    gateway: 'gateway.qg1.apps.qualys.co.uk',
  },
  {
    id: 'au1',
    label: 'AU1',
    apiServer: 'qualysapi.qg1.apps.qualys.com.au',
    gateway: 'gateway.qg1.apps.qualys.com.au',
  },
  {
    id: 'ksa1',
    label: 'KSA1',
    apiServer: 'qualysapi.qg1.apps.qualysksa.com',
    gateway: 'gateway.qg1.apps.qualysksa.com',
  },
  {
    id: 'gov1',
    label: 'GOV1',
    apiServer: 'qualysapi.gov1.qualys.us',
    gateway: 'gateway.gov1.qualys.us',
  },
] as const

export type QualysPlatform = (typeof QUALYS_PLATFORMS)[number]

/** The platform a stored or submitted id names, or `undefined` for anything else. */
export function findQualysPlatform(id: string | undefined): QualysPlatform | undefined {
  const normalized = id?.trim().toLowerCase()
  return QUALYS_PLATFORMS.find((platform) => platform.id === normalized)
}
