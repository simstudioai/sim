import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  servicenowChangeRequestCreatedTrigger,
  servicenowChangeRequestUpdatedTrigger,
  servicenowIncidentCreatedTrigger,
  servicenowIncidentUpdatedTrigger,
  servicenowWebhookTrigger,
} from '@/triggers/servicenow'
import { isServiceNowEventMatch } from '@/triggers/servicenow/utils'
import type { TriggerConfig } from '@/triggers/types'

/** The Business Rule script a customer copies out of a trigger's setup instructions. */
function copiedScript(trigger: TriggerConfig): string {
  const html = String(
    trigger.subBlocks.find((block) => block.id === 'triggerInstructions')?.defaultValue
  )
  const script = /white-space: pre-wrap;">([\s\S]*?)<\/code>/.exec(html)?.[1] ?? ''
  return script.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

/** Runs the script as ServiceNow would after `operation`, returning what it sent. */
function runScript(
  trigger: TriggerConfig,
  table: string,
  operation: string,
  edit = (script: string) => script
) {
  let body = ''
  let sent: 'async' | 'blocking' | undefined
  class RESTMessageV2 {
    setEndpoint() {}
    setHttpMethod() {}
    setRequestHeader() {}
    setRequestBody(value: string) {
      body = value
    }
    execute() {
      sent = 'blocking'
    }
    executeAsync() {
      sent = 'async'
    }
  }
  const columns = ['sys_id', 'number', 'short_description', 'state', 'priority']
  const current = {
    ...Object.fromEntries(columns.map((name) => [name, `value of ${name}`])),
    isValidField: (name: string) => columns.includes(name),
    getValue: (name: string) => `value of ${name}`,
    getDisplayValue: (name: string) => `label of ${name}`,
    getElements: () => columns.map((name) => ({ getName: () => name })),
    getTableName: () => table,
    operation: () => operation,
  }
  runInNewContext(edit(copiedScript(trigger)), {
    current,
    previous: null,
    sn_ws: { RESTMessageV2 },
    gs: { error: () => {} },
  })
  return { body: JSON.parse(body) as Record<string, unknown>, sent }
}

describe('the Business Rule script in the setup instructions', () => {
  it.each([
    servicenowIncidentCreatedTrigger,
    servicenowIncidentUpdatedTrigger,
    servicenowChangeRequestCreatedTrigger,
    servicenowChangeRequestUpdatedTrigger,
    servicenowWebhookTrigger,
  ])('sends every named output $id declares', (trigger) => {
    const { body } = runScript(trigger, 'incident', 'insert')

    const named = Object.keys(trigger.outputs).filter((output) => output !== 'record')
    expect(Object.keys(body)).toEqual(expect.arrayContaining(named))
  })

  it('sends the full record only when the customer turns it on', () => {
    const trigger = servicenowIncidentCreatedTrigger
    const optIn = (script: string) =>
      script.replace('sendFullRecord = false', 'sendFullRecord = true')

    expect(runScript(trigger, 'incident', 'insert').body).not.toHaveProperty('record')
    expect(runScript(trigger, 'incident', 'insert', optIn).body.record).toMatchObject({
      short_description: 'value of short_description',
    })
  })

  it('identifies its table and event so a trigger runs only for its own', () => {
    const trigger = servicenowIncidentCreatedTrigger
    const matches = (table: string, operation: string) =>
      isServiceNowEventMatch(trigger.id, runScript(trigger, table, operation).body)

    expect(matches('incident', 'insert')).toBe(true)
    expect(matches('incident', 'update')).toBe(false)
    expect(matches('change_request', 'insert')).toBe(false)
  })

  it("does not hold up the user's save", () => {
    expect(runScript(servicenowIncidentCreatedTrigger, 'incident', 'insert').sent).toBe('async')
  })
})
