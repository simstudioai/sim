import { findTermMatches, queryTerms, textWords } from '@/lib/knowledge/search/snippet'

/**
 * How a plain query's words must match a document. Confluence, Jira and GitLab require every word
 * by default, so one word a page lacks hides it; `any` also matches pages that contain only
 * some of the query's words.
 */
export type TextMatch = 'all' | 'any'

/** Terms an any-term query sends; more would make the provider query long without adding recall. */
const MAX_ANY_TERMS = 8

/**
 * Ranking also counts two-letter words such as `AI` or `VM`: every title word counts toward the
 * title's share of query terms, so skipping them would rank a page named `AI agents` below one
 * named `Agents` for the query `AI agents`.
 */
const MIN_RANKING_TERM_LENGTH = 2

/** Words that match nearly every page, so they would make an any-term query return noise. */
const STOPWORDS = new Set([
  'about',
  'all',
  'am',
  'an',
  'and',
  'any',
  'are',
  'as',
  'at',
  'be',
  'by',
  'can',
  'could',
  'did',
  'do',
  'does',
  'for',
  'from',
  'had',
  'has',
  'have',
  'he',
  'how',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'me',
  'my',
  'no',
  'not',
  'of',
  'on',
  'or',
  'our',
  'should',
  'so',
  'that',
  'the',
  'their',
  'there',
  'this',
  'to',
  'up',
  'us',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
])

/**
 * The query's distinctive terms, longest first, each counted once whatever its case. Fewer than
 * two means an any-term query would match the same pages as the all-terms one.
 */
export function significantTerms(query: string, minLength?: number): string[] {
  return distinctTerms(query, (term) => term.toLowerCase(), minLength)
}

/** A two-letter word written in capitals, such as `IT` or `US`, is an acronym, not a stopword. */
const isStopword = (term: string) =>
  STOPWORDS.has(term.toLowerCase()) && !(term.length === 2 && term === term.toUpperCase())

/**
 * A `key:value` or `key:"quoted value"` qualifier such as `repo:org/name` or `-path:docs/`,
 * excluding URLs such as `https://…`. It narrows a search but finds nothing alone, and its value is
 * matched as written.
 */
export const SEARCH_QUALIFIER = /^-?[a-z][\w-]*:(?!\/\/)\S/i

/** Stopwords that negate, so dropping them would reverse what a query asks for. */
const NEGATIONS = new Set(['no', 'not'])

/** Syntax relating words to each other: a quoted phrase, a group, or a boolean operator. */
const SEARCH_SYNTAX = /["()|]|(?:^|\s)(?:AND|OR|NOT)(?:\s|$)/

/**
 * A query without its stopwords, its other words and qualifiers kept in order, for providers
 * whose text search requires every word: a question such as `how to diagnose the battery`
 * otherwise matches only items that also contain `how`, `to` and `the`. Negations are kept, and
 * sentence punctuation ending a word is dropped. A query using search syntax is kept as written, since removing a
 * word could leave an operator without its operand, and so is one left with no positive search
 * term, which would otherwise widen to everything its qualifiers allow.
 */
export function withoutStopwords(query: string): string {
  const text = query.trim()
  if (SEARCH_SYNTAX.test(text)) return text
  const kept = text
    .split(/\s+/)
    .map((word) => (SEARCH_QUALIFIER.test(word) ? word : word.replace(/[.,;:!?]+$/, '')))
    .filter((word) => word && (NEGATIONS.has(word.toLowerCase()) || !isStopword(word)))
  const terms = kept.filter((word) => !SEARCH_QUALIFIER.test(word) && !word.startsWith('-'))
  return terms.length ? kept.join(' ') : text
}

function distinctTerms(
  query: string,
  keyOf: (term: string) => string,
  minLength?: number
): string[] {
  const seen = new Set<string>()
  return queryTerms(query, minLength)
    .filter((term) => {
      const key = keyOf(term)
      if (isStopword(term) || seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, MAX_ANY_TERMS)
}

/**
 * One key for a word and its regular plural (`token`/`tokens`, `process`/`processes`). As in the
 * Porter stemmer, a final `-y` and `-ie(s)` fold to `i`, so `policy`/`policies` and
 * `movie`/`movies` each share a key. A word of two letters or fewer is its own key, so `OS` never
 * folds to the letter `o`.
 */
function singularKey(term: string): string {
  const key = term.toLowerCase()
  if (key.length <= 2) return key
  const stripped = /[^su]s$/.test(key) ? key.slice(0, -1) : key
  const stem = /(?:s|x|z|ch|sh|i)e$/.test(stripped) ? stripped.slice(0, -1) : stripped
  return stem.replace(/y$/, 'i')
}

/** Escapes a value for a quoted JQL or CQL string, treating Lucene operators as literal text. */
const escapeSearchPhrase = (value: string) =>
  JSON.stringify(value.replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, '\\$&'))

/**
 * Words Jira's default English index leaves out of text search
 * (https://support.atlassian.com/jira-software-cloud/docs/search-for-work-items-using-the-text-field/).
 * A `text ~` clause holding only these matches nothing there, and Jira can refuse the whole query.
 */
const JIRA_RESERVED_WORDS = new Set(
  `a an abort access add after alias all alter and any are as asc at audit avg be before begin
   between boolean break but by byte catch cf char character check checkpoint collate collation
   column commit connect continue count create current date decimal declare decrement default
   defaults define delete delimiter desc difference distinct divide do double drop else empty
   encoding end equals escape exclusive exec execute exists explain false fetch file field first
   float for from function go goto grant greater group having identified if immediate in
   increment index initial inner inout input insert int integer intersect intersection into is
   isempty isnull it join last left less like limit lock long max min minus mode modify modulo
   more multiply next no noaudit not notin nowait null number object of on option or order outer
   output power previous prior privileges public raise raw remainder rename resource return
   returns revoke right row rowid rownum rows select session set share size sqrt start strict
   string subtract such sum synonym table that the their then there these they this to trans
   transaction trigger true uid union unique update user validate values view was when whenever
   where while will with`.split(/\s+/)
)

/**
 * Whether Jira's index keeps any of a word's parts. Jira splits `user-access` into `user` and
 * `access` and reads `user's` as `user`, and drops single letters, so a word survives only if a
 * part of two or more characters is not reserved.
 */
function jiraSearchable(word: string): boolean {
  return word
    .toLowerCase()
    .replace(/['’]s\b/gu, '')
    .split(/[^\p{L}\p{N}]+/u)
    .some((part) => part.length > 1 && !JIRA_RESERVED_WORDS.has(part))
}

/**
 * The `text ~` clause for a plain query in Jira JQL. `any` ORs every pair of the query's longest
 * terms, so a match contains at least two of them somewhere in the issue, or either term of a
 * two-term query. Jira stems text search, so a word and its plural share one term. Pairs leave out
 * Jira's reserved words, since a clause of one alone can make Jira refuse the query.
 */
export function jiraTextClause(text: string, match: TextMatch = 'all'): string {
  const terms =
    match === 'any'
      ? distinctTerms(text.split(/\s+/).filter(jiraSearchable).join(' '), singularKey)
      : []
  if (terms.length < 2) return `text ~ ${escapeSearchPhrase(text)}`
  const clause = (term: string) => `text ~ ${escapeSearchPhrase(term)}`
  const groups =
    terms.length === 2
      ? terms.map(clause)
      : terms.flatMap((first, index) =>
          terms.slice(index + 1).map((second) => `(${clause(first)} AND ${clause(second)})`)
        )
  return `(${groups.join(' OR ')})`
}

/**
 * GitLab answers a query of more `|` alternatives than this with an empty page, as abuse, and
 * reports nothing (`MAX_PIPE_SYNTAX_FILTERS` in its `Gitlab::Search::AbuseDetection`).
 */
const GITLAB_MAX_ALTERNATIVES = 5

/** GitLab's advanced search operators beyond `SEARCH_SYNTAX`, such as `-` excluding a word. */
const GITLAB_SEARCH_OPERATOR = /[~*\\+!#]|(?:^|\s)-/

/**
 * The GitLab advanced search query matching any of a plain query's longest terms. `undefined` for a
 * query that uses GitLab's own syntax, which is searched only as written, so no term ever needs
 * escaping, and for one with a single term, which the all-terms search covered.
 */
export function gitLabAnyTermQuery(text: string): string | undefined {
  if (
    SEARCH_SYNTAX.test(text) ||
    GITLAB_SEARCH_OPERATOR.test(text) ||
    text.split(/\s+/).some((word) => SEARCH_QUALIFIER.test(word))
  )
    return undefined
  const terms = distinctTerms(text, singularKey).slice(0, GITLAB_MAX_ALTERNATIVES)
  return terms.length < 2 ? undefined : terms.join(' | ')
}

/**
 * The text clause for a plain query in Confluence CQL. `any` uses `siteSearch`, Confluence's own
 * relevance search, which ranks a page with the query's rarer words above the many pages sharing
 * one common word, where a `text ~` OR query ranks them the other way round.
 *
 * Confluence answers HTTP 400 to the escaped colon or backslash this phrase would carry, and its
 * analyzer splits words on both, so they go as spaces. `undefined` means nothing is left to match:
 * Confluence would list every page for such a phrase, so callers search nothing instead.
 */
export function confluenceTextClause(text: string, match: TextMatch = 'all'): string | undefined {
  const searchable = text.replace(/[:\\]/g, ' ').trim()
  return searchable
    ? `${match === 'any' ? 'siteSearch' : 'text'} ~ ${escapeSearchPhrase(searchable)}`
    : undefined
}

/** How many distinct terms occur as whole words in the text. */
export function termCoverage(text: string, terms: readonly string[]): number {
  return terms.filter((term) => findTermMatches(text, [term]).length > 0).length
}

/**
 * The query's distinct terms as a stemmed search counts them, and how many of them a text holds.
 * Query and text words are compared by their singular key, so a word and its regular plural count
 * as one term; a term with punctuation inside it is matched as written.
 */
function stemmedTerms(
  query: string,
  minLength?: number
): {
  count: number
  /** At least half the terms, the minimum a partial match must hold. */
  required: number
  held: (text: string) => number
} {
  const terms = distinctTerms(query, singularKey, minLength)
  const keys = terms.map(singularKey)
  return {
    count: terms.length,
    required: Math.ceil(terms.length / 2),
    held: (text) => {
      const words = new Set(textWords(text).map(singularKey))
      return terms.filter(
        (term, index) => words.has(keys[index]) || findTermMatches(text, [term]).length > 0
      ).length
    },
  }
}

/**
 * A sort key, highest first, for comparing results from different sources against a plain query:
 * the terms the title and text hold together, then the terms the title holds, then the share of
 * the title's words that are query terms, so a page named for the query leads one that mentions it.
 * Each source ranks only its own results, so this is the comparison they share.
 */
export function queryRelevance(
  query: string
): (title: string, text: string) => [number, number, number] {
  const { held } = stemmedTerms(query, MIN_RANKING_TERM_LENGTH)
  return (title, text) => {
    const inTitle = held(title)
    return [held(`${title}\n${text}`), inTitle, inTitle / Math.max(1, textWords(title).length)]
  }
}

/**
 * A test for whether a text holds at least half the query's distinct terms, as `stemmedTerms`
 * counts them.
 */
export function holdsHalfTheTerms(query: string): (text: string) => boolean {
  const { required, held } = stemmedTerms(query)
  return (text) => held(text) >= required
}
