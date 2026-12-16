import { createLogger } from '@sim/logger'
import { toStringOrNull } from '@sim/utils/coerce'
import { filterUndefined, isRecordLike, toArray, toRecord } from '@sim/utils/object'
import { normalizeDomain } from '@/enrichments/providers'
import { firecrawlHosting } from '@/tools/firecrawl/hosting'
import type { FirecrawlEnrichParams, FirecrawlEnrichResponse } from '@/tools/firecrawl/types'
import type { ToolConfig } from '@/tools/types'

const logger = createLogger('FirecrawlEnrichTool')

/** Firecrawl's own cap on one enrichment lookup. */
const ENRICH_TIMEOUT_MS = 120_000

/** Firecrawl's multi-provider contact lookup field for each contact enrichment. */
const CONTACT_FIELD = { work_email: 'work_email', phone: 'mobile' } as const

/** Provider-record keys that hold a mobile number, most specific first. Never a company line. */
const MOBILE_KEYS = ['mobile_phone', 'mobile', 'mobile_number'] as const

/**
 * Finds the mobile number in a provider's own record, which `enrich/auto`
 * returns unchanged (Data Legion `matches[].person.mobile_phone`, GetLeads
 * `results[].data.mobile_phone`, FullEnrich `contact_info.most_probable_phone`).
 * Firecrawl picks the provider, so this walks the record instead of hard-coding
 * paths. Records are ranked best first, so the first number found wins.
 */
function findMobile(record: unknown, depth = 0): string | null {
  if (depth > 6) return null
  if (Array.isArray(record)) {
    for (const item of record) {
      const found = findMobile(item, depth + 1)
      if (found) return found
    }
    return null
  }
  if (!isRecordLike(record)) return null
  for (const key of MOBILE_KEYS) {
    const value = phoneText(record[key])
    if (value) return value
  }
  const probable = phoneText(toRecord(record.most_probable_phone).number)
  if (probable) return probable
  const typed = toStringOrNull(record.type ?? record.label)
  if (typed && /^(mobile|cell)/i.test(typed)) {
    const number = phoneText(record.number ?? record.value)
    if (number) return number
  }
  for (const value of Object.values(record)) {
    if (typeof value !== 'object' || value === null) continue
    const found = findMobile(value, depth + 1)
    if (found) return found
  }
  return null
}

/** A phone value as text: providers send numbers as strings or bare digits. */
function phoneText(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return toStringOrNull(value)?.trim() || null
}

/** True when the address is on the company's domain or one of its subdomains. */
function isOnDomain(email: string, domain: string): boolean {
  const addressDomain = email
    .slice(email.lastIndexOf('@') + 1)
    .trim()
    .toLowerCase()
  return addressDomain === domain || addressDomain.endsWith(`.${domain}`)
}

/** Adds reported credit counts, or `null` when any is not a usable count. */
function sumCredits(...values: unknown[]): number | null {
  let total = 0
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
    total += value
  }
  return total
}

function enrichmentCall(params: FirecrawlEnrichParams) {
  const fullName = params.fullName?.trim()
  const companyDomain = normalizeDomain(params.companyDomain)
  const companyName = params.companyName?.trim()
  const linkedinUrl = params.linkedinUrl?.trim()
  const email = params.email?.trim()

  switch (params.enrichmentType) {
    case 'work_email':
    case 'phone': {
      if (!linkedinUrl && !(fullName && (companyDomain || companyName))) {
        throw new Error('Provide a LinkedIn URL or a full name and company for contact enrichment')
      }
      return {
        provider: 'firecrawl',
        capability: 'enrich/auto',
        options: {
          contact_fields: [CONTACT_FIELD[params.enrichmentType]],
          profile: false,
          people: [
            filterUndefined({
              name: fullName || undefined,
              domain: companyDomain || undefined,
              company: companyDomain ? undefined : companyName || undefined,
              linkedin_url: linkedinUrl || undefined,
            }),
          ],
        },
      }
    }
    case 'linkedin':
      if (email) {
        return { provider: 'fullenrich', capability: 'contacts/reverse-email', options: { email } }
      }
      if (!fullName || !(companyDomain || companyName)) {
        throw new Error('Provide an email or a full name and company for LinkedIn enrichment')
      }
      return {
        provider: 'people-data-labs',
        capability: 'person/enrich',
        options: {
          name: fullName,
          company: companyDomain || companyName,
          min_likelihood: 6,
          required: 'linkedin_url',
          data_include: 'linkedin_url',
        },
      }
    case 'company':
      if (!companyDomain) throw new Error('Provide a company domain for company enrichment')
      return {
        provider: 'people-data-labs',
        capability: 'company/enrich',
        options: {
          website: companyDomain,
          min_likelihood: 6,
          required: 'employee_count OR summary',
          data_include: 'employee_count,size,summary,website',
        },
      }
    case 'company_domain':
      if (!companyName) throw new Error('Provide a company name to find its domain')
      return {
        provider: 'people-data-labs',
        capability: 'company/enrich',
        options: {
          name: companyName,
          required: 'website',
          data_include: 'website',
        },
      }
    default:
      throw new Error('Unsupported Firecrawl enrichment type')
  }
}

/**
 * Single-record Alexandria lookups. Contact lookups run Firecrawl's
 * multi-provider waterfall (`enrich/auto`) and are billed from the providers'
 * `credits_used`; the rest call one provider and are billed from `creditsCost`.
 */
export const firecrawlEnrichTool: ToolConfig<FirecrawlEnrichParams, FirecrawlEnrichResponse> = {
  id: 'firecrawl_enrich',
  name: 'Firecrawl Enrich',
  description:
    'Find work emails, phone numbers, LinkedIn profiles, company domains, and company information through Firecrawl Alexandria. Work email and phone lookups try several data providers in turn and stop at the first that finds one. LinkedIn lookups use FullEnrich or People Data Labs, and company lookups use People Data Labs. Provider terms must be enabled in Firecrawl. People Data Labs has a 50,000-record annual team limit.',
  version: '1.0.0',
  effect: 'write',
  hosting: firecrawlHosting<FirecrawlEnrichParams>(),
  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Firecrawl API key',
    },
    enrichmentType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Lookup type: work_email, phone, linkedin, company, or company_domain',
    },
    fullName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Full name of the person',
    },
    companyDomain: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Company website domain',
    },
    companyName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Company name when the domain is unknown',
    },
    linkedinUrl: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'LinkedIn profile URL for work email or mobile lookup',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email address for reverse LinkedIn profile lookup',
    },
  },
  request: {
    url: 'https://api.firecrawl.dev/v2/scrape',
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => ({ alexandria: enrichmentCall(params), timeout: ENRICH_TIMEOUT_MS }),
  },
  transformResponse: async (response, params) => {
    const envelope = toRecord(await response.json())
    const data = toRecord(envelope.data)
    const results = toArray(data.alexandria)
    const result = toRecord(results[0])
    const error = toRecord(result.error)
    const output: FirecrawlEnrichResponse['output'] = {
      email: null,
      emailVerified: false,
      emailDomainMatch: null,
      phone: null,
      linkedinUrl: null,
      domain: null,
      employeeCount: null,
      description: null,
      creditsUsed: 0,
      statusCode: typeof error.status === 'number' ? error.status : response.status,
    }
    if (!response.ok || envelope.success !== true || result.error) {
      return {
        success: false,
        error:
          toStringOrNull(error.message) ??
          toStringOrNull(envelope.error) ??
          `Firecrawl enrichment failed (${output.statusCode})`,
        output,
      }
    }
    if (results.length !== 1 || !isRecordLike(result.data)) {
      throw new Error('Firecrawl enrichment response missing its single provider result')
    }
    const record = result.data
    const isWaterfall = result.provider === 'firecrawl' && result.capability === 'enrich/auto'
    const credits = isWaterfall
      ? sumCredits(record.credits_used, record.credits_pending ?? 0)
      : sumCredits(data.creditsCost)
    if (credits === null) {
      throw new Error('Firecrawl enrichment response missing valid credits usage')
    }
    output.creditsUsed = credits
    if (isWaterfall) {
      const person = toRecord(toArray(record.people)[0])
      const fields = toRecord(person.fields)
      const workEmail = toRecord(fields.work_email)
      const email = toStringOrNull(workEmail.value)
      const companyDomain = normalizeDomain(params?.companyDomain)
      output.emailDomainMatch =
        typeof workEmail.domain_match === 'boolean'
          ? workEmail.domain_match
          : email && companyDomain
            ? isOnDomain(email, companyDomain)
            : null
      // An address at another company is the person's old or other job, not the one asked for.
      if (output.emailDomainMatch !== false) {
        output.email = email
        output.emailVerified = workEmail.verified === true
      }
      const mobileProvider = toStringOrNull(toRecord(fields.mobile).provider)
      const mobileRecord = toArray(person.results)
        .map(toRecord)
        .find((entry) => entry.provider === mobileProvider)
      output.phone = findMobile(mobileRecord?.data)
      if (mobileProvider && !output.phone) {
        logger.warn('Firecrawl reported a mobile number in an unrecognized record shape', {
          provider: mobileProvider,
        })
      }
    } else if (result.provider === 'fullenrich') {
      const profile = toRecord(toRecord(toArray(record.results)[0]).profile)
      const social = toRecord(toRecord(profile.social_profiles).professional_network)
      output.linkedinUrl = toStringOrNull(social.url)
    } else if (result.provider === 'people-data-labs') {
      output.linkedinUrl = toStringOrNull(toRecord(record.data).linkedin_url)
      output.domain = toStringOrNull(record.website)
      output.employeeCount =
        typeof record.employee_count === 'number'
          ? String(record.employee_count)
          : toStringOrNull(record.size)
      output.description = toStringOrNull(record.summary)
    } else {
      throw new Error('Firecrawl enrichment returned an unexpected provider result')
    }
    return { success: true, output }
  },
  outputs: {
    email: { type: 'string', description: 'Work email, when found', optional: true },
    emailVerified: {
      type: 'boolean',
      description:
        'True only when the provider confirmed the mailbox is deliverable; catch-all and high-probability addresses remain unverified',
    },
    emailDomainMatch: {
      type: 'boolean',
      description:
        'For a work email lookup, whether the address found is on the requested company domain; when false, email is withheld. Null when unknown',
      optional: true,
    },
    phone: {
      type: 'string',
      description: 'Mobile phone number, when found',
      optional: true,
    },
    linkedinUrl: {
      type: 'string',
      description: 'LinkedIn profile URL, when found',
      optional: true,
    },
    domain: { type: 'string', description: 'Company website domain, when found', optional: true },
    employeeCount: {
      type: 'string',
      description: 'Company headcount or size range',
      optional: true,
    },
    description: { type: 'string', description: 'Company description', optional: true },
    creditsUsed: {
      type: 'number',
      description:
        'Firecrawl credits charged for this lookup, including provider charges not yet confirmed',
    },
    statusCode: { type: 'number', description: 'Provider or HTTP response status code' },
  },
}
