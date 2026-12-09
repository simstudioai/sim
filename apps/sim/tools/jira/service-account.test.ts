import { describe, expect, it } from 'vitest'
import { jiraAddWatcherTool } from '@/tools/jira/add_watcher'
import { jiraBulkRetrieveTool } from '@/tools/jira/bulk_read'
import { jiraCreateIssueLinkTool } from '@/tools/jira/create_issue_link'
import { jiraCreateSprintTool } from '@/tools/jira/create_sprint'
import { prepareToolRequest } from '@/tools/request-transport'

/** A service-account token supplies the cloudId and cannot call accessible-resources. */
const connection = { accessToken: 'token', domain: 'acme.atlassian.net', cloudId: 'cloud-1' }

describe('Jira tools with a service-account credential', () => {
  it('sends the watcher account ID as a JSON string', () => {
    const request = prepareToolRequest(jiraAddWatcherTool, {
      ...connection,
      issueKey: 'PROJ-1',
      accountId: '5b10ac8d82e05b22cc7d4ef5',
    })
    expect(request.body).toBe('"5b10ac8d82e05b22cc7d4ef5"')
  })

  it('reads issues in bulk without site discovery', () => {
    expect(prepareToolRequest(jiraBulkRetrieveTool, { ...connection, projectId: 'PROJ' }).url).toBe(
      'https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/project/PROJ'
    )
  })

  it('creates issue links and sprints without site discovery', () => {
    expect(prepareToolRequest(jiraCreateIssueLinkTool, connection).url).toBe(
      'https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/issueLinkType'
    )
    expect(
      jiraCreateSprintTool.operation.input({ ...connection, originBoardId: 5, name: 'Sprint' })
    ).toMatchObject({ cloudId: 'cloud-1' })
  })
})
