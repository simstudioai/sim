import { z } from 'zod'

/** Searches one source runs for a query, across all its record types. */
const MAX_CUSTOM_SEARCHES = 4

const nameSchema = z.string().trim().min(1).max(60)
const toolSchema = z.string().min(1).max(128).describe('A tool of this source added as read.')
const fieldSchema = z.string().min(1).max(500)

const argumentsSchema = z
  .record(z.string().min(1).max(200), z.json().describe('One argument.'))
  .describe(
    'The arguments to call the tool with, exactly as the tool takes them, with placeholders where a value changes. Placeholders: {query}, {limit}, {cursor}, {startDate}, {endDate}, {modifiedAfter}, {modifiedBefore}; in read, {record.<path>} takes a value from the search result being opened. A string that is only a placeholder keeps the value’s type; an argument whose placeholder has no value is left out, and so is an object or list left with nothing in it. Formats go after a colon: {startDate:date} is YYYY-MM-DD, {startDate:epoch} is seconds, {limit:max25} caps a number, {record.html_url:segment1} is the first part of a link’s path. {query} is escaped inside quotes, as in text ~ "{query}"; use {query:doubled} where the quote is escaped by doubling it. Always quote {query} in a query language that also carries a fixed condition, or typed words can change that condition. Write any other value, such as an organization slug, literally.'
  )

const resultsSchema = z
  .strictObject({
    hits: z
      .string()
      .max(500)
      .describe('Path to the array of results. Empty when the response is itself the array.'),
    title: fieldSchema.describe('Path within one result, or text with {path} placeholders.'),
    url: fieldSchema.describe(
      'Path to the link people open, or a link built with {path} placeholders.'
    ),
    snippet: fieldSchema.optional().describe('Text shown under the title.'),
    author: fieldSchema.optional().describe('Who wrote or owns the record.'),
    modifiedAt: fieldSchema.optional().describe('When the record last changed.'),
    startsAt: fieldSchema.optional().describe('When an event or meeting starts.'),
    nextCursor: fieldSchema
      .optional()
      .describe('Path in the response, not in a result, to what {cursor} takes for the next page.'),
    keepOnly: z
      .strictObject({
        field: fieldSchema.describe('Path within one result.'),
        equals: z
          .union([z.string(), z.number(), z.boolean()])
          .describe('The value a kept result has.'),
      })
      .optional()
      .describe(
        'Drops results whose field has another value. Use it when the tool can return other kinds of record too.'
      ),
  })
  .describe(
    'Where each value is. A path joins keys with dots and takes array positions as numbers, such as owner.name or links.0.href.'
  )

const stepSchema = z.strictObject({
  tool: toolSchema,
  arguments: argumentsSchema,
  results: resultsSchema
    .optional()
    .describe('Only when this tool returns another shape than the record type’s results.'),
})

const recordTypeSchema = z.strictObject({
  name: nameSchema.describe('What people call these records, such as Vendors.'),
  searches: z
    .array(
      stepSchema.extend({
        ranked: z
          .boolean()
          .default(true)
          .describe('False when the tool does not return its best matches first.'),
      })
    )
    .min(1)
    .max(MAX_CUSTOM_SEARCHES)
    .describe('Each runs for every query and their results merge. Each uses {query}.'),
  list: stepSchema.optional().describe('Lists recent records when a search has no words.'),
  results: resultsSchema.describe(
    'Where each value is in one response, for every step without results of its own. A path joins keys with dots and takes array positions as numbers, such as owner.name or links.0.href.'
  ),
  read: z
    .strictObject({
      tool: toolSchema,
      arguments: argumentsSchema,
      title: fieldSchema.describe('Path in the response, or text with placeholders.'),
      url: fieldSchema.describe('Path in the response, or text with placeholders.'),
      modifiedAt: fieldSchema.optional().describe('When the record last changed.'),
      startsAt: fieldSchema.optional().describe('When an event or meeting starts.'),
      content: z
        .array(fieldSchema)
        .min(1)
        .max(20)
        .optional()
        .describe('Paths of the text to read, in order. Omit to read the whole response.'),
    })
    .describe('Opens one result.'),
})

/** How Search uses one custom source: which tools it calls, with what, and how to read the answers. */
export const customSearchSetupSchema = z
  .strictObject({
    linkHosts: z
      .array(
        z
          .string()
          .toLowerCase()
          .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'Enter a host name, such as app.example.com')
      )
      .min(1)
      .max(10)
      .describe('Hosts result links may point to. Subdomains are included.'),
    recordTypes: z
      .array(recordTypeSchema)
      .min(1)
      .max(MAX_CUSTOM_SEARCHES)
      .describe('The kinds of record Search finds in the source.'),
  })
  .superRefine((setup, context) => {
    const searches = setup.recordTypes.reduce((total, type) => total + type.searches.length, 0)
    if (searches > MAX_CUSTOM_SEARCHES)
      context.addIssue({
        code: 'custom',
        path: ['recordTypes'],
        message: `Use at most ${MAX_CUSTOM_SEARCHES} searches across all record types.`,
      })
    const names = setup.recordTypes.map((type) => type.name.toLowerCase())
    if (new Set(names).size !== names.length)
      context.addIssue({
        code: 'custom',
        path: ['recordTypes'],
        message: 'Give each record type its own name.',
      })
  })
export type CustomSearchSetup = z.output<typeof customSearchSetupSchema>
export type CustomSearchRecordType = CustomSearchSetup['recordTypes'][number]
export type CustomSearchResults = z.output<typeof resultsSchema>

const checkSchema = z.object({
  status: z
    .enum(['passed', 'failed', 'empty', 'unconfirmed'])
    .describe(
      '`empty` when nothing was found. `unconfirmed` when the source was slow, limited or signed out.'
    ),
  message: z.string().optional().describe('Why the step did not pass.'),
  query: z.string().optional().describe('The words the step ran with.'),
})
export type CustomSearchCheck = z.output<typeof checkSchema>

const sampledCheckSchema = checkSchema.extend({
  samples: z
    .array(
      z.object({
        title: z.string().describe('Title people would see.'),
        url: z.string().describe('Link people would open.'),
        text: z.string().describe('Start of the text found.'),
        modifiedAt: z.string().optional().describe('When the record last changed.'),
        startsAt: z.string().optional().describe('When the event or meeting starts.'),
        author: z.string().optional().describe('Who wrote or owns the record.'),
      })
    )
    .describe('A few of the records found.'),
})

/** What a setup did on the admin's own account. It can be saved only when it passes. */
export const customSearchTrialSchema = z.object({
  passes: z.boolean().describe('Whether the setup works well enough to save.'),
  recordTypes: z
    .array(
      z.object({
        name: z.string().describe('Name of the record type.'),
        passes: z.boolean().describe('Whether this record type works.'),
        searches: z.array(sampledCheckSchema).describe('What each search did, in order.'),
        list: sampledCheckSchema.optional().describe('What listing recent records did.'),
        read: sampledCheckSchema.describe('What opening one result did.'),
      })
    )
    .describe('What each record type did.'),
})
export type CustomSearchTrial = z.output<typeof customSearchTrialSchema>

export const customSearchQueriesSchema = z
  .array(z.string().trim().min(1).max(200))
  .min(1)
  .max(3)
  .describe(
    'Words the admin would type that match records their own account can open. Together they should find something for every record type.'
  )

/** The revision the setup was read at; saving over a newer one is refused. */
export const customSearchRevisionSchema = z
  .number()
  .int()
  .nonnegative()
  .describe('Revision of the saved setup.')

export const customSearchStateSchema = z.object({
  state: z
    .enum(['none', 'working', 'broken'])
    .describe('`broken` when the setup no longer fits the source’s tools.'),
  brokenReason: z
    .enum(['input_rejected', 'result_fields_missing', 'tool_unavailable'])
    .nullable()
    .describe(
      'Why the setup is broken, or null. `tool_unavailable`: a tool the setup calls is off, or the server no longer lists it.'
    ),
  revision: customSearchRevisionSchema,
  setup: customSearchSetupSchema.nullable().describe('The saved setup, or null.'),
  preset: customSearchSetupSchema
    .nullable()
    .describe('A setup Sim already knows for this server, not yet tried or saved, or null.'),
})
export type CustomSearchState = z.output<typeof customSearchStateSchema>
/** What a live search records about a setup that no longer fits. Outages and limits are never this. */
export type CustomSearchProblem = Exclude<
  NonNullable<CustomSearchState['brokenReason']>,
  'tool_unavailable'
>
