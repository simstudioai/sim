const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * The glyph an avatar shows in place of a photo: the name's first letter or digit, in any script,
 * so `🚀 Launch crew` reads `L` and `<b>x</b>` reads `B`. A name with neither falls back to its
 * first whole grapheme (never half of an emoji's surrogate pair), and a blank one to `?`.
 */
export function avatarInitial(name: string | undefined): string {
  const label = name?.trim()
  if (!label) return '?'
  const letter = label.match(/[\p{L}\p{N}]/u)?.[0]
  if (letter) return letter.toLocaleUpperCase()
  const first = graphemes.segment(label)[Symbol.iterator]().next()
  return first.done ? '?' : first.value.segment
}
