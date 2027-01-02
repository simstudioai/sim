import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoGetAccountParams, KlaviyoGetAccountResponse } from '@/tools/klaviyo/types'
import { KLAVIYO_OAUTH, KLAVIYO_READ, klaviyoUrl } from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/get_accounts */
export const klaviyoGetAccountTool: ToolConfig<KlaviyoGetAccountParams, KlaviyoGetAccountResponse> =
  {
    id: 'klaviyo_get_account',
    name: 'Klaviyo Get Account',
    description:
      'Get the Klaviyo account the API key belongs to: organization and sender details, time zone, currency, locale, and public API key.',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
    oauth: KLAVIYO_OAUTH,
    params: { ...KLAVIYO_ACCESS_TOKEN_PARAM },
    request: {
      url: () => klaviyoUrl('/accounts'),
      ...KLAVIYO_READ,
    },
    transformResponse: async (response) => {
      const resource = toArray(toRecord(await response.json()).data)[0]
      if (resource === undefined) return { success: true, output: { account: null } }
      const record = toRecord(resource)
      const a = toRecord(record.attributes)
      return {
        success: true,
        output: {
          account: {
            id: toStringOrNull(record.id),
            testAccount: toBooleanOrNull(a.test_account),
            contactInformation: toRecordOrNull(a.contact_information),
            industry: toStringOrNull(a.industry),
            timezone: toStringOrNull(a.timezone),
            preferredCurrency: toStringOrNull(a.preferred_currency),
            publicApiKey: toStringOrNull(a.public_api_key),
            locale: toStringOrNull(a.locale),
          },
        },
      }
    },
    outputs: {
      account: {
        type: 'json',
        description: 'The account, or null if none was returned',
        nullable: true,
        properties: {
          id: { type: 'string', description: 'Account ID', nullable: true },
          testAccount: {
            type: 'boolean',
            description: 'Whether this is a test account',
            nullable: true,
          },
          contactInformation: {
            type: 'json',
            description: 'Contact information',
            nullable: true,
            properties: {
              default_sender_name: { type: 'string', description: 'Default sender name' },
              default_sender_email: { type: 'string', description: 'Default sender email' },
              website_url: { type: 'string', description: 'Website URL', nullable: true },
              organization_name: { type: 'string', description: 'Organization name' },
              street_address: {
                type: 'json',
                description: 'Street address (address1, address2, city, region, country, zip)',
              },
            },
          },
          industry: { type: 'string', description: 'Industry', nullable: true },
          timezone: { type: 'string', description: 'IANA time zone', nullable: true },
          preferredCurrency: { type: 'string', description: 'Preferred currency', nullable: true },
          publicApiKey: {
            type: 'string',
            description: 'Public API key (site ID) for client-side calls',
            nullable: true,
          },
          locale: { type: 'string', description: 'Account locale', nullable: true },
        },
      },
    },
  }
