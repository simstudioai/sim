import { SIM_LINK_URL_MAX_LENGTH } from '@sim/browser-extension-protocol'

/**
 * Where a variable go link leads without a value, which an admin has to see before they confirm it.
 * An item has one place for an address, so this one is kept as the only facts of a listed link. A
 * listing cuts each of those short at 480 characters, so a longer address is kept in pieces.
 */
const PIECE_LENGTH = 200

export function defaultUrlNotes(defaultUrl: string | undefined): string[] {
  /** Sim has no longer ones, and leaves such a default out. */
  if (!defaultUrl || defaultUrl.length > SIM_LINK_URL_MAX_LENGTH) return []
  const characters = [...defaultUrl]
  return Array.from({ length: Math.ceil(characters.length / PIECE_LENGTH) }, (_, index) =>
    characters.slice(index * PIECE_LENGTH, (index + 1) * PIECE_LENGTH).join('')
  )
}

export function defaultUrlOf(previewNotes: readonly string[]): string | null {
  return previewNotes.join('') || null
}
