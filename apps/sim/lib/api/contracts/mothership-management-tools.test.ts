import Ajv from 'ajv'
import { describe, expect, it } from 'vitest'
import {
  managementToolContracts,
  managementToolDefinitions,
} from '@/lib/api/contracts/mothership-management-tools'

const vendorSearchSetup = {
  linkHosts: ['example.com'],
  recordTypes: [
    {
      name: 'Vendors',
      searches: [{ tool: 'list_vendors', arguments: { name: '{query}' } }],
      results: { hits: 'hits', title: 'name', url: 'link' },
      read: { tool: 'get_vendor', arguments: { id: '{record.id}' }, title: 'name', url: 'link' },
    },
  ],
}

const workspaceId = '6bbd0147-86ae-4e0b-aa32-26c64e61f58d'
const examples = {
  workspaces: [
    { action: 'create', name: 'Research' },
    { action: 'create', name: 'Research', skipDefaultWorkflow: true },
  ],
  settings: [
    { action: 'list', scope: 'organization' },
    { action: 'get', scope: 'workspace', workspaceId, section: 'members' },
    { action: 'open', scope: 'account', section: 'profile' },
    { action: 'describe', scope: 'organization', section: 'members', operation: 'list_page' },
    {
      action: 'execute',
      scope: 'organization',
      section: 'members',
      operation: 'list_page',
      input: { limit: 10 },
    },
    { action: 'update', scope: 'account', section: 'profile', changes: { timezone: 'UTC' } },
  ],
  search_sources: [
    { action: 'list', connectorType: 'google_drive' },
    { action: 'get', connectorId: 'source-1' },
    { action: 'providers' },
    { action: 'setup', connectorType: 'google_drive', accessMode: 'admin' },
    { action: 'approve', connectorType: 'google_drive', approved: true },
    { action: 'custom_list' },
    { action: 'custom_setup', sourceId: 'source-1' },
    { action: 'custom_tools', sourceId: 'source-1', names: ['list_vendors'] },
    { action: 'custom_call', sourceId: 'source-1', tool: 'list_vendors', arguments: {} },
    { action: 'custom_try', sourceId: 'source-1', queries: ['acme'] },
    {
      action: 'custom_save',
      sourceId: 'source-1',
      setup: vendorSearchSetup,
      queries: ['acme'],
      expectedRevision: 0,
    },
  ],
  dashboards: [
    { action: 'get' },
    { action: 'set', content: 'title: Support\nblocks: []' },
    { action: 'set', content: 'title: Support', expectedRevision: 'r1' },
  ],
  tests: [
    { action: 'create', name: 'triage', title: 'Triage posts the firing alarm' },
    { action: 'update', name: 'triage', description: null },
    { action: 'list', version: 'draft' },
    { action: 'get', name: 'triage', version: 'deployed' },
    { action: 'run', version: 'draft' },
    { action: 'run', version: 'draft', names: ['triage'], only: ['Triage > posts a summary'] },
    { action: 'delete', name: 'triage' },
  ],
  changelog: [
    { action: 'list' },
    { action: 'get', releaseId: 'release-1' },
    {
      action: 'publish',
      title: 'Billing goes straight to billing',
      body: '## Summary\n\nThe router sends billing questions to the billing agent first.',
      bump: 'minor',
      bumpReason: 'New routing behavior',
      changes: [
        { text: 'Billing questions reach the billing agent first', workflowId: 'wf-1' },
        { text: 'Escalations explain themselves', chatId: workspaceId },
      ],
    },
    { action: 'update', releaseId: 'release-1', expectedRevision: '2', version: '1.5.0' },
  ],
}

describe('management tool provider contract', () => {
  for (const definition of managementToolDefinitions) {
    it(`${definition.id} exposes an object root accepted by both providers`, () => {
      expect(definition.parameters.type).toBe('object')
      for (const keyword of ['oneOf', 'anyOf', 'allOf']) {
        expect(definition.parameters).not.toHaveProperty(keyword)
      }
      const validate = new Ajv({ strict: false, validateFormats: false }).compile(
        definition.parameters
      )
      const canonical = managementToolContracts.find(
        (item) => item.id === definition.id
      )!.inputSchema
      for (const input of examples[definition.id]) {
        expect(canonical.safeParse(input).success).toBe(true)
        expect(validate(input), JSON.stringify(validate.errors)).toBe(true)
        expect(validate({ ...input, unexpected: true })).toBe(false)
      }
      expect(validate({ action: 'arbitrary_operation' })).toBe(false)
    })
  }

  it('publishes exact action variants for CLI required fields and allowed flags', () => {
    for (const definition of managementToolDefinitions) {
      for (const input of examples[definition.id]) {
        const validate = new Ajv({ strict: false, validateFormats: false }).compile(
          definition.actionSchemas[input.action]
        )
        expect(validate(input), JSON.stringify(validate.errors)).toBe(true)
        expect(validate({ ...input, unexpected: true })).toBe(false)
      }
    }
  })
})
