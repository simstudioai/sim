import { toStringOrNull } from '@sim/utils/coerce'
import { isPlainRecord, toArray, toRecord } from '@sim/utils/object'
import type {
  GleanAgentDefinition,
  GleanAgentItem,
  GleanAgentTrigger,
  GleanAgentVersion,
} from '@/lib/glean/types'

/** Some of Glean's objects take any name, so one that does not look like a field's is not repeated. */
const FIELD_NAME = /^[\w.-]{1,60}$/
const UNUSUAL_NAME = 'a field with an unusual name'

function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  return isPlainRecord(value) && Object.keys(value).length === 0
}

/**
 * One object of Glean's answer, from which fields are taken by name. Whatever is not taken, or is
 * not what it was taken for, is left out: its name is noted and what it held goes no further. That
 * is what keeps credentials out, at any depth, known to Sim or not.
 */
class Fields {
  private readonly taken = new Set<string>()

  constructor(
    private readonly source: Record<string, unknown>,
    private readonly leftOut: Set<string>,
    private readonly path = ''
  ) {}

  private leave(key: string): void {
    this.leftOut.add(`${this.path}${FIELD_NAME.test(key) ? key : UNUSUAL_NAME}`)
  }

  private take<T>(key: string, as: (value: unknown) => T | undefined): T | undefined {
    this.taken.add(key)
    const value = this.source[key]
    if (isEmpty(value)) return undefined
    const taken = as(value)
    if (taken === undefined) this.leave(key)
    return taken
  }

  text(key: string): string | undefined {
    return this.take(key, (value) => (typeof value === 'string' ? value : undefined))
  }

  flag(key: string): boolean | undefined {
    return this.take(key, (value) => (typeof value === 'boolean' ? value : undefined))
  }

  number(key: string): number | undefined {
    return this.take(key, (value) => (typeof value === 'number' ? value : undefined))
  }

  date(key: string): Date | undefined {
    return this.take(key, (value) => {
      const date = typeof value === 'string' ? new Date(value) : undefined
      return date && !Number.isNaN(date.getTime()) ? date : undefined
    })
  }

  texts(key: string): string[] {
    return this.entries(key, (value) => (typeof value === 'string' ? value : undefined))
  }

  /** With `evenEmpty`, an object with nothing in it is read too, where that means something. */
  one<T>(key: string, read: (fields: Fields) => T, { evenEmpty = false } = {}): T | undefined {
    const found = this.take(key, (value) => this.within(key, value, read))
    return found ?? (evenEmpty ? this.within(key, this.source[key], read) : undefined)
  }

  /** An entry that `read` can make nothing of is left out, and the others are kept. */
  list<T>(key: string, read: (fields: Fields) => T | undefined): T[] {
    return this.entries(key, (value) => this.within(key, value, read))
  }

  /** Fields Sim knows and has no use for. */
  skip(...keys: string[]): void {
    for (const key of keys) this.taken.add(key)
  }

  /** Notes what was not taken. */
  close(): void {
    for (const [key, value] of Object.entries(this.source)) {
      if (!this.taken.has(key) && !isEmpty(value)) this.leave(key)
    }
  }

  private entries<T>(key: string, as: (value: unknown) => T | undefined): T[] {
    const values = this.take(key, (value) => (Array.isArray(value) ? value : undefined)) ?? []
    return values.flatMap((value) => {
      if (isEmpty(value)) return []
      const entry = as(value)
      if (entry === undefined) this.leave(key)
      return entry === undefined ? [] : [entry]
    })
  }

  private within<T>(key: string, value: unknown, read: (fields: Fields) => T): T | undefined {
    if (!isPlainRecord(value)) return undefined
    const fields = new Fields(value, this.leftOut, `${this.path}${key}.`)
    const result = read(fields)
    fields.close()
    return result
  }
}

function readDefinition(fields: Fields): GleanAgentDefinition {
  return {
    name: fields.text('name'),
    description: fields.text('description'),
    instructions: fields.text('instructions'),
    skills: fields.list('skills', (skill) => ({
      name: skill.text('display_name') ?? 'Untitled skill',
      content: skill.text('main_content') ?? '',
      files: skill.list('files', (file) => ({
        path: file.text('path') ?? 'Untitled file',
        content: file.text('content') ?? '',
      })),
    })),
    dependencies: fields.list('dependencies', (dependency) => {
      const type = dependency.text('type')
      const id = dependency.text('id')
      return type && id ? { type, id } : undefined
    }),
    toolsets: fields.list('tools', (toolset) => {
      const provider = toolset.text('tool_provider_id')
      const tools = toolset.list('selected_tools', (tool) => tool.text('display_name'))
      const skipsConfirmation =
        toolset.one('customisation_data', (data) => data.flag('skip_confirmation') ?? false) ??
        false
      return provider ? { provider, tools, skipsConfirmation } : undefined
    }),
    model: fields.one('model', (model) => ({
      id: model.text('model_set_id'),
      mode: model.text('mode'),
      followsUpgrades: model.flag('auto_upgrade'),
    })),
    /** Glean searches everything for an agent whose settings are there and empty. */
    search: fields.one(
      'glean_search_config',
      (search) => ({
        knowledgeProfileId: search.text('knowledge_profile_id'),
        datasources: search.texts('datasource_instances'),
        urls: search.texts('urls'),
      }),
      { evenEmpty: true }
    ),
  }
}

function readTrigger(trigger: Fields): GleanAgentTrigger {
  return {
    type: trigger.text('type'),
    inputFields: trigger.list('input_fields', (field) => {
      const name = field.text('display_name')
      const facts = {
        type: field.text('type'),
        description: field.text('description'),
        defaultValue: field.text('default_value'),
        optional: field.flag('is_optional') ?? false,
        options: field.list('options', (option) => option.text('value')),
      }
      return name ? { name, ...facts } : undefined
    }),
    schedule: trigger.one('schedule', (schedule) => ({
      frequency: schedule.text('frequency'),
      timezone: schedule.text('timezone'),
      startAt: schedule.text('start_at'),
    })),
    starters: trigger.list('prompts', (prompt) => ({
      title: prompt.text('display_name') ?? 'Untitled',
      template: prompt.text('template') ?? '',
    })),
    events:
      trigger.one('content', (content) =>
        content.list('triggers', (event) => ({
          datasource: event.text('datasource'),
          event: event.text('template_id'),
          documentType: event.text('document_type'),
          offsetSeconds: event.number('time_offset_seconds'),
          filters: event.list('filters', (filter) => ({
            field: filter.text('field'),
            operator: filter.text('operator'),
            values: filter.texts('values'),
          })),
        }))
      ) ?? [],
  }
}

function readVersion(agent: Fields): GleanAgentVersion {
  return {
    ...readDefinition(agent),
    subagents: agent.list('subagents', (subagent) => {
      subagent.skip('subagent_id')
      return readDefinition(subagent)
    }),
    trigger: agent.one('trigger', readTrigger),
    slack: agent.one('channels', (channels) =>
      channels.one('slack', (slack) => ({
        channels: slack.list('channel_mappings', (channel) => {
          const id = channel.text('channel_id')
          const joinsUnasked = channel.flag('auto_engage') ?? false
          return id ? { id, joinsUnasked } : undefined
        }),
        engagementInstructions: slack.text('engagement_filter_instructions'),
        repliesElsewhere: slack.flag('allow_mentions_outside_channel_mappings'),
      }))
    ),
    usesOwnIdentity: agent.flag('use_agent_identity'),
  }
}

/** One of Glean's answers about an agent, with only what Sim keeps of it. */
export interface GleanAgentAnswer {
  /** Absent when Glean named none. */
  agentId?: string
  creator: { id?: string; name?: string }
  createdAt?: Date
  updatedAt?: Date
  neverPublished: boolean
  version: GleanAgentVersion
  leftOut: string[]
}

export function readAgentAnswer(source: Record<string, unknown>): GleanAgentAnswer {
  const leftOut = new Set<string>()
  const agent = new Fields(source, leftOut)
  const creator = agent.one('created_by', (person) => ({
    id: person.text('id'),
    name: person.text('name'),
  }))
  const answer = {
    agentId: agent.text('agent_id'),
    creator: creator ?? {},
    createdAt: agent.date('created_at'),
    updatedAt: agent.date('updated_at'),
    neverPublished: agent.flag('is_draft') ?? false,
    version: readVersion(agent),
  }
  agent.skip('capabilities', 'updated_by')
  agent.close()
  return { ...answer, leftOut: [...leftOut] }
}

/**
 * What `/schemas` adds to an agent. Glean calls its inputs a JSON schema, which has them under
 * `properties`; they are also taken by name from the schema itself, for an answer without that.
 */
export function readAgentSchemas(source: Record<string, unknown>): GleanAgentItem['schemas'] {
  const schema = toRecord(source.input_schema)
  const properties = isPlainRecord(schema.properties) ? schema.properties : schema
  const required = new Set(toArray(schema.required))
  const text = (value: unknown) => toStringOrNull(value) || undefined
  return {
    inputs: Object.entries(properties).flatMap(([name, input]) =>
      isPlainRecord(input)
        ? [
            {
              name,
              type: text(input.type),
              description: text(input.description),
              required: required.has(name),
            },
          ]
        : []
    ),
    toolNames: toArray(source.tools).flatMap((tool) => text(toRecord(tool).display_name) ?? []),
  }
}
