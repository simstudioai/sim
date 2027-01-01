import { compareStrings } from '@sim/utils/string'

interface ToolSelectionMetadata {
  id: string
  name?: string
  description: string
  parameterNames?: readonly string[]
}

/** The model-visible metadata and binding of an already configured, callable tool. */
export interface ToolSelectionCandidate extends ToolSelectionMetadata {
  group: { id: string; name: string }
}

const MIN_CANDIDATES = 16
const NON_EXACT_ANCHOR_LIMIT = 32
const NON_EXACT_WIDTH = 64
const MAX_ADAPTIVE_WIDTH = 128
/** Shared metadata bounds for schema projection and ranking. */
export const TOOL_SELECTION_LIMITS = {
  candidateCount: 2048,
  nameLength: 512,
  parameterCount: 128,
  parameterNameLength: 128,
  totalMetadataLength: 2 * 1024 * 1024,
} as const

const MAX_QUERY_LENGTH = 8192
const MAX_QUERY_TERMS = 128
const MAX_DESCRIPTION_LENGTH = 4096
const NAME_WEIGHT = 4
const GROUP_NAME_WEIGHT = 6
const COMPARABLE_SCORE_RATIO = 0.8

const STOP_WORDS = new Set(
  'a about all am an and any are as at be by can could did do does for from get had has have help how i if in into is it its me my need of on or our please should so some that the their them then there these this those to tool tools use using via want was we were what when where which who will with would you your'.split(
    ' '
  )
)

/** Split snake-case, camelCase, acronyms, and prose into the same searchable words. */
function words(text: string): string[] {
  return (
    text
      .normalize('NFKC')
      .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
      .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
}

/** Fold regular English inflections while keeping short acronyms and non-English words intact. */
function termKey(word: string): string {
  if (word.length <= 3 || !/^[a-z]+$/.test(word)) return word

  let stem = word
  if (stem.length > 4 && stem.endsWith('ies')) stem = `${stem.slice(0, -3)}y`
  else if (/(ss|sh|ch|x|z|us)es$/.test(stem)) stem = stem.slice(0, -2)
  else if (stem.endsWith('s') && !/(ss|us|is)$/.test(stem)) stem = stem.slice(0, -1)

  const suffix = stem.endsWith('ing') ? 3 : stem.endsWith('ed') ? 2 : 0
  if (suffix > 0) {
    const base = stem.slice(0, -suffix)
    if (base.length >= 3 && /[aeiouy]/.test(base)) {
      stem = base.replace(/([bdfgmnprt])\1$/, '$1')
    }
  }
  return stem.length > 3 ? stem.replace(/e$/, '') : stem
}

function terms(input: readonly string[]): string[] {
  return input
    .filter((word) => word.length >= 2 && /\p{L}/u.test(word) && !STOP_WORDS.has(word))
    .map(termKey)
}

interface ToolkitMatch {
  id: string
  name: string
  named: boolean
  primaryNamed: boolean
  exact: boolean
  primaryExact: boolean
  primaryNames: string[][]
  weights: Map<string, number>
  score: number
}

function isNamedInQuery(nameWords: readonly string[], queryPhrase: string): boolean {
  if (nameWords.length === 0) return false
  const phrase = ` ${nameWords.join(' ')} `
  return phrase === queryPhrase || (nameWords.length > 1 && queryPhrase.includes(phrase))
}

function hasPrimaryNameOverlap(
  nameTerms: readonly string[],
  primaryTerms: ReadonlySet<string>
): boolean {
  const uniqueTerms = new Set(nameTerms)
  let shared = 0
  for (const term of uniqueTerms) {
    if (primaryTerms.has(term)) shared++
  }
  return shared >= 2 && shared >= uniqueTerms.size / 2
}

function matchToolMetadata(
  candidate: ToolSelectionMetadata,
  queryTerms: ReadonlySet<string>,
  weights: Map<string, number>
) {
  const idWords = words(candidate.id)
  const nameWords = candidate.name === candidate.id ? idWords : words(candidate.name ?? '')
  const idTerms = terms(idWords)
  const nameTerms = nameWords === idWords ? idTerms : terms(nameWords)
  const fields = [
    { weight: NAME_WEIGHT, terms: idTerms },
    { weight: NAME_WEIGHT, terms: nameTerms },
    { weight: 2, terms: terms(words(candidate.description)) },
    { weight: 1, terms: terms(candidate.parameterNames?.flatMap(words) ?? []) },
  ]
  for (const field of fields) {
    for (const term of field.terms) {
      if (queryTerms.has(term) && field.weight > (weights.get(term) ?? 0)) {
        weights.set(term, field.weight)
      }
    }
  }
  return { idWords, nameWords, idTerms, nameTerms }
}

/** Return the metadata size when every field fits its individual bound. */
export function getToolSelectionMetadataLength(
  candidate: ToolSelectionMetadata,
  group?: ToolSelectionCandidate['group']
): number | undefined {
  const nameLength = candidate.name?.length ?? 0
  if (
    (group &&
      (typeof group.id !== 'string' ||
        !group.id ||
        typeof group.name !== 'string' ||
        !group.name ||
        group.id.length > TOOL_SELECTION_LIMITS.nameLength ||
        group.name.length > TOOL_SELECTION_LIMITS.nameLength)) ||
    candidate.id.length > TOOL_SELECTION_LIMITS.nameLength ||
    nameLength > TOOL_SELECTION_LIMITS.nameLength ||
    candidate.description.length > MAX_DESCRIPTION_LENGTH ||
    (candidate.parameterNames?.length ?? 0) > TOOL_SELECTION_LIMITS.parameterCount
  ) {
    return undefined
  }

  let length =
    candidate.id.length +
    nameLength +
    candidate.description.length +
    (group ? group.id.length + group.name.length : 0)
  for (const name of candidate.parameterNames ?? []) {
    if (name.length > TOOL_SELECTION_LIMITS.parameterNameLength) return undefined
    length += name.length
  }
  return length
}

interface ToolMatch {
  id: string
  exact: boolean
  weights: Map<string, number>
  score: number
  strongPrimaryAnchor: boolean
}

/**
 * Rank individual tools using field-weighted inverse document frequency. Exact names lead the
 * ranking, and a primary-task name anchor must support narrowing. Keep an adaptive prefix that
 * widens for comparable matches and all matched query terms within a bounded budget.
 * Undefined retains the full catalog when evidence is insufficient or a budget is exceeded.
 */
export function selectRelevantToolIds(
  query: string,
  candidates: readonly ToolSelectionMetadata[],
  primaryQuery = query
): ReadonlySet<string> | undefined {
  if (
    candidates.length <= MIN_CANDIDATES ||
    candidates.length > TOOL_SELECTION_LIMITS.candidateCount ||
    query.length > MAX_QUERY_LENGTH ||
    primaryQuery.length > MAX_QUERY_LENGTH
  ) {
    return undefined
  }

  const queryWords = words(query)
  const queryTerms = new Set(terms(queryWords))
  if (queryTerms.size === 0 || queryTerms.size > MAX_QUERY_TERMS) return undefined

  const queryPhrase = ` ${queryWords.join(' ')} `
  const primaryWords = primaryQuery === query ? queryWords : words(primaryQuery)
  const primaryTerms = primaryWords === queryWords ? queryTerms : new Set(terms(primaryWords))
  if (primaryTerms.size > MAX_QUERY_TERMS) return undefined
  const primaryPhrase = primaryWords === queryWords ? queryPhrase : ` ${primaryWords.join(' ')} `
  const documentFrequencies = new Map<string, number>()
  const matches: ToolMatch[] = []
  let totalMetadataLength = 0
  for (const candidate of candidates) {
    const length = getToolSelectionMetadataLength(candidate)
    if (length === undefined) return undefined
    totalMetadataLength += length
    if (totalMetadataLength > TOOL_SELECTION_LIMITS.totalMetadataLength) return undefined

    const weights = new Map<string, number>()
    const { idWords, nameWords, idTerms, nameTerms } = matchToolMetadata(
      candidate,
      queryTerms,
      weights
    )
    const exact = isNamedInQuery(idWords, queryPhrase) || isNamedInQuery(nameWords, queryPhrase)
    if (!exact && weights.size === 0) continue
    for (const term of weights.keys()) {
      documentFrequencies.set(term, (documentFrequencies.get(term) ?? 0) + 1)
    }
    const strongPrimaryAnchor =
      (primaryWords === queryWords
        ? exact
        : isNamedInQuery(idWords, primaryPhrase) || isNamedInQuery(nameWords, primaryPhrase)) ||
      hasPrimaryNameOverlap(idTerms, primaryTerms) ||
      hasPrimaryNameOverlap(nameTerms, primaryTerms)
    matches.push({ id: candidate.id, exact, weights, score: 0, strongPrimaryAnchor })
  }

  const inverseFrequency = new Map<string, number>()
  for (const [term, frequency] of documentFrequencies) {
    inverseFrequency.set(
      term,
      Math.log(1 + (candidates.length - frequency + 0.5) / (frequency + 0.5))
    )
  }
  for (const match of matches) {
    for (const term of queryTerms) {
      match.score += (match.weights.get(term) ?? 0) * (inverseFrequency.get(term) ?? 0)
    }
  }
  matches.sort(
    (left, right) =>
      Number(right.exact) - Number(left.exact) ||
      right.score - left.score ||
      compareStrings(left.id, right.id)
  )

  const best = matches[0]
  if (!best) return undefined
  const selectionLimit = best.exact ? MIN_CANDIDATES : NON_EXACT_ANCHOR_LIMIT
  const selected = matches.slice(0, selectionLimit)
  const anchored = selected.some((match) => {
    if (match.exact) return true
    let distinctiveNameTerms = 0
    for (const [term, weight] of match.weights) {
      if (
        weight === NAME_WEIGHT &&
        (documentFrequencies.get(term) ?? candidates.length) <= candidates.length / 2
      ) {
        distinctiveNameTerms++
      }
    }
    return distinctiveNameTerms >= 2
  })
  if (!anchored || !selected.some((match) => match.strongPrimaryAnchor)) return undefined

  const maxWidth = Math.max(
    selectionLimit,
    Math.min(MAX_ADAPTIVE_WIDTH, Math.ceil(candidates.length / 2))
  )
  let width = Math.min(best.exact ? selectionLimit : NON_EXACT_WIDTH, matches.length)
  if (width > maxWidth) return undefined
  while (
    width < matches.length &&
    (matches[width].exact ||
      (!best.exact && matches[width].score >= best.score * COMPARABLE_SCORE_RATIO))
  ) {
    if (width === maxWidth) return undefined
    width++
  }

  if (width < matches.length) {
    const covered = new Set<string>()
    for (let index = 0; index < width; index++) {
      for (const term of matches[index].weights.keys()) covered.add(term)
    }
    while (covered.size < documentFrequencies.size && width < matches.length) {
      if (width === maxWidth) return undefined
      for (const term of matches[width].weights.keys()) covered.add(term)
      width++
    }
  }

  // Round the default prefix upward to leave room for nearby candidates with weaker evidence.
  const finalWidth = Math.min(maxWidth, 2 ** Math.ceil(Math.log2(width)))
  return new Set(matches.slice(0, finalWidth).map((match) => match.id))
}

/**
 * Rank configured toolkit bindings using the strongest matching field per query term and inverse
 * toolkit frequency. Repeated metadata and multiple members do not accumulate weight. Explicit
 * toolkit names take precedence, and exact operation mentions remain eligible for selection.
 * A complete structured result value can name an operation for the next generation.
 * Undefined retains the full catalog when the current task lacks confident evidence or selection
 * is skipped. A confident match can include every toolkit. Only group IDs are returned, so callers
 * retain all eligible members.
 */
export function selectRelevantToolkitIds(
  query: string,
  candidates: readonly ToolSelectionCandidate[],
  primaryQuery = query,
  structuredResultValues: readonly string[] = []
): ReadonlySet<string> | undefined {
  if (
    candidates.length <= MIN_CANDIDATES ||
    candidates.length > TOOL_SELECTION_LIMITS.candidateCount ||
    query.length > MAX_QUERY_LENGTH ||
    primaryQuery.length > MAX_QUERY_LENGTH
  ) {
    return undefined
  }

  const queryWords = words(query)
  const normalizedQuery = terms(queryWords)
  const queryTerms = new Set(normalizedQuery)
  const primaryWords = primaryQuery === query ? queryWords : words(primaryQuery)
  const normalizedPrimary = terms(primaryWords)
  const primaryTerms = new Set(normalizedPrimary)
  if (
    queryTerms.size === 0 ||
    queryTerms.size > MAX_QUERY_TERMS ||
    primaryTerms.size === 0 ||
    primaryTerms.size > MAX_QUERY_TERMS
  ) {
    return undefined
  }

  const queryPhrase = ` ${queryWords.join(' ')} `
  const primaryPhrase = ` ${primaryWords.join(' ')} `
  const queryTermPhrase = ` ${normalizedQuery.join(' ')} `
  const primaryTermPhrase = ` ${normalizedPrimary.join(' ')} `
  const resultPhrases = structuredResultValues.length
    ? new Set(structuredResultValues.map((value) => words(value).join(' ')))
    : undefined
  const groups = new Map<string, ToolkitMatch>()
  let totalMetadataLength = 0

  for (const candidate of candidates) {
    const length = getToolSelectionMetadataLength(candidate, candidate.group)
    if (length === undefined) return undefined
    totalMetadataLength += length
    if (totalMetadataLength > TOOL_SELECTION_LIMITS.totalMetadataLength) return undefined

    const { id, name } = candidate.group
    let match = groups.get(id)
    if (match && match.name !== name) return undefined
    if (!match) {
      const nameWords = words(name)
      const nameTerms = terms(nameWords)
      const phrase = ` ${nameWords.join(' ')} `
      match = {
        id,
        name,
        named: nameTerms.length > 0 && queryPhrase.includes(phrase),
        primaryNamed: nameTerms.length > 0 && primaryPhrase.includes(phrase),
        exact: false,
        primaryExact: false,
        primaryNames: [],
        weights: new Map(),
        score: 0,
      }
      groups.set(id, match)
      for (const term of nameTerms) {
        if (queryTerms.has(term)) match.weights.set(term, GROUP_NAME_WEIGHT)
      }
    }

    const { idWords, nameWords, idTerms, nameTerms } = matchToolMetadata(
      candidate,
      queryTerms,
      match.weights
    )
    for (const [name, normalized] of [
      [idWords, idTerms],
      [nameWords, nameTerms],
    ]) {
      if (normalized.length === 0) continue
      if (
        isNamedInQuery(name, queryPhrase) ||
        resultPhrases?.has(name.join(' ')) ||
        (normalized.length > 1 && isNamedInQuery(normalized, queryTermPhrase))
      ) {
        match.exact = true
      }
      if (
        isNamedInQuery(name, primaryPhrase) ||
        (normalized.length > 1 && isNamedInQuery(normalized, primaryTermPhrase))
      ) {
        match.primaryExact = true
      }
      if (hasPrimaryNameOverlap(normalized, primaryTerms)) {
        match.primaryNames.push(normalized.filter((term) => primaryTerms.has(term)))
      }
    }
  }

  if (groups.size < 2) return undefined
  const documentFrequencies = new Map<string, number>()
  for (const match of groups.values()) {
    for (const term of match.weights.keys()) {
      documentFrequencies.set(term, (documentFrequencies.get(term) ?? 0) + 1)
    }
  }

  const inverseFrequency = new Map<string, number>()
  for (const [term, frequency] of documentFrequencies) {
    inverseFrequency.set(term, Math.log(1 + (groups.size - frequency + 0.5) / (frequency + 0.5)))
  }
  const matches = [...groups.values()].filter((match) => match.exact || match.weights.size > 0)
  for (const match of matches) {
    for (const term of queryTerms) {
      match.score += (match.weights.get(term) ?? 0) * (inverseFrequency.get(term) ?? 0)
    }
  }
  matches.sort((left, right) => right.score - left.score || compareStrings(left.id, right.id))

  const distinctiveTerms = new Set(
    [...documentFrequencies]
      .filter(([, frequency]) => frequency <= Math.ceil(groups.size / 2))
      .map(([term]) => term)
  )
  const anchors = matches.filter(
    (match) =>
      match.primaryNamed ||
      match.primaryExact ||
      match.primaryNames.some(
        (name) => new Set(name.filter((term) => distinctiveTerms.has(term))).size >= 2
      )
  )
  if (anchors.length === 0) return undefined

  const selected = new Set(
    matches.filter((match) => match.named || match.exact).map((match) => match.id)
  )
  if (!anchors.some((match) => match.primaryNamed)) {
    const threshold = anchors[0].score * COMPARABLE_SCORE_RATIO
    for (const anchor of anchors) {
      if (anchor.primaryExact || anchor.score >= threshold) selected.add(anchor.id)
    }
  }

  if (selected.size === 0) return undefined
  return new Set(matches.filter((match) => selected.has(match.id)).map((match) => match.id))
}
