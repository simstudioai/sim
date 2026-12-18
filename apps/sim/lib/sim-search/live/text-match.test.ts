import { describe, expect, it } from 'vitest'
import {
  confluenceTextClause,
  holdsHalfTheTerms,
  jiraTextClause,
  queryRelevance,
  withoutStopwords,
} from '@/lib/sim-search/live/text-match'

describe('text match clauses', () => {
  it('matches either term of a two-term query, leaving out stopwords', () => {
    expect(jiraTextClause('what is the release process', 'any')).toBe(
      '(text ~ "release" OR text ~ "process")'
    )
  })

  it('requires two of the terms of a longer query anywhere in the full text', () => {
    expect(jiraTextClause('contractor offboarding runbook', 'any')).toBe(
      '((text ~ "offboarding" AND text ~ "contractor") OR (text ~ "offboarding" AND text ~ "runbook") OR (text ~ "contractor" AND text ~ "runbook"))'
    )
  })

  it('counts a term once whatever its case, so a pair always holds two different words', () => {
    expect(jiraTextClause('API api rollout', 'any')).toBe('(text ~ "rollout" OR text ~ "API")')
  })

  it('pairs up to eight distinct terms of a long query', () => {
    const clause = jiraTextClause(
      'rotate expired gateway credentials ahead of quarterly compliance review deadline',
      'any'
    )
    expect(clause.match(/text ~/g)).toHaveLength(56)
  })

  it("leaves Jira's reserved words out of pairs, since a clause of one can make Jira refuse the query", () => {
    expect(jiraTextClause('reset user access before the build server migration', 'any')).toBe(
      '((text ~ "migration" AND text ~ "server") OR (text ~ "migration" AND text ~ "reset") OR (text ~ "migration" AND text ~ "build") OR (text ~ "server" AND text ~ "reset") OR (text ~ "server" AND text ~ "build") OR (text ~ "reset" AND text ~ "build"))'
    )
    expect(jiraTextClause("user's file-access deploy pipeline", 'any')).toBe(
      '(text ~ "pipeline" OR text ~ "deploy")'
    )
    expect(jiraTextClause('update user access', 'any')).toBe('text ~ "update user access"')
  })

  it('spends one pair slot on a word and its plural, which Jira stems alike', () => {
    expect(jiraTextClause('token tokens rotation', 'any')).toBe(
      '(text ~ "rotation" OR text ~ "tokens")'
    )
    expect(jiraTextClause('processes process', 'any')).toBe('text ~ "processes process"')
    expect(jiraTextClause('statuses status', 'any')).toBe('text ~ "statuses status"')
    expect(jiraTextClause('status focus', 'any')).toBe('(text ~ "status" OR text ~ "focus")')
  })

  it('relaxes a Confluence query to its relevance-ranked site search', () => {
    expect(confluenceTextClause('release process', 'all')).toBe('text ~ "release process"')
    expect(confluenceTextClause('what is the release process', 'any')).toBe(
      'siteSearch ~ "what is the release process"'
    )
    expect(confluenceTextClause('token tokens rotation', 'any')).toBe(
      'siteSearch ~ "token tokens rotation"'
    )
  })

  it('escapes every term so a term cannot add query syntax', () => {
    expect(jiraTextClause('ci/cd say"hi', 'any')).toBe(
      String.raw`(text ~ "say\\\"hi" OR text ~ "ci\\/cd")`
    )
    expect(confluenceTextClause('ci/cd say"hi', 'any')).toBe(
      String.raw`siteSearch ~ "ci\\/cd say\\\"hi"`
    )
  })

  it('sends a colon or backslash to Confluence as a word break, which it otherwise rejects', () => {
    expect(confluenceTextClause('Security: Weekly Report', 'all')).toBe(
      'text ~ "Security  Weekly Report"'
    )
    expect(confluenceTextClause(String.raw`C:\builds\out`, 'any')).toBe(
      'siteSearch ~ "C  builds out"'
    )
    expect(confluenceTextClause(String.raw` :\ `, 'all')).toBeUndefined()
  })

  it('falls back to the all-terms clause when fewer than two terms are distinctive', () => {
    expect(jiraTextClause('how does it work', 'any')).toBe('text ~ "how does it work"')
  })

  describe('holdsHalfTheTerms', () => {
    it('needs at least half the distinct terms, rounding up', () => {
      const holds = holdsHalfTheTerms('glean token creator role request')
      expect(holds('Role request form')).toBe(false)
      expect(holds('Token creator role')).toBe(true)
    })

    it('counts a word and its plural as one term in either direction', () => {
      expect(holdsHalfTheTerms('glean token creator role request')('Glean tokens, creators')).toBe(
        true
      )
      expect(
        holdsHalfTheTerms('database release checklist owner')('Databases and weekly releases')
      ).toBe(true)
      expect(holdsHalfTheTerms('databases releases checklist owner')('Database release')).toBe(true)
    })

    it('folds -ies plurals of both -y and -ie words, as the Porter stemmer does', () => {
      expect(holdsHalfTheTerms('movies rotation schedule owner')('Movie rotation')).toBe(true)
      expect(holdsHalfTheTerms('policies review schedule owner')('Policy review')).toBe(true)
    })

    it('matches a term with punctuation inside it as written', () => {
      expect(holdsHalfTheTerms('ci/cd pipeline failure owner')('CI/CD pipeline')).toBe(true)
    })

    it('accepts one matching term for a two-term query', () => {
      expect(holdsHalfTheTerms('contractor offboarding')('Contractor directory')).toBe(true)
    })
  })

  describe('queryRelevance', () => {
    it('never folds a two-letter term to a single letter', () => {
      const relevance = queryRelevance('OS performance')
      expect(relevance('OS performance reference guide', '')).toEqual([2, 2, 0.5])
      expect(relevance('O(n) performance', '')).toEqual([1, 1, 1 / 3])
    })

    it('ranks a two-letter acronym in capitals but not the same word in lowercase', () => {
      expect(queryRelevance('IT onboarding')('IT onboarding', '')).toEqual([2, 2, 1])
      expect(queryRelevance('reset it')('Reset it', '')).toEqual([1, 1, 0.5])
    })
  })

  describe('withoutStopwords', () => {
    it('keeps qualifiers, exclusions and acronyms while dropping common words and punctuation', () => {
      expect(withoutStopwords('how is IT handling the path:src/ cache for r1. -legacy?')).toBe(
        'IT handling path:src/ cache r1 -legacy'
      )
    })

    it('keeps negations, which reverse what a query asks for', () => {
      expect(withoutStopwords('why is login not working')).toBe('login not working')
    })

    it('treats a time or version with a colon as a search term, not a qualifier', () => {
      expect(withoutStopwords('how to 10:30')).toBe('10:30')
    })

    it('keeps a qualifier value whole, and treats a URL as a search term', () => {
      expect(withoutStopwords('the label:urgent! cache')).toBe('label:urgent! cache')
      expect(withoutStopwords('how to https://example.com/docs.')).toBe('https://example.com/docs')
    })

    it('keeps a query using search syntax as written', () => {
      for (const query of ['"how to" in the docs', 'on | off', '(the cache)', 'cache NOT the old'])
        expect(withoutStopwords(query)).toBe(query)
    })

    it('keeps a query left with no positive search term as written', () => {
      for (const query of ['how to', 'repo:org/repo is:issue how to', 'how -legacy'])
        expect(withoutStopwords(query)).toBe(query)
    })
  })
})
