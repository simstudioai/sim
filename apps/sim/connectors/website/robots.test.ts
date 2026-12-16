import { describe, expect, it } from 'vitest'
import { parseRobots } from '@/connectors/website/robots'

describe('robots.txt rules for the website connector', () => {
  it('lets the longest matching rule decide, with Allow winning a tie', () => {
    const robots = parseRobots(
      [
        'User-agent: *',
        'Disallow: /private',
        'Allow: /private/handbook',
        'Disallow: /tie',
        'Allow: /tie',
      ].join('\n')
    )
    expect(robots.allows('/private/salaries')).toBe(false)
    expect(robots.allows('/private/handbook/leave')).toBe(true)
    expect(robots.allows('/tie')).toBe(true)
    expect(parseRobots('User-agent: *\nAllow: /foo\nDisallow: /foo$').allows('/foo')).toBe(true)
    expect(robots.allows('/public')).toBe(true)
  })

  it('applies only the group naming this crawler when one exists', () => {
    const robots = parseRobots(
      [
        'User-agent: *',
        'Disallow: /',
        '',
        'User-agent: OtherBot',
        'User-agent: SimBot',
        'Disallow: /drafts',
      ].join('\n')
    )
    expect(robots.allows('/benefits')).toBe(true)
    expect(robots.allows('/drafts/plan')).toBe(false)
  })

  it('matches wildcards and end anchors against the path and query', () => {
    const robots = parseRobots(
      ['User-agent: *', 'Disallow: /*?print=', 'Disallow: /*.pdf$'].join('\n')
    )
    expect(robots.allows('/plans?print=1')).toBe(false)
    expect(robots.allows('/guide.pdf')).toBe(false)
    expect(robots.allows('/guide.pdf.html')).toBe(true)
  })

  it('treats an empty Disallow as allowing everything and collects declared sitemaps', () => {
    const robots = parseRobots(
      ['Sitemap: https://example.com/a.xml', 'User-agent: *', 'Disallow:', '# Disallow: /x'].join(
        '\n'
      )
    )
    expect(robots.allows('/x')).toBe(true)
    expect(robots.sitemaps).toEqual(['https://example.com/a.xml'])
  })

  it('matches rules and paths in one canonical encoding, so an escape cannot slip past a rule', () => {
    const robots = parseRobots(
      ['User-agent: *', 'Disallow: /private', 'Disallow: /café'].join('\n')
    )
    expect(robots.allows('/%70rivate/salaries')).toBe(false)
    expect(robots.allows('/caf%C3%A9/menu')).toBe(false)
    expect(robots.allows('/a%2Fprivate')).toBe(true)
  })

  it('matches a pathological wildcard rule against a long path in linear time', () => {
    const robots = parseRobots(`User-agent: *\nDisallow: /${'*a'.repeat(40)}b\n`)
    const started = performance.now()
    expect(robots.allows(`/${'a'.repeat(20_000)}`)).toBe(true)
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it('reads records separated by carriage returns alone', () => {
    expect(parseRobots('User-agent: *\rDisallow: /\r').allows('/anything')).toBe(false)
  })

  it('refuses a policy with more rules than it evaluates rather than dropping some', () => {
    const rules = Array.from({ length: 1001 }, (_, index) => `Disallow: /p${index}`)
    expect(() => parseRobots(['User-agent: *', ...rules].join('\n'))).toThrow('more than')
  })

  it('takes the Crawl-delay of the applied group, capped so a site cannot stall a sync', () => {
    expect(parseRobots('User-agent: *\nCrawl-delay: 1.5\nDisallow: /x').crawlDelayMs).toBe(1500)
    expect(parseRobots('User-agent: *\nCrawl-delay: 3600').crawlDelayMs).toBe(10_000)
    expect(
      parseRobots('User-agent: *\nCrawl-delay: 5\n\nUser-agent: SimBot\nDisallow: /x').crawlDelayMs
    ).toBe(0)
    expect(parseRobots('User-agent: *\nCrawl-delay: soon').crawlDelayMs).toBe(0)
  })
})
