import { MEET_SPEAKER_NAME_MAX_LENGTH } from '@sim/browser-extension-protocol'

/**
 * Google Meet's call page as the open-source reader in fastrepl/anarlog
 * (browser-meeting-extension/extension/meeting-speakers.js) reads it: each participant's tile
 * carries their id, the owner's own tile holds an element naming them, and Meet lights the tile of
 * whoever speaks with a ring.
 */
const TILE = '[data-participant-id]'
const SELF = '[data-self-name]'
const TILE_NAME = '[data-participant-name], [data-name]'
/** How deep in a tile its ring may be drawn. */
const RING_DEPTH = 3
/** Fewer people than this in the call is a call of two, or of one. */
const MIN_PEOPLE = 3
/** A call's own address, such as `/abc-defg-hij`. */
const CALL_PATH = /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/

export const isCallPath = (pathname: string) => CALL_PATH.test(pathname)

const clean = (text: string | null | undefined) =>
  (text ?? '').replaceAll('\u0000', '').trim().replace(/\s+/g, ' ')

const isTransparent = (color: string) => /^(transparent|rgba\([^)]*,\s*0\))/.test(color)

/** Whether an element draws a visible ring at least 2 px wide: an outline, border or shadow. */
function isRinged(element: Element): boolean {
  if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
  const style = getComputedStyle(element)
  const draws = (width: string, kind: string, color: string) =>
    Number.parseFloat(width) >= 2 && kind !== 'none' && kind !== 'hidden' && !isTransparent(color)
  return (
    draws(style.outlineWidth, style.outlineStyle, style.outlineColor) ||
    draws(style.borderTopWidth, style.borderTopStyle, style.borderTopColor) ||
    // Chrome computes each shadow as `<color> <x> <y> <blur> <spread>`; the spread is the ring.
    style.boxShadow
      .split(/,(?![^(]*\))/)
      .some(
        (shadow) =>
          Number.parseFloat(shadow.match(/-?\d+(?:\.\d+)?px/g)?.[3] ?? '') >= 2 &&
          !isTransparent(shadow.trim())
      )
  )
}

function isLit(tile: Element): boolean {
  let level = [tile]
  for (let depth = 0; depth <= RING_DEPTH && level.length > 0; depth++) {
    if (level.some(isRinged)) return true
    level = level.flatMap((element) => [...element.children])
  }
  return false
}

/** The name a tile shows, or '' for none Sim could keep. */
function nameOf(tile: Element): string {
  const name =
    clean(tile.querySelector(TILE_NAME)?.textContent) || clean(tile.getAttribute('aria-label'))
  return name.length <= MEET_SPEAKER_NAME_MAX_LENGTH ? name : ''
}

/**
 * Who Meet shows speaking now, when that is one person besides the owner in a call of three or
 * more: null while it shows nobody, the owner alone, more than one person, or someone whose name
 * another person in the call, the owner included, also has.
 */
export function readSpeaker(root: ParentNode): string | null {
  const selfName = clean(root.querySelector(SELF)?.getAttribute('data-self-name'))
  const people = new Map<string, { name: string; self: boolean; lit: boolean }>()
  for (const tile of root.querySelectorAll(TILE)) {
    const id = tile.getAttribute('data-participant-id')
    if (!id) continue
    // Meet can show one person twice, as a camera and as a presentation.
    const person = people.get(id) ?? { name: '', self: false, lit: false }
    person.name ||= nameOf(tile)
    person.self ||= tile.querySelector(SELF) !== null
    person.lit ||= isLit(tile)
    people.set(id, person)
  }
  // A call of two is named from who is in it instead, and the desktop app does that.
  if (people.size < MIN_PEOPLE) return null
  const everyone = [...people.values()]
  const speaking = everyone.filter(({ self, lit }) => lit && !self)
  if (speaking.length !== 1) return null
  const [{ name }] = speaking
  const isTheirsAlone =
    name !== selfName && everyone.filter((person) => person.name === name).length === 1
  return name !== '' && isTheirsAlone ? name : null
}
