import { sanitizeForJsonb } from '@sim/utils/string'
import {
  day,
  fileStem,
  nameWith,
  type RenderedFile,
  rendered,
} from '@/lib/glean/import/files/render'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import type {
  GleanAgentDefinition,
  GleanAgentEvent,
  GleanAgentInputField,
  GleanAgentItem,
  GleanAgentTrigger,
  GleanAgentVersion,
} from '@/lib/glean/types'

/** What a file says in place of instructions Glean did not give. Glean's own export has them. */
const EXPORT_INSTRUCTIONS = [
  "Glean didn't give Sim this agent's instructions.",
  'To get them, open the agent in Glean, choose Edit or View agent spec, then the three-dot menu, then Export.',
  'Add the exported file to this folder, then ask Sim chat to rebuild the agent from both files.',
  "Do this before your company's Glean access ends.",
  "If you can't export it, ask the person who made it.",
].join(' ')

const ONLY_IN_DRAFT =
  "Glean didn't give Sim the published version's instructions. Those of its newer draft are below."

const TRIGGERS: Record<string, string> = {
  CHAT_MESSAGE: 'Someone sends it a chat message',
  INPUT_FORM: 'Someone fills in its form',
  CONTENT_TRIGGER: 'Something happens to a document',
}

/** A value on one line, so that nothing in it can start a section of the file. */
const line = (value: string) => value.replace(/\s+/g, ' ').trim()

/** Text exactly as it was, whatever Markdown is in it. */
function verbatim(text: string): string {
  const runs = text.match(/`{3,}/g) ?? []
  const fence = '`'.repeat(Math.max(3, ...runs.map((run) => run.length + 1)))
  return `${fence}text\n${text.replace(/\n$/, '')}\n${fence}`
}

type Part = string | false | null | undefined

/** Blocks with an empty line between them, without those that say nothing. */
const blocks = (...parts: Part[]) => parts.filter(Boolean).join('\n\n')

const bullets = (...items: Part[]) =>
  items
    .filter(Boolean)
    .map((item) => `- ${item}`)
    .join('\n')

/** A heading with what is under it, or nothing at all. */
const section = (level: number, title: string, ...parts: Part[]) => {
  const body = blocks(...parts)
  return body && `${'#'.repeat(Math.min(level, 6))} ${line(title)}\n\n${body}`
}

const fact = (label: string, value: string | undefined) => value && `${label}: ${line(value)}`

function inputField(field: GleanAgentInputField): string {
  const { name, type, description, defaultValue, optional, options } = field
  const facts = [
    type?.toLowerCase(),
    optional && 'optional',
    options.length > 0 && `one of: ${options.map(line).join(', ')}`,
    defaultValue && `starts as: ${line(defaultValue)}`,
  ].filter(Boolean)
  const about = description ? `. ${line(description)}` : ''
  return `**${line(name)}**${facts.length > 0 ? ` (${facts.join('; ')})` : ''}${about}`
}

function event({
  datasource,
  event: name,
  documentType,
  offsetSeconds,
  filters,
}: GleanAgentEvent): string {
  const conditions = filters.map(({ field, operator, values }) =>
    [field, operator?.toLowerCase().replaceAll('_', ' '), values.join(', ')]
      .filter(Boolean)
      .join(' ')
  )
  return line(
    [
      [datasource, name].filter(Boolean).join(': '),
      documentType && `for ${documentType}`,
      offsetSeconds !== undefined && `${offsetSeconds} seconds before`,
      conditions.length > 0 && `when ${conditions.join(' and ')}`,
    ]
      .filter(Boolean)
      .join(', ')
  )
}

function howItStarts(
  level: number,
  trigger: GleanAgentTrigger | undefined,
  /** Glean's shorter account of the fields, for an agent that came without its own. */
  otherwise: GleanAgentInputField[] = []
): Part {
  const { type, schedule, inputFields = [], starters = [], events = [] } = trigger ?? {}
  const fields = inputFields.length > 0 ? inputFields : otherwise
  return section(
    level,
    'How it starts',
    bullets(
      type && (TRIGGERS[type] ?? line(type)),
      schedule &&
        fact(
          'Schedule',
          [
            schedule.frequency && `\`${schedule.frequency}\` (cron)`,
            schedule.timezone,
            schedule.startAt && `from ${schedule.startAt}`,
          ]
            .filter(Boolean)
            .join(', ')
        )
    ),
    section(level + 1, 'What it asks for', bullets(...fields.map(inputField))),
    section(
      level + 1,
      'Conversation starters',
      ...starters.map(({ title, template }) => blocks(`**${line(title)}**`, verbatim(template)))
    ),
    section(level + 1, 'Events', bullets(...events.map(event)))
  )
}

function modelAndSearch(level: number, definition: GleanAgentDefinition): Part {
  const { model, search, instructions } = definition
  const { datasources = [], urls = [], knowledgeProfileId } = search ?? {}
  const everything = search && datasources.length === 0 && urls.length === 0 && !knowledgeProfileId
  return section(
    level,
    'Model and search',
    bullets(
      fact('Model', model?.id),
      fact('Effort', model?.mode?.toLowerCase()),
      model?.followsUpgrades !== undefined &&
        `Moves to newer models: ${model.followsUpgrades ? 'yes' : 'no'}`,
      /** A summary says nothing of search, so nothing can be said here. */
      !search && instructions && 'Glean search: off',
      everything && 'Glean search: on, with no limits given',
      datasources.length > 0 && `Searches only: ${datasources.map(line).join(', ')}`,
      ...urls.map((url) => `Searches: ${line(url)}`),
      fact('Searches with the access of knowledge profile', knowledgeProfileId)
    )
  )
}

function toolsAndSkills(level: number, definition: GleanAgentDefinition, toolNames?: string[]) {
  const { toolsets, skills, dependencies } = definition
  return blocks(
    section(
      level,
      'Tools',
      bullets(
        ...toolsets.map(
          ({ provider, tools, skipsConfirmation }) =>
            `${provider === 'native' ? 'Built into Glean' : line(provider)}${tools.length > 0 ? `: ${tools.map(line).join(', ')}` : ''}${skipsConfirmation ? ' (runs without asking)' : ''}`
        )
      ),
      toolNames &&
        toolNames.length > 0 &&
        blocks('Tools Glean lists for it:', bullets(...toolNames.map(line)))
    ),
    section(
      level,
      'Skills',
      ...skills.map(({ name, content, files }) =>
        section(
          level + 1,
          name,
          content ? verbatim(content) : "Glean didn't give Sim what this skill says.",
          ...files.map((file) => blocks(`\`${line(file.path)}\``, verbatim(file.content)))
        )
      )
    ),
    section(
      level,
      'Published skills and agents it uses',
      bullets(...dependencies.map(({ type, id }) => `${line(type.toLowerCase())}: \`${line(id)}\``))
    )
  )
}

const instructionsOf = (level: number, { instructions }: GleanAgentDefinition, otherwise: string) =>
  section(level, 'Instructions', instructions ? verbatim(instructions) : otherwise)

function versionSections(
  level: number,
  version: GleanAgentVersion,
  withoutInstructions: string,
  schemas?: GleanAgentItem['schemas']
): string {
  const { subagents, trigger, slack, usesOwnIdentity } = version
  return blocks(
    instructionsOf(level, version, withoutInstructions),
    howItStarts(level, trigger, schemas?.inputs),
    modelAndSearch(level, version),
    toolsAndSkills(level, version, schemas?.toolNames),
    section(
      level,
      'Subagents',
      ...subagents.map((subagent) =>
        section(
          level + 1,
          subagent.name ?? 'Untitled subagent',
          bullets(fact('Description', subagent.description)),
          instructionsOf(
            level + 2,
            subagent,
            "Glean didn't give Sim this subagent's instructions."
          ),
          modelAndSearch(level + 2, subagent),
          toolsAndSkills(level + 2, subagent)
        )
      )
    ),
    section(
      level,
      'Slack',
      slack &&
        bullets(
          ...slack.channels.map(
            ({ id, joinsUnasked }) =>
              `Channel \`${line(id)}\`${joinsUnasked ? ', answers without being mentioned' : ''}`
          ),
          slack.repliesElsewhere !== undefined &&
            `Answers mentions in other channels: ${slack.repliesElsewhere ? 'yes' : 'no'}`
        ),
      slack?.engagementInstructions &&
        blocks('It decides what to answer by this:', verbatim(slack.engagementInstructions))
    ),
    usesOwnIdentity &&
      section(level, 'Access', 'It works with access of its own, not that of the person using it.')
  )
}

/** Turns a Glean agent into the file to rebuild it from, for a person or for Sim chat. */
export function renderAgent(item: GleanAgentItem): {
  file: RenderedFile
  notes: GleanImportNote[]
} {
  const { title, current, draft, schemas, leftOut, neverPublished, draftRefused } = item
  const { description } = current
  const text = blocks(
    `# ${line(title)}`,
    bullets(
      fact('Description', description),
      item.sourceUrl && `[Open it in Glean](${item.sourceUrl})`,
      fact('Created by', item.owner?.name),
      item.createdAt && `Created: ${day(item.createdAt)}`,
      neverPublished && 'Never published: this is its draft'
    ),
    versionSections(2, current, draft?.instructions ? ONLY_IN_DRAFT : EXPORT_INSTRUCTIONS, schemas),
    draft &&
      section(
        2,
        'Unpublished draft',
        'Glean has a newer draft of this agent that was never published.',
        bullets(
          draft.name !== current.name && fact('Name', draft.name),
          draft.description !== current.description && fact('Description', draft.description)
        ),
        versionSections(3, draft, "Glean didn't give Sim the draft's instructions.")
      ),
    section(
      2,
      'Not brought over',
      leftOut.length > 0 &&
        blocks(
          'Glean also has these settings. What they hold stayed there, since it can be private.',
          bullets(...leftOut.map((name) => `\`${name}\``))
        ),
      !schemas && "Glean didn't return the agent's inputs and list of tools.",
      draftRefused && "Glean didn't say whether the agent has a newer draft."
    )
  )
  return {
    file: rendered(
      nameWith(fileStem(title), '.md'),
      'text/markdown',
      `${sanitizeForJsonb(text)}\n`
    ),
    notes: current.instructions || draft?.instructions ? [] : ['instructions_missing'],
  }
}
