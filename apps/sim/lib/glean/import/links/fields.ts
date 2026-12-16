import { sha256Hex } from '@sim/security/hash'
import { truncateAtCodePoint } from '@sim/utils/string'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import type { GleanWriteResult } from '@/lib/glean/import/writer'
import type { GleanGoLinkItem } from '@/lib/glean/types'
import {
  SIM_LINK_DESCRIPTION_MAX_LENGTH,
  SIM_LINK_VARIABLE,
  type SimLinkFields,
  simLinkFieldsSchema,
} from '@/lib/sim-links/validation'

type Refusal = Extract<GleanWriteResult, { outcome: 'failed' }>

/** What Sim keeps of a go link. */
export type GoLinkContent = Pick<
  GleanGoLinkItem,
  'alias' | 'destinationUrl' | 'urlTemplate' | 'description' | 'unlisted' | 'editableByEveryone'
>

/** What a go link becomes as a Sim link, or why Sim would not take it. */
export type GoLinkFields =
  | { fields: SimLinkFields; notes: GleanImportNote[]; refusal?: undefined }
  | { refusal: Refusal }

const FIELD_NAMES: Record<string, string> = { name: 'Name', url: 'Destination' }

/** Whether a destination Sim took is a page of Glean itself. */
function isInGlean(url: string | null): boolean {
  if (!url) return false
  const { hostname } = new URL(url.replaceAll(SIM_LINK_VARIABLE, 'value'))
  return hostname === 'glean.com' || hostname.endsWith('.glean.com')
}

/**
 * Holds a Glean go link to Sim's own rules. What Sim can do without is left out and noted: a
 * default destination it does not allow, and the end of a long description.
 */
export function toSimLinkFields(link: GoLinkContent): GoLinkFields {
  const { urlTemplate, destinationUrl = null } = link
  const notes: GleanImportNote[] = []
  /** PostgreSQL text cannot hold a NUL. */
  const description = link.description?.replaceAll('\u0000', '').trim() ?? ''
  if (description.length > SIM_LINK_DESCRIPTION_MAX_LENGTH) notes.push('description_cut')
  const candidate = {
    name: link.alias,
    url: urlTemplate ?? destinationUrl ?? '',
    defaultUrl: null,
    description: truncateAtCodePoint(description, SIM_LINK_DESCRIPTION_MAX_LENGTH, ''),
    unlisted: link.unlisted,
    /** Nobody may change in Sim what they could not in Glean. */
    restrictEdit: !link.editableByEveryone,
  }
  const withoutDefault = simLinkFieldsSchema.safeParse(candidate)
  if (!withoutDefault.success) {
    const [{ path, message }] = withoutDefault.error.issues
    const detail = `${FIELD_NAMES[String(path[0])] ?? 'Link'}: ${message}`
    return { refusal: { outcome: 'failed', reason: 'rejected', detail } }
  }
  let fields = withoutDefault.data
  if (urlTemplate && destinationUrl) {
    const whole = simLinkFieldsSchema.safeParse({ ...candidate, defaultUrl: destinationUrl })
    if (whole.success) fields = whole.data
    else notes.push('default_left_out')
  }
  if (isInGlean(fields.url) || isInGlean(fields.defaultUrl)) notes.push('glean_links')
  return { fields, notes }
}

/**
 * A hash of what a person can change of a link. Kept as its revision, it tells an edit in Sim from
 * what else moves the link's update time, such as being handed to someone when its owner leaves.
 */
export function revisionOf(link: SimLinkFields): string {
  const { name, url, defaultUrl, description, unlisted, restrictEdit } = link
  return sha256Hex(JSON.stringify([name, url, defaultUrl, description, unlisted, restrictEdit]))
}

/** Two links under one name are the same link when they lead to the same places. */
export function leadsToTheSame(
  a: Pick<SimLinkFields, 'url' | 'defaultUrl'>,
  b: Pick<SimLinkFields, 'url' | 'defaultUrl'>
): boolean {
  return a.url === b.url && a.defaultUrl === b.defaultUrl
}
