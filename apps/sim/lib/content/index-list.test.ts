import { describe, expect, it } from 'vitest'
import { POSTS_PER_PAGE, paginateContentPosts } from '@/lib/content/index-list'
import type { ContentMeta } from '@/lib/content/schema'

const AUTHOR = { id: 'waleed', name: 'Waleed Latif' }

function post(slug: string, date: string): ContentMeta {
  return {
    slug,
    title: slug,
    description: slug,
    date,
    author: AUTHOR,
    authors: [AUTHOR],
    tags: [],
    ogImage: '/library/og.png',
    canonical: `https://www.sim.ai/library/${slug}`,
    draft: false,
    featured: false,
    technical: false,
  }
}

function pageSlugs(posts: ContentMeta[], page: number) {
  return paginateContentPosts(posts, { page }).remaining.map((p) => p.slug)
}

describe('paginateContentPosts', () => {
  it('puts posts that share a date on the same page whatever order they were read in', () => {
    const posts = Array.from({ length: POSTS_PER_PAGE * 2 }, (_, i) =>
      post(`post-${String(i).padStart(2, '0')}`, '2026-10-19T00:00:00.000Z')
    )
    const reversed = [...posts].reverse()

    expect(pageSlugs(reversed, 1)).toEqual(pageSlugs(posts, 1))
    expect(pageSlugs(reversed, 2)).toEqual(pageSlugs(posts, 2))
  })
})
