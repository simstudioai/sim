import { normalizeHttpsOrigin } from '@/lib/core/security/input-validation'

/**
 * The REST API version every Tableau request uses: 3.19 is Tableau Server 2023.1, so the
 * integration works on every supported Tableau Server release and on Tableau Cloud, which accepts
 * older versions.
 *
 * @see https://help.tableau.com/current/api/rest_api/en-us/REST/rest_api_concepts_versions.htm
 */
export const TABLEAU_API_VERSION = '3.19'

const MAX_SITE_CONTENT_URL_LENGTH = 255
const UNSAFE_SITE_CHARACTERS = /[\u0000-\u001f\u007f/\\?#%]/

/**
 * Normalizes a Tableau Cloud or Tableau Server address to the HTTPS origin its REST API, sign-in,
 * and Metadata API hang off. Any pasted page URL (`https://pod.online.tableau.com/#/site/x/home`)
 * reduces to its origin, so a path or fragment can never steer where the token goes. Credentials
 * in the URL and plain HTTP are refused, since this origin receives the personal access token.
 */
export function normalizeTableauServerUrl(value: string): string {
  return normalizeHttpsOrigin(
    value,
    'Enter the HTTPS address of your Tableau Cloud or Tableau Server'
  )
}

/**
 * The site's content URL as sign-in takes it. Empty selects the default site on Tableau Server;
 * Tableau Cloud refuses an empty one at sign-in. The value only travels in the JSON sign-in body,
 * so the check just keeps out path, query, and control characters a pasted URL would carry.
 */
export function normalizeTableauSiteContentUrl(value: string | undefined): string {
  const site = (value ?? '').trim()
  if (site.length > MAX_SITE_CONTENT_URL_LENGTH || UNSAFE_SITE_CHARACTERS.test(site)) {
    throw new Error('Enter the site name exactly as it appears after /site/ in the Tableau URL')
  }
  return site
}
