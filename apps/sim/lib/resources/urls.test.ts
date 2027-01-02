import { describe, expect, it } from 'vitest'
import {
  matchWorkspaceResourcePath,
  type WorkspaceResourceLocation,
  workspaceResourcePath,
} from '@/lib/resources'

describe('workspace resource route table', () => {
  const locations: WorkspaceResourceLocation[] = [
    { workspaceId: 'ws', type: 'workflow', id: 'wf-1' },
    { workspaceId: 'ws', type: 'table', id: 't-1', query: 'sort=name&dir=asc' },
    { workspaceId: 'ws', type: 'knowledgebase', id: 'kb-1' },
    {
      workspaceId: 'ws',
      type: 'knowledgebase',
      id: 'kb-1',
      subpath: ['doc-1'],
      query: 'chunk=c-1',
    },
    { workspaceId: 'ws', type: 'file', id: 'f-1' },
    { workspaceId: 'ws', type: 'filefolder', id: 'folder-1' },
    { workspaceId: 'ws', type: 'log', id: 'run-1', query: 'tab=trace' },
    { workspaceId: 'ws', type: 'test', id: 'smoke test' },
    { workspaceId: 'ws', type: 'integration', id: 'gmail_v2' },
    { workspaceId: 'ws', type: 'task', id: 'chat-1' },
    { workspaceId: 'ws', type: 'skill', id: 'skill-1' },
    { workspaceId: 'workspace one', type: 'table', id: 'table/two' },
  ]

  it.each(locations)('parses back the location it built: $type $id', (location) => {
    expect(matchWorkspaceResourcePath(workspaceResourcePath(location))).toEqual(location)
  })

  it('encodes every segment, so an id cannot add a route segment', () => {
    expect(workspaceResourcePath({ workspaceId: 'workspace one', type: 'table', id: 'a/b' })).toBe(
      '/workspace/workspace%20one/tables/a%2Fb'
    )
  })

  it('keeps the route key out of the location query', () => {
    expect(matchWorkspaceResourcePath('/workspace/ws/files?folderId=f&view=grid')).toEqual({
      workspaceId: 'ws',
      type: 'filefolder',
      id: 'f',
      query: 'view=grid',
    })
  })

  it("reads a file's page as the file even with a stray folderId", () => {
    expect(matchWorkspaceResourcePath('/workspace/ws/files/f-1?folderId=x')).toMatchObject({
      type: 'file',
      id: 'f-1',
    })
  })

  it('reads an absolute URL by its path', () => {
    expect(matchWorkspaceResourcePath('https://sim.ai/workspace/ws/w/wf-1')).toEqual({
      workspaceId: 'ws',
      type: 'workflow',
      id: 'wf-1',
    })
  })

  it.each([
    '/workspace/ws/tables',
    '/workspace/ws/knowledge/review',
    '/workspace/ws/skills/new',
    '/workspace/ws/logs?workflowIds=wf-1',
    '/workspace/ws/files',
    '/workspace/ws/dashboards',
    '/workspace/ws/settings/general',
    '/workspace',
    '/o/org/home',
    'tables/t-1',
    'mailto:someone@example.com',
    '/workspace/ws/w/%E0%A4%A',
  ])('names no resource: %s', (href) => {
    expect(matchWorkspaceResourcePath(href)).toBeNull()
  })

  it('builds the dashboard page, which names no id', () => {
    expect(workspaceResourcePath({ workspaceId: 'ws', type: 'dashboard', id: 'd-1' })).toBe(
      '/workspace/ws/dashboards'
    )
  })
})
