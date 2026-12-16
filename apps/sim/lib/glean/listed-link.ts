import { SIM_LINK_URL_MAX_LENGTH } from '@sim/browser-extension-protocol'
import type { GleanOtherRef } from '@/lib/glean/types'

/**
 * What an admin has to see of a listed go link before they confirm it. A listing keeps only a few
 * plain facts of any item, so these travel among them, and only here are they written and read. The
 * whole company sees all of it in Glean. An unlisted link never has any.
 */
interface ListedLinkFacts {
  creatorEmail: string | null
  /** Where a variable link leads without a value. */
  defaultUrl: string | null
}

const CREATOR = 'creator:'
const DEFAULT = 'default:'
/** A listing cuts each fact short at 480 characters, so a longer destination is kept in pieces. */
const PIECE_LENGTH = 200

function piecesOf(url: string): string[] {
  const characters = [...url]
  return Array.from({ length: Math.ceil(characters.length / PIECE_LENGTH) }, (_, index) =>
    characters.slice(index * PIECE_LENGTH, (index + 1) * PIECE_LENGTH).join('')
  )
}

export function listedLinkRef(link: {
  destinationUrl?: string
  urlTemplate?: string
  creatorEmail: string
}): Pick<GleanOtherRef, 'sourceUrl' | 'previewNotes'> {
  const defaultUrl = link.urlTemplate && link.destinationUrl
  /** Sim has no longer ones, and leaves such a default out. */
  const isKept = defaultUrl && defaultUrl.length <= SIM_LINK_URL_MAX_LENGTH
  return {
    sourceUrl: link.urlTemplate ?? link.destinationUrl,
    previewNotes: [
      ...(link.creatorEmail ? [`${CREATOR}${link.creatorEmail}`] : []),
      ...(isKept ? piecesOf(defaultUrl).map((piece) => `${DEFAULT}${piece}`) : []),
    ],
  }
}

export function readListedLinkFacts(previewNotes: readonly string[]): ListedLinkFacts {
  const valuesOf = (mark: string) =>
    previewNotes.flatMap((note) => (note.startsWith(mark) ? note.slice(mark.length) : []))
  return {
    creatorEmail: valuesOf(CREATOR)[0] ?? null,
    defaultUrl: valuesOf(DEFAULT).join('') || null,
  }
}
