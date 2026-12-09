import { describe, expect, it } from 'vitest'
import { ALLOW_ALL_ROBOTS } from '@/connectors/website/robots'
import { pathPatterns, resolveSite } from '@/connectors/website/site'
import { scopedPage } from '@/connectors/website/sitemap'

describe('website page scope', () => {
  it('applies path rules to one canonical spelling of the path, however either is escaped', () => {
    const scope = (exclude: string) => ({
      site: resolveSite('https://example.com'),
      robots: ALLOW_ALL_ROBOTS,
      include: [],
      exclude: pathPatterns(exclude),
    })
    expect(scopedPage('https://example.com/private/x', scope('/%70rivate'))).toBeNull()
    expect(scopedPage('https://example.com/%70rivate/x', scope('/private'))).toBeNull()
    expect(scopedPage('https://example.com/%70ublic/x', scope('/private'))).toMatchObject({
      path: '/public/x',
    })
  })
})
