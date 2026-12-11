const BAMBOOHR_HOST_SUFFIX = '.bamboohr.com'
const BAMBOOHR_ACCOUNT_PREFIX = 'bamboohr:v1:'

/** One DNS label, so a value can never carry a host, port, path, or userinfo of its own. */
const COMPANY_DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * Hosts under `bamboohr.com` that serve BambooHR's own sites, several of them run by other
 * vendors. None is a customer account, and the token request carries our client secret.
 */
const RESERVED_COMPANY_DOMAINS: ReadonlySet<string> = new Set([
  'api',
  'app',
  'blog',
  'developers',
  'documentation',
  'help',
  'learn',
  'marketplace',
  'openapi',
  'partners',
  'status',
  'support',
  'www',
])

/**
 * Reduces what a user typed (`acme`, `acme.bamboohr.com`, or a pasted account URL) to the company
 * domain, or `null` when it names anything other than a customer account.
 */
export function normalizeBambooHRCompanyDomain(value: string): string | null {
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
  const label = host.endsWith(BAMBOOHR_HOST_SUFFIX)
    ? host.slice(0, -BAMBOOHR_HOST_SUFFIX.length)
    : host
  return COMPANY_DOMAIN_PATTERN.test(label) && !RESERVED_COMPANY_DOMAINS.has(label) ? label : null
}

/** Origin of one company's BambooHR account. The only place a BambooHR host is built. */
export function getBambooHROrigin(companyDomain: string): string {
  if (normalizeBambooHRCompanyDomain(companyDomain) !== companyDomain) {
    throw new Error('Invalid BambooHR company domain')
  }
  return `https://${companyDomain}${BAMBOOHR_HOST_SUFFIX}`
}

/** Token endpoint of one company's account, used for both the code exchange and refreshes. */
export function getBambooHRTokenUrl(companyDomain: string): string {
  return `${getBambooHROrigin(companyDomain)}/token.php?request=token`
}

/**
 * The `account.accountId` of one BambooHR connection. Every API and token request goes to the
 * company's own host, so the domain is stored here. BambooHR does not document a stable user id in
 * its token response, so `connectionId` keeps two people's grants for one company apart.
 */
export function createBambooHRAccountId(companyDomain: string, connectionId: string): string {
  return `${BAMBOOHR_ACCOUNT_PREFIX}${companyDomain}:${connectionId}`
}

/** Reads the company domain back out of a stored account id. */
export function parseBambooHRAccountId(accountId: string | null | undefined): string {
  const companyDomain = accountId?.startsWith(BAMBOOHR_ACCOUNT_PREFIX)
    ? accountId.slice(BAMBOOHR_ACCOUNT_PREFIX.length).split(':')[0]
    : ''
  if (!companyDomain || normalizeBambooHRCompanyDomain(companyDomain) !== companyDomain) {
    throw new Error('BambooHR company identity is missing. Reconnect the BambooHR credential.')
  }
  return companyDomain
}
