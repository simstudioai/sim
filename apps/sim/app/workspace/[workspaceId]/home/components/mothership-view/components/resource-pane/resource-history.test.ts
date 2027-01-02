import { describe, expect, it } from 'vitest'
import {
  createResourceHistory,
  paneDestination,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-pane/resource-history'

const KB = 'kb-tab'

function subpaths(history: ReturnType<typeof createResourceHistory>, tab = KB) {
  return history.entries(tab).map((visited) => visited.subpath.join('/'))
}

describe('resource history', () => {
  it('starts a tab at its resource and pushes a deeper location', () => {
    const history = createResourceHistory()
    history.navigate(KB, { subpath: ['doc-1'], query: 'chunk=c-1' })

    expect(subpaths(history)).toEqual(['', 'doc-1'])
    expect(history.entries(KB)[1].urlStore.getSnapshot()).toBe('?chunk=c-1')
  })

  it('goes back to the resource with the query it had, not a fresh one', () => {
    const history = createResourceHistory()
    history.entries(KB)[0].urlStore.write(new URLSearchParams('search=invoices&page=2'))
    history.navigate(KB, { subpath: ['doc-1'] })
    history.goTo(KB, 0)

    expect(subpaths(history)).toEqual([''])
    expect(history.entries(KB)[0].urlStore.getSnapshot()).toBe('?search=invoices&page=2')
  })

  it('returns to a location already on the stack instead of stacking it twice', () => {
    const history = createResourceHistory()
    history.navigate(KB, { subpath: ['doc-1'] })
    history.navigate(KB, { subpath: [] })

    expect(subpaths(history)).toEqual([''])
  })

  it('replaces the current location for a replace', () => {
    const history = createResourceHistory()
    history.navigate(KB, { subpath: ['doc-1'] })
    history.navigate(KB, { subpath: ['doc-2'] }, { replace: true })

    expect(subpaths(history)).toEqual(['', 'doc-2'])
  })

  it('keeps each tab to its own stack', () => {
    const history = createResourceHistory()
    history.navigate(KB, { subpath: ['doc-1'] })

    expect(subpaths(history, 'other-tab')).toEqual([''])
  })

  it('ignores Back from the resource itself and a crumb past the end', () => {
    const history = createResourceHistory()
    const before = history.entries(KB)
    history.goTo(KB, -1)
    history.goTo(KB, 0)

    expect(history.entries(KB)).toBe(before)
  })

  it('keeps a label on its location and forgets closed tabs', () => {
    const history = createResourceHistory()
    history.navigate(KB, { subpath: ['doc-1'] })
    const [root, doc] = history.entries(KB)
    history.setLabel(KB, doc.key, 'Invoices.pdf')
    history.goTo(KB, 0)

    expect(history.entries(KB)[0]).toBe(root)
    history.retain(new Set())
    expect(history.entries(KB)[0]).not.toBe(root)
  })
})

describe('pane destination', () => {
  const kb = { type: 'knowledgebase' as const, id: 'kb-1' }

  it('keeps a location inside the same resource in its tab', () => {
    expect(paneDestination(kb, 'ws', '/workspace/ws/knowledge/kb-1/doc-1?chunk=c')).toEqual({
      kind: 'within',
      subpath: ['doc-1'],
      query: 'chunk=c',
    })
  })

  it("opens another resource's tab", () => {
    expect(paneDestination(kb, 'ws', '/workspace/ws/w/wf-1')).toEqual({
      kind: 'open',
      location: { workspaceId: 'ws', type: 'workflow', id: 'wf-1' },
    })
  })

  it('treats the same id in another workspace as another resource', () => {
    expect(paneDestination(kb, 'ws', '/workspace/other/knowledge/kb-1')).toMatchObject({
      kind: 'open',
    })
  })

  it('matches a log tab by its run, not its row id', () => {
    const log = { type: 'log' as const, id: 'row-1', executionId: 'run-1' }
    expect(paneDestination(log, 'ws', '/workspace/ws/logs?executionId=run-1&tab=trace')).toEqual({
      kind: 'within',
      query: 'tab=trace',
    })
  })

  it('drops a path below a resource whose panel view shows none', () => {
    const table = { type: 'table' as const, id: 't-1' }
    expect(paneDestination(table, 'ws', '/workspace/ws/tables/t-1/rows/r-1?sort=name')).toEqual({
      kind: 'within',
      query: 'sort=name',
    })
    expect(paneDestination(kb, 'ws', '/workspace/ws/tables/t-1/rows/r-1')).toEqual({
      kind: 'open',
      location: { workspaceId: 'ws', type: 'table', id: 't-1' },
    })
  })

  it.each([
    '/workspace/ws/knowledge',
    '/workspace/ws/skills/s-1',
    '/workspace/ws/integrations/gmail',
    'https://example.com',
  ])('leaves the chat for a destination with no panel view: %s', (href) => {
    expect(paneDestination(kb, 'ws', href)).toEqual({ kind: 'leave' })
  })
})
