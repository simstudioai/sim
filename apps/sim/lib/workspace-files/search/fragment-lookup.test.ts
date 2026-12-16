import { describe, expect, it } from 'vitest'
import { FILE_SEARCH_CHUNK_BYTES } from '@/lib/workspace-files/search/constants'
import { planFragmentLookup } from '@/lib/workspace-files/search/fragment-lookup'
import {
  iterateFileSearchChunks,
  planFileSearchIndex,
} from '@/lib/workspace-files/search/index-plan'

const signal = new AbortController().signal

/** Distinct 2-, 3- and 4-byte code points, so no three-code-point run of a term recurs. */
function term(length: number): string {
  return Array.from({ length }, (_, i) =>
    String.fromCodePoint([0x100, 0x4e00, 0x1f300][i % 3] + Math.floor(i / 3))
  ).join('')
}

function fragmentsOf(line: string): string[] {
  const plan = planFileSearchIndex({ text: line, partial: false }, signal)
  const chunks = [...iterateFileSearchChunks(plan, signal)]
  expect(chunks.every((chunk) => chunk.fragment)).toBe(true)
  return chunks.map((chunk) => chunk.content)
}

/** The candidate rule `candidates.ts` applies to each fragment, in code points. */
function isCandidate(fragment: string, text: string): boolean {
  const { literal, parts, edge } = planFragmentLookup(text)
  if (!parts.some((part) => fragment.includes(part))) return false
  if (edge === null) return true
  const characters = [...fragment]
  return (
    fragment.includes(literal) ||
    characters.slice(-edge).join('').includes(parts[0]) ||
    characters
      .slice(0, edge)
      .join('')
      .includes(parts[parts.length - 1])
  )
}

describe('long-line fragment lookup', () => {
  it.each([
    ['ASCII', 'wxyz', 'a'],
    ['ASCII', 'wxyzv', 'ab '],
    ['ASCII', 'contract', 'a'],
    ['ASCII, one part to look up by', 'foo => {', 'é'],
    ['ASCII, letters only at the end', '=> {abc', 'é'],
    ['2-byte', term(6), 'é'],
    ['4-byte', term(7), '😀'],
    ['mixed', term(13), 'aé😀'],
    ['mixed', term(64), 'é'],
    ['mixed', term(512), 'aé😀'],
  ])('finds every %s occurrence crossing a fragment boundary (%#)', (_text, literal, filler) => {
    expect(planFragmentLookup(literal).parts.some((part) => /\p{Cs}/u.test(part))).toBe(false)
    const characters = [...literal]
    const fillers = [...filler.repeat(Math.ceil(12_000 / [...filler].length))]
    const crossings: number[] = []
    for (let cut = 3; cut < characters.length; cut++) {
      /** Filler, then ASCII padding, up to exactly the chunk bound minus the term's first `cut`. */
      const room = FILE_SEARCH_CHUNK_BYTES - Buffer.byteLength(characters.slice(0, cut).join(''))
      let lead = 0
      let leadBytes = 0
      while (leadBytes + Buffer.byteLength(fillers[lead]) <= room)
        leadBytes += Buffer.byteLength(fillers[lead++])
      const prefix = 'b'.repeat(room - leadBytes) + fillers.slice(0, lead).join('')
      const fragments = fragmentsOf(prefix + literal + fillers.slice(lead).join(''))
      if (!fragments.some((fragment) => fragment.includes(literal)))
        crossings.push([...fragments[0]].length - [...prefix].length)
      expect(fragments.some((fragment) => isCandidate(fragment, literal))).toBe(true)
    }
    /** The chunker cut every placement where it was placed: at least three code points per side. */
    expect(crossings).toEqual(Array.from({ length: characters.length - 3 }, (_, i) => i + 3))
  })
})
