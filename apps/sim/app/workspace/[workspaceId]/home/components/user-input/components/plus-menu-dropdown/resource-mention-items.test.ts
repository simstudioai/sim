import { describe, expect, it } from 'vitest'
import {
  resourceMentionMatches,
  withFolderMentions,
} from '@/app/workspace/[workspaceId]/home/components/user-input/components/plus-menu-dropdown/resource-mention-items'

describe('resourceMentionMatches', () => {
  it("keeps a file the server ranked for the query, though its name doesn't contain it", () => {
    const file = { id: 'wf_a', name: 'Quarterly-Report.md', matchedQuery: 'QRep' }
    expect(resourceMentionMatches(file, 'qrep')).toBe(true)
  })

  it('still filters by substring what no search matched for this query', () => {
    expect(
      resourceMentionMatches({ id: 'wf_a', name: 'notes.md', matchedQuery: 'old' }, 'qrep')
    ).toBe(false)
    expect(resourceMentionMatches({ id: 't1', name: 'Quarterly table' }, 'quarter')).toBe(true)
  })
})

describe('withFolderMentions', () => {
  it('lists a matched table folder when no workflow folder matched', () => {
    const groups = withFolderMentions([{ type: 'table', items: [{ id: 't1', name: 'Q1' }] }], {
      table: [{ id: 'tf1', name: 'Quarterly' }],
      knowledgebase: [],
    })
    expect(groups.find((group) => group.type === 'folder')?.items).toEqual([
      { id: 'tf1', name: 'Quarterly', mentionFamily: 'Table folders' },
    ])
  })
})
