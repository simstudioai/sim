import { type Command, Option } from 'commander'
import type { CommandSpec } from '../contract/types'
import type { V2OperationName } from '../generated/v2-api'
import {
  bothSpellingsRefusal,
  cursorSlot,
  type FieldSpec,
  flagNameFor,
  flagSpecFor,
  listValuesOf,
  otherSpellings,
  pathFlagNameFor,
  PROFILE_INJECTED_FIELD,
  takesJson,
} from './request'
import type { OperationSpec } from './types'

/** The commander value source of a documented flag set from another spelling. */
export const OTHER_SPELLING_SOURCE = 'implied'

/** The value placeholder of a flag that takes JSON inline or from a file. */
export const JSON_PLACEHOLDER = '<json|@file>'

/** Collects every use of a repeatable option, in order. */
export function collectRepeated(value: string, previous: string[] = []): string[] {
  return [...previous, value]
}

export const DEFAULT_PAGE_SIZE = 100

/** Resource inventories fetch all pages; data and history commands retain a bounded default. */
const COMPLETE_LIST_OPERATIONS: ReadonlySet<V2OperationName> = new Set([
  'listBlocks',
  'listChatDeployments',
  'listCredentialMembers',
  'listCredentials',
  'listCustomTools',
  'listPermissionGroups',
  'listOrganizations',
  'listOrganizationDomains',
  'listOrganizationMembers',
  'listOrganizationWorkspaces',
  'listFiles',
  'listProjectFiles',
  'listKnowledgeBases',
  'listKnowledgeConnectors',
  'listMcpServers',
  'listSandboxes',
  'listSecrets',
  'listSkillEditors',
  'listSkills',
  'listSsoProviders',
  'listTables',
  'listTools',
  'listWorkflowMcpServers',
  'listWorkflows',
  'listWorkspaceMembers',
  'listWorkspaces',
])

/** Zero fetches every page. Unclassified operations keep the bounded default. */
export function defaultListLimit(operation: V2OperationName): number {
  return COMPLETE_LIST_OPERATIONS.has(operation) ? 0 : 100
}

/**
 * Help text for one flag, best source first.
 *
 * The CLI contract wins, because an entry there exists precisely to say
 * something the schema cannot — that `workflowIds` is really a list, or that
 * `conflictTarget` reads better as `--on`. Otherwise the field's own
 * `.describe()` from the route contract carries through: it is the same prose
 * the OpenAPI specs publish, so the terminal and the API reference explain a
 * field the same way instead of diverging.
 *
 * `Set <name>` remains as a last resort for a field that documents itself
 * nowhere. It is not documentation — it restates the flag name — so it is worth
 * treating a fallback that shows up in `--help` as a missing `.describe()` on
 * the contract rather than as finished work.
 */
function describeField(
  flag: { describe?: string },
  descriptor: FieldSpec,
  name: string,
  field: string
): string {
  return flag.describe ?? descriptor.describe ?? `Set ${name.replaceAll('-', ' ') || field}`
}

/**
 * The one instruction a route contract gives that a terminal cannot follow.
 *
 * Several v2 body fields document themselves as changed by sending JSON `null`,
 * which is accurate for the API and untypeable here: those fields are string
 * flags, so `--description null` sends the four characters. The contract prose
 * is correct and stays as written; this warns the reader that the literal is
 * all they can type, without inventing a substitute — an empty string empties a
 * description but is not what `null` means on, say, `oauthClientSecret`.
 */
function literalNullHint(documented: string, name: string): string {
  return /\bnull\b/i.test(documented) ? ` (--${name} null sends the word, not JSON null)` : ''
}

/**
 * The wire's boolean vocabulary, which a bare flag cannot offer.
 *
 * A boolean query param documents the spellings an HTTP caller may send
 * (`true`, `1`, `yes`, `on`, …) and closes by saying the listed ones are the
 * whole accepted set. That is correct for the API and publishes unchanged in
 * the OpenAPI specs, but this CLI renders those fields as a bare `--flag` and
 * its `--no-flag` twin, neither of which takes a value — so the sentence points
 * at a list the reader is never shown, in `--help` and in the generated
 * reference alike. Dropping it here keeps the terminal honest without weakening
 * the prose REST callers actually need.
 */
const WIRE_VOCABULARY_SENTENCE = /\s*The listed spellings[^.]*\.\s*/g

function withoutWireVocabulary(documented: string): string {
  return documented.replace(WIRE_VOCABULARY_SENTENCE, ' ').trim()
}

/**
 * What `--limit` means on a filtered batch operation that does not paginate.
 *
 * The pager's `0 for everything` spelling is false here: these routes bound the
 * field at `1`, and the unbounded form is the flag left off entirely. Said in
 * `--help` because nothing else in the terminal says it — the refusal only
 * arrives from the server, after the caller has already typed the command.
 *
 * Gated on the operation actually taking a `--filter`, because a non-paginating
 * `limit` is not always a match cap: `files read --limit` bounds a line range,
 * and telling its reader the flag "caps a --filter match" names a flag that
 * command does not have.
 */
const NON_PAGINATED_LIMIT_HINT =
  ' (caps a --filter match only; omit it to act on every match, and note 0 is not accepted)'

function addFieldOption(
  command: Command,
  operation: V2OperationName,
  field: string,
  descriptor: FieldSpec,
  slot: 'query' | 'body' | 'headers',
  paginates: boolean,
  capsAFilter: boolean
): void {
  if (field === PROFILE_INJECTED_FIELD) return

  if (field === 'cursor') {
    if (paginates && defaultListLimit(operation) > 0) {
      command.option('--cursor <value>', 'Continue from nextCursor returned by a previous result')
    }
    return
  }

  const flag = flagSpecFor(operation, field)
  if (flag.omit) return

  const name = flagNameFor(operation, field)
  const short = flag.short ? `-${flag.short}, ` : ''

  // Gated on the operation actually paginating, not on the field's name: a
  // `limit` on a non-paginating operation is a row cap the wire reads
  // literally, and commander's `100` default rode into the body of every
  // filtered `tables rows batch-delete` as a silent ceiling on what it deleted.
  if (
    paginates &&
    field === 'limit' &&
    (descriptor.kind === 'number' || descriptor.kind === 'integer')
  ) {
    command.option(
      '--limit <n>',
      'Maximum items to return (0 for everything)',
      String(defaultListLimit(operation))
    )
    return
  }

  const fieldDescription = `${describeField(flag, descriptor, name, field)}${
    capsAFilter &&
    field === 'limit' &&
    (descriptor.kind === 'number' || descriptor.kind === 'integer')
      ? NON_PAGINATED_LIMIT_HINT
      : ''
  }`

  const effectiveDefault = flag.requestDefault ?? descriptor.default
  const documented =
    effectiveDefault !== undefined && !/\bdefault(?:s|ing)?\b/i.test(fieldDescription)
      ? `${fieldDescription}${/[.!?]$/.test(fieldDescription) ? '' : '.'} Defaults to ${JSON.stringify(effectiveDefault)}.`
      : fieldDescription

  if (descriptor.kind === 'boolean' || flag.boolean) {
    const booleanDoc = withoutWireVocabulary(documented)
    if (descriptor.required) {
      command.addOption(
        new Option(`${short}--${name} <true|false>`, `${booleanDoc} (required)`)
          .choices(['true', 'false'])
          .makeOptionMandatory()
      )
      return
    }

    command.option(`${short}--${name}`, booleanDoc)
    // The twin exists to send an explicit `false`. Restating the positive
    // flag's prose here inverts its meaning ("Return only deployed workflows"
    // on the flag that stops doing exactly that), so it names its counterpart
    // instead and lets the reader look up one description, not two.
    if (!flag.boolean || flag.negatable) {
      command.option(`--no-${name}`, `Send --${name} as false`)
    }
    for (const { name: previous } of otherSpellings(flag)) {
      command.addOption(new Option(`--${previous}`).hideHelp())
      if (!flag.boolean || flag.negatable)
        command.addOption(new Option(`--no-${previous}`).hideHelp())
    }
    return
  }

  const takesList = flag.list === true
  const inlineForms =
    listValuesOf(flag) === 'text'
      ? 'space-separated, a JSON array'
      : 'space- or comma-separated, a JSON array'
  const wantsJson = takesJson(descriptor, flag)
  const placeholder = takesList
    ? '<value...>'
    : flag.rowCap
      ? '<n>'
      : wantsJson
        ? JSON_PLACEHOLDER
        : flag.textSource
          ? flag.nullable
            ? '<value|@file|null>'
            : '<value|@file>'
          : (descriptor.kind === 'number' || descriptor.kind === 'integer') &&
              (descriptor.nullable || descriptor.keywords)
            ? `<${['number', ...(descriptor.keywords ?? []), ...(descriptor.nullable ? ['null'] : [])].join('|')}>`
            : flag.nullable
              ? '<value|null>'
              : '<value>'
  const choices = flag.choices ?? descriptor.values
  /**
   * Only a body field reaches the wire as JSON, and only a plain scalar flag is
   * stuck with the literal: a `<json|@file>` flag parses `null` into the value.
   */
  const literalNull =
    slot === 'body' && !takesList && !wantsJson && !descriptor.nullable && !flag.nullable
  const describe = `${documented}${
    takesList
      ? flag.manifest
        ? ` (${inlineForms}, or @path / @- with one value per line; in a file, blank lines and # comments are ignored, while inline values are sent as typed and may not be empty; @@value for a literal leading @)`
        : ` (${inlineForms}, or @path / @- with one value per line; @@value for a literal leading @)`
      : wantsJson
        ? ' (JSON, or @path / @- to read a file or stdin)'
        : flag.textSource
          ? ' (@path / @- reads a file or stdin verbatim, including trailing newlines; @@value for a literal leading @)'
          : ''
  }${
    descriptor.required
      ? flag.trailing
        ? ' (required, or pass the values as arguments)'
        : ' (required)'
      : ''
  }${literalNull ? literalNullHint(documented, name) : ''}`

  const option = new Option(`${short}--${name} ${placeholder}`, describe)
  if (choices && !takesList) option.choices([...choices])
  if (descriptor.default !== undefined && field !== 'limit') {
    option.default(undefined, String(descriptor.default))
  }
  // Commander's mandatory check runs before `executeOperation` can fold trailing
  // arguments onto the flag, so a required field supplied that way would be
  // rejected. The requirement is not lost: `buildRequest` raises it once the
  // trailing arguments have had their chance.
  if (descriptor.required && !flag.trailing) option.makeOptionMandatory()
  command.addOption(option)

  for (const { name: previous, renamed } of otherSpellings(flag)) {
    const hidden = new Option(`--${previous} ${placeholder}`).hideHelp()
    if (choices && !takesList) hidden.choices([...choices])
    command.addOption(hidden)
    copyOntoCurrentSpelling(command, hidden, option, renamed)
  }
}

/**
 * Copies a value typed under another spelling onto the documented flag as it is parsed, so the
 * documented flag is the one commander's mandatory check, help, the command inventory and any
 * action read. The copy is marked `implied`, so `foldOtherSpellings` can still warn about a former
 * name. Both spellings at once are refused here, as they are parsed in either order, so no hook or
 * action (a workflow name resolved to its id) runs on a command line that names the flag twice.
 */
function copyOntoCurrentSpelling(
  command: Command,
  other: Option,
  current: Option,
  renamed: boolean
): void {
  const refuseBoth = () =>
    command.error(bothSpellingsRefusal(other.name(), renamed, current.name()))
  command.on(`option:${other.name()}`, () => {
    const target = current.attributeName()
    if (command.getOptionValueSource(target) === 'cli') refuseBoth()
    command.setOptionValueWithSource(
      target,
      command.getOptionValue(other.attributeName()),
      OTHER_SPELLING_SOURCE
    )
  })
  command.on(`option:${current.name()}`, () => {
    if (command.getOptionValueSource(other.attributeName()) === 'cli') refuseBoth()
  })
}

/** Adds request-field and safety options for one generated operation. */
export function addOperationOptions(
  command: Command,
  operation: V2OperationName,
  commandSpec: CommandSpec,
  operationSpec: OperationSpec
): void {
  for (const param of operationSpec.pathParams) {
    const flag = commandSpec.pathFlags?.[param]
    if (!flag) continue

    const name = pathFlagNameFor(commandSpec, param)
    const short = flag.short ? `-${flag.short}, ` : ''
    command.addOption(
      new Option(
        `${short}--${name} <${flag.placeholder ?? 'value'}>`,
        `${flag.describe ?? operationSpec.pathParamDocs?.[param] ?? `Set ${name.replaceAll('-', ' ')}`} (required)`
      ).makeOptionMandatory()
    )
  }

  const paginates = cursorSlot(operationSpec) !== null
  const capsAFilter = (['query', 'body', 'headers'] as const).some(
    (slot) => operationSpec[slot] !== undefined && 'filter' in operationSpec[slot]
  )
  for (const slot of ['query', 'body', 'headers'] as const) {
    for (const [field, descriptor] of Object.entries(operationSpec[slot] ?? {})) {
      if (commandSpec.requestFields && !commandSpec.requestFields.includes(field)) continue
      if (commandSpec.positionals?.includes(field)) continue
      addFieldOption(command, operation, field, descriptor, slot, paginates, capsAFilter)
    }
  }

  if (commandSpec.allWorkspaces) {
    command.option(
      '--all-workspaces',
      'Do not filter to the configured workspace (OAuth login or personal API key required for account-wide access)'
    )
  }

  if (commandSpec.expandedTrace) {
    command.option(
      '--trace',
      'Show expanded trace spans with inputs, outputs, errors, timing, and cost'
    )
  }

  if (operationSpec.opaqueBody) {
    if (commandSpec.bodyVariants) {
      for (const variant of commandSpec.bodyVariants) {
        command.option(
          `--${variant.name} ${JSON_PLACEHOLDER}`,
          `${variant.describe} (JSON, or @path / @-; choose exactly one body flag)`
        )
      }
    } else {
      command.requiredOption(
        `--body ${JSON_PLACEHOLDER}`,
        'Request body as JSON (or @path / @- to read a file or stdin) (required)'
      )
    }
  }

  if (commandSpec.workspaceOperation) {
    command.option(
      '--wait',
      'Wait for the committed operation to finish; missing configuration and failure exit nonzero'
    )
    command.option(
      '--wait-timeout <seconds>',
      'Maximum operation wait in seconds (default 3600; 0 waits indefinitely)'
    )
  }

  if (commandSpec.confirm) {
    // There is no prompt to skip: a `confirm` command refuses outright when the
    // flag is absent, in a TTY or not. Calling it "Skip the confirmation" sent
    // readers looking for a question the CLI never asks, and hid that the flag
    // is the only way the command ever runs.
    // A dry run is exempt at the gate itself, so on an operation that accepts
    // `--dry` the flag is not unconditionally required and saying so
    // outright would send a caller reaching for `--yes` to preview a change.
    const exemptedByDry =
      operationSpec.query?.dry !== undefined || operationSpec.body?.dry !== undefined
    // Not "destructive": the gate also covers operations that only add —
    // `files unzip` writes the archive's contents into the workspace and
    // destroys nothing — so the adjective was wrong on the help line while the
    // refusal itself, which states the operation's own consequence, was right.
    command.option(
      '-y, --yes',
      exemptedByDry
        ? 'Confirm this operation (required unless --dry)'
        : 'Confirm this operation (required)'
    )
  } else if (commandSpec.acceptsYes) {
    command.option('-y, --yes', 'Accepted and ignored: this command needs no confirmation')
  }
}
