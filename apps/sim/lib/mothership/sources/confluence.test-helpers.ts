import type { FakeProviders, FakeRequest } from '@/lib/mothership/sources/fixtures.test-helpers'

export interface FakePage {
  id: string
  title: string
  space: string
  version: number
  /** The tokens of those who can open it; Confluence restricts pages one by one. */
  readers: string[]
  text: string
  status?: string
}

/** A Confluence site that shows each person the pages they can open, at Atlassian's own addresses. */
export class FakeConfluence {
  /** As Confluence lists them, a description in each format it was asked for. */
  spaces: Array<{ id: string; key: string; name: string; description?: unknown }> = [
    { id: '5', key: 'HR', name: 'HR' },
  ]
  pages: FakePage[] = []
  /** Answers a call with this instead, or runs first when it answers nothing. */
  refuse?: (request: FakeRequest) => Response | undefined | Promise<Response | undefined>
  /** Whose connection read a page, once for each read. */
  readsBy: string[] = []
  /** The sites a connection reaches, where not only the one site every other does. */
  sitesOf: Record<string, { id: string; url: string }[]> = {}

  constructor(providers: FakeProviders) {
    providers.on(
      'api.atlassian.com',
      async (request) => (await this.refuse?.(request)) ?? this.answer(request)
    )
  }

  add(page: Pick<FakePage, 'id' | 'readers'> & Partial<FakePage>): FakePage {
    const added = {
      title: page.id,
      space: '5',
      version: 1,
      text: `Text of ${page.id}`,
      ...page,
    }
    this.pages.push(added)
    return added
  }

  /** Changes a page's text, which gives it a new version. */
  change(page: FakePage, text: string): void {
    Object.assign(page, { text, version: page.version + 1 })
  }

  private answer({ url, token }: FakeRequest): unknown {
    if (url.pathname.endsWith('accessible-resources'))
      return (
        this.sitesOf[token] ?? [
          {
            id: '11111111-1111-4111-8111-111111111111',
            url: 'https://acme.atlassian.net',
          },
        ]
      ).map((site) => ({ ...site, scopes: ['read:confluence-content.all'] }))
    /** As Confluence does, a description only in a format the request names. */
    if (url.pathname.endsWith('/spaces'))
      return {
        results: url.searchParams.get('description-format')
          ? this.spaces
          : this.spaces.map(({ description: _, ...space }) => space),
      }
    const opens = this.pages.filter(({ readers }) => readers.includes(token))
    const listed = url.pathname.match(/\/spaces\/([^/]+)\/pages$/)?.[1]
    /** As Confluence does, only pages of the status asked for, where one is. */
    const status = url.searchParams.get('status')
    if (listed)
      return {
        results: opens
          .filter(
            (page) => page.space === listed && (!status || (page.status ?? 'current') === status)
          )
          .map((page) => this.shown(page)),
      }
    const id = url.pathname.match(/\/pages\/([^/]+)$/)?.[1]
    const page = opens.find((candidate) => candidate.id === id)
    if (!page) return Response.json({ message: 'No content found' }, { status: 404 })
    this.readsBy.push(token)
    return this.answerFor(page)
  }

  /** What reading a page answers now, to give back later as an answer read before a change. */
  answerFor(page: FakePage) {
    return {
      ...this.shown(page),
      body: { storage: { value: `<p>${page.text}</p>` } },
    }
  }

  private shown({ id, title, space, version, status = 'current' }: FakePage) {
    const key = this.spaces.find((candidate) => candidate.id === space)?.key ?? space
    return {
      id,
      title,
      status,
      spaceId: space,
      version: { number: version, createdAt: '2026-01-02T03:04:05.000Z' },
      _links: {
        base: 'https://acme.atlassian.net/wiki',
        webui: `/spaces/${key}/pages/${id}`,
      },
    }
  }
}
