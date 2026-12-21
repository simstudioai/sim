/**
 * Office draws bullets, arrows and check boxes as characters of a symbol font, whose codes mean
 * nothing without that font: most devices have none of them, and the Symbol font on macOS has no
 * glyph at the codes Office writes. Maps the symbols Office offers to the Unicode characters that
 * every text font, or its fallback, can draw.
 */

/** Keyed by lowercase font name, then by the symbol's code in that font. */
const UNICODE_SYMBOLS: Record<string, Record<number, string>> = {
  symbol: {
    42: '∗',
    45: '−',
    167: '♣',
    168: '♦',
    169: '♥',
    170: '♠',
    172: '←',
    173: '↑',
    174: '→',
    175: '↓',
    176: '°',
    183: '•',
    222: '⇒',
  },
  wingdings: {
    108: '●',
    110: '■',
    111: '□',
    113: '❑',
    114: '❒',
    117: '◆',
    118: '❖',
    159: '•',
    167: '▪',
    168: '◻',
    216: '➢',
    223: '←',
    224: '→',
    225: '↑',
    226: '↓',
    232: '➔',
    240: '⇨',
    251: '✗',
    252: '✓',
    253: '☒',
    254: '☑',
  },
}

/** Where Office puts a symbol font's characters when it writes them as Unicode. */
const PRIVATE_USE_START = 0xf000

/**
 * The Unicode text for `text` written in the symbol font `fontFamily`, or `null` when the font is
 * not one of them or any character has no counterpart here, so the text should keep its font.
 */
export function unicodeSymbolText(fontFamily: string, text: string): string | null {
  const symbols = UNICODE_SYMBOLS[fontFamily.replace(/["']/g, '').trim().toLowerCase()]
  if (!symbols || !text) return null
  let result = ''
  for (const character of text) {
    const code = character.charCodeAt(0)
    const symbol = symbols[code >= PRIVATE_USE_START ? code - PRIVATE_USE_START : code]
    if (!symbol) return null
    result += symbol
  }
  return result
}
